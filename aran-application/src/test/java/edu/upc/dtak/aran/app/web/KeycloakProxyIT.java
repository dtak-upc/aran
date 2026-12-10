package edu.upc.dtak.aran.app.web;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.app.BaseIntegrationTest;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.UncheckedIOException;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.wait.strategy.Wait;
import org.testcontainers.utility.MountableFile;

/**
 * The {@code /auth} proxy in front of a real Keycloak, over a real socket through Aran's whole
 * filter chain: the realm and theme the standalone stack ships, served under {@code /auth} with
 * its hostname pinned to Aran's address, as compose.standalone.yml runs it.
 *
 * <p>Two claims. Sign-in, the forced password change and sign-out still work through Aran's port.
 * And nothing else Keycloak serves under {@code /auth} — the admin console, the Admin REST API,
 * the master realm, health — answers there; each refused path says which layer refused it (400
 * before the proxy runs, 404 from the proxy itself).
 */
@DisplayName("The /auth proxy against a real Keycloak: sign-in crosses, administration does not")
// Its own port and proxy properties make a context no other class shares. Cached, it would keep
// its port and heap after the class stops Keycloak, and the next class's context then fails to
// load for want of heap (watched: RepositoryConnectionCheckIT, OutOfMemoryError).
@org.springframework.test.annotation.DirtiesContext
class KeycloakProxyIT extends BaseIntegrationTest {

    private static final ObjectMapper JSON = new ObjectMapper();
    /** Aran's port, chosen before the context starts: Keycloak's pinned hostname must name it. */
    private static final int PORT = freePort();
    private static final String BASE = "http://localhost:" + PORT;
    private static final String BACKEND_SECRET = UUID.randomUUID().toString();

    private static final GenericContainer<?> KEYCLOAK =
            new GenericContainer<>("quay.io/keycloak/keycloak:26.2")
                    .withCommand("start-dev", "--import-realm")
                    .withEnv("KC_HTTP_RELATIVE_PATH", "/auth")
                    .withEnv("KC_HOSTNAME", BASE + "/auth")
                    .withEnv("ARAN_PUBLIC_URL", BASE)
                    .withEnv("ARAN_KEYCLOAK_ADMIN_CLIENT_SECRET", BACKEND_SECRET)
                    .withEnv("KC_BOOTSTRAP_ADMIN_USERNAME", "admin")
                    .withEnv("KC_BOOTSTRAP_ADMIN_PASSWORD", UUID.randomUUID().toString())
                    .withCopyFileToContainer(MountableFile.forHostPath(repoPath("keycloak/import/aran-realm.json")),
                            "/opt/keycloak/data/import/aran-realm.json")
                    .withCopyFileToContainer(MountableFile.forHostPath(repoPath("keycloak/themes")),
                            "/opt/keycloak/themes")
                    .withExposedPorts(8080)
                    .waitingFor(Wait.forHttp("/auth/realms/aran").forPort(8080).forStatusCode(200)
                            .withStartupTimeout(Duration.ofMinutes(3)));

    static {
        KEYCLOAK.start();
    }

    @DynamicPropertySource
    static void proxyProperties(DynamicPropertyRegistry registry) {
        registry.add("server.port", () -> PORT);
        registry.add("aran.auth-proxy.enabled", () -> "true");
        registry.add("aran.auth-proxy.target",
                () -> "http://" + KEYCLOAK.getHost() + ":" + KEYCLOAK.getMappedPort(8080));
    }

    @AfterAll
    static void stopKeycloak() {
        KEYCLOAK.stop();
    }

    private static int freePort() {
        try (ServerSocket socket = new ServerSocket(0)) {
            return socket.getLocalPort();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    private static Path repoPath(String relative) {
        Path dir = Path.of("").toAbsolutePath();
        while (dir != null) {
            Path candidate = dir.resolve(relative);
            if (Files.exists(candidate)) {
                return candidate;
            }
            dir = dir.getParent();
        }
        throw new IllegalStateException(relative + " not found above " + Path.of("").toAbsolutePath());
    }

    /** The seeded account's password, read from the realm file rather than written here. */
    private static String seededPassword(String username) throws IOException {
        for (JsonNode user : JSON.readTree(repoPath("keycloak/import/aran-realm.json").toFile())
                .path("users")) {
            if (username.equals(user.path("username").asText())) {
                return user.path("credentials").get(0).path("value").asText();
            }
        }
        throw new IllegalStateException("no seeded user " + username);
    }

    /**
     * A browser: keeps cookies, never follows a redirect, so each hop is asserted.
     *
     * <p>The jar is by hand because Keycloak marks its cookies {@code Secure}, which
     * {@code java.net.CookieManager} never sends over http, while a browser treats
     * {@code http://localhost} as a secure context and does.
     */
    private static final class Browser {
        private final HttpClient http = HttpClient.newBuilder()
                .followRedirects(HttpClient.Redirect.NEVER)
                .build();
        private final Map<String, String> cookies = new LinkedHashMap<>();

        private HttpResponse<String> send(HttpRequest.Builder request) throws Exception {
            if (!cookies.isEmpty()) {
                request.header("Cookie", cookies.entrySet().stream()
                        .map(e -> e.getKey() + "=" + e.getValue())
                        .collect(Collectors.joining("; ")));
            }
            HttpResponse<String> response =
                    http.send(request.build(), HttpResponse.BodyHandlers.ofString());
            for (String set : response.headers().allValues("Set-Cookie")) {
                String pair = set.split(";", 2)[0];
                int eq = pair.indexOf('=');
                String name = pair.substring(0, eq).trim();
                String value = pair.substring(eq + 1).trim();
                if (value.isEmpty() || set.toLowerCase(java.util.Locale.ROOT).contains("max-age=0")) {
                    cookies.remove(name);
                } else {
                    cookies.put(name, value);
                }
            }
            return response;
        }

        HttpResponse<String> get(String url) throws Exception {
            return send(HttpRequest.newBuilder(URI.create(url)).GET());
        }

        HttpResponse<String> post(String url, Map<String, String> form) throws Exception {
            String body = form.entrySet().stream()
                    .map(e -> URLEncoder.encode(e.getKey(), StandardCharsets.UTF_8) + "="
                            + URLEncoder.encode(e.getValue(), StandardCharsets.UTF_8))
                    .collect(Collectors.joining("&"));
            return send(HttpRequest.newBuilder(URI.create(url))
                    .header("Content-Type", "application/x-www-form-urlencoded")
                    .POST(HttpRequest.BodyPublishers.ofString(body)));
        }
    }

    private static String formAction(String html) {
        Matcher m = Pattern.compile("<form[^>]*action=\"([^\"]+)\"").matcher(html);
        assertThat(m.find()).as("a form on the page: %s", html).isTrue();
        return m.group(1).replace("&amp;", "&");
    }

    private static String queryParam(String url, String name) {
        Matcher m = Pattern.compile("[?&]" + name + "=([^&]+)").matcher(url);
        assertThat(m.find()).as("%s in %s", name, url).isTrue();
        return java.net.URLDecoder.decode(m.group(1), StandardCharsets.UTF_8);
    }

    /** Starts the SPA's authorization-code + PKCE flow and returns the login page. */
    private static String[] startSignIn(Browser browser) throws Exception {
        String verifier = UUID.randomUUID() + "-" + UUID.randomUUID();
        String challenge = Base64.getUrlEncoder().withoutPadding().encodeToString(
                MessageDigest.getInstance("SHA-256").digest(verifier.getBytes(StandardCharsets.US_ASCII)));
        HttpResponse<String> page = browser.get(BASE + "/auth/realms/aran/protocol/openid-connect/auth"
                + "?client_id=aran-web&response_type=code&scope=openid&state=s1"
                + "&redirect_uri=" + URLEncoder.encode(BASE + "/", StandardCharsets.UTF_8)
                + "&code_challenge=" + challenge + "&code_challenge_method=S256");
        assertThat(page.statusCode()).isEqualTo(200);
        assertThat(formAction(page.body()))
                .as("the login form posts back through Aran's port")
                .startsWith(BASE + "/auth/realms/aran/login-actions/");
        return new String[] {page.body(), verifier};
    }

    private static String exchange(Browser browser, String location, String verifier) throws Exception {
        assertThat(location).startsWith(BASE + "/?");
        Map<String, String> form = new LinkedHashMap<>();
        form.put("grant_type", "authorization_code");
        form.put("client_id", "aran-web");
        form.put("code", queryParam(location, "code"));
        form.put("redirect_uri", BASE + "/");
        form.put("code_verifier", verifier);
        HttpResponse<String> token = browser.post(
                BASE + "/auth/realms/aran/protocol/openid-connect/token", form);
        assertThat(token.statusCode()).as(token.body()).isEqualTo(200);
        return JSON.readTree(token.body()).path("id_token").asText();
    }

    @Test
    @DisplayName("sign-in, the login page's own styles, and sign-out all work through Aran's port")
    void signInAndSignOut() throws Exception {
        Browser browser = new Browser();
        String[] started = startSignIn(browser);

        Matcher css = Pattern.compile("href=\"(/auth/resources/[^\"]+\\.css)\"").matcher(started[0]);
        assertThat(css.find()).as("the themed page links its stylesheet under /auth/resources").isTrue();
        assertThat(browser.get(BASE + css.group(1)).statusCode()).isEqualTo(200);

        HttpResponse<String> signedIn = browser.post(formAction(started[0]),
                Map.of("username", "demo", "password", seededPassword("demo")));
        assertThat(signedIn.statusCode()).as(signedIn.body()).isEqualTo(302);
        String idToken = exchange(browser,
                signedIn.headers().firstValue("Location").orElseThrow(), started[1]);

        HttpResponse<String> signedOut = browser.get(BASE
                + "/auth/realms/aran/protocol/openid-connect/logout?client_id=aran-web"
                + "&id_token_hint=" + idToken
                + "&post_logout_redirect_uri=" + URLEncoder.encode(BASE, StandardCharsets.UTF_8));
        assertThat(signedOut.statusCode()).as(signedOut.body()).isEqualTo(302);
        assertThat(signedOut.headers().firstValue("Location")).hasValue(BASE);

        // Signed out for real: the next authorization request shows the login form again.
        assertThat(startSignIn(browser)[0]).contains("password");
    }

    @Test
    @DisplayName("the page the silent sign-in check ends on may be framed by its own origin, and no other page of the shell")
    void theSilentSignInCheckCanRunInItsFrame() throws Exception {
        // keycloak-js opens the authorization endpoint with prompt=none in a hidden frame and
        // waits for the page it redirects to. A browser that is refused that frame leaves
        // keycloak-js waiting for ever: a signed-in user who reloads gets a blank page.
        Browser browser = new Browser();
        assertThat(browser.get(BASE + "/silent-check-sso.html").headers().firstValue("X-Frame-Options"))
                .hasValue("SAMEORIGIN");
        assertThat(browser.get(BASE + "/").headers().firstValue("X-Frame-Options")).hasValue("DENY");
        assertThat(browser.get(BASE + "/dashboard").headers().firstValue("X-Frame-Options")).hasValue("DENY");
        assertThat(browser.get(BASE + "/silent-check-sso.html.bak").headers().firstValue("X-Frame-Options"))
                .hasValue("DENY");
    }

    /** The Admin API calls AdminBootstrap makes, sent to Keycloak's own port, never Aran's. */
    private static void setTemporaryPassword(String username, String password) throws Exception {
        String direct = "http://" + KEYCLOAK.getHost() + ":" + KEYCLOAK.getMappedPort(8080) + "/auth";
        HttpClient http = HttpClient.newHttpClient();
        HttpResponse<String> token = http.send(HttpRequest.newBuilder(
                        URI.create(direct + "/realms/aran/protocol/openid-connect/token"))
                .header("Content-Type", "application/x-www-form-urlencoded")
                .POST(HttpRequest.BodyPublishers.ofString("grant_type=client_credentials"
                        + "&client_id=aran-backend&client_secret=" + BACKEND_SECRET))
                .build(), HttpResponse.BodyHandlers.ofString());
        String bearer = "Bearer " + JSON.readTree(token.body()).path("access_token").asText();
        HttpResponse<String> users = http.send(HttpRequest.newBuilder(URI.create(
                        direct + "/admin/realms/aran/users?exact=true&username=" + username))
                .header("Authorization", bearer).GET().build(), HttpResponse.BodyHandlers.ofString());
        String id = JSON.readTree(users.body()).get(0).path("id").asText();
        HttpResponse<String> reset = http.send(HttpRequest.newBuilder(URI.create(
                        direct + "/admin/realms/aran/users/" + id + "/reset-password"))
                .header("Authorization", bearer).header("Content-Type", "application/json")
                .PUT(HttpRequest.BodyPublishers.ofString(JSON.writeValueAsString(Map.of(
                        "type", "password", "value", password, "temporary", true))))
                .build(), HttpResponse.BodyHandlers.ofString());
        assertThat(reset.statusCode()).as(reset.body()).isEqualTo(204);
    }

    @Test
    @DisplayName("a temporary password leads to the password-change page, and the change completes")
    void forcedPasswordChange() throws Exception {
        // What AdminBootstrap does to the seeded owner outside dev, straight to Keycloak's own
        // port with the service account: a temporary password, which forces the change page.
        String temporary = "Temporary-" + UUID.randomUUID();
        setTemporaryPassword("alice", temporary);

        Browser browser = new Browser();
        String[] started = startSignIn(browser);

        HttpResponse<String> signedIn = browser.post(formAction(started[0]),
                Map.of("username", "alice", "password", temporary));
        assertThat(signedIn.statusCode()).as(signedIn.body()).isEqualTo(302);
        String location = signedIn.headers().firstValue("Location").orElseThrow();
        assertThat(location).startsWith(BASE + "/auth/realms/aran/login-actions/required-action");
        HttpResponse<String> required = browser.get(location);
        assertThat(required.statusCode()).as(required.body()).isEqualTo(200);
        String action = formAction(required.body());
        assertThat(action).startsWith(BASE + "/auth/realms/aran/login-actions/required-action");

        String fresh = "Changed-" + UUID.randomUUID();
        HttpResponse<String> changed = browser.post(action,
                Map.of("password-new", fresh, "password-confirm", fresh));
        assertThat(changed.statusCode()).as(changed.body()).isEqualTo(302);
        assertThat(exchange(browser, changed.headers().firstValue("Location").orElseThrow(),
                started[1])).isNotBlank();
    }

    /**
     * Sent over a raw socket, because {@link HttpClient} would refuse or rewrite several of these
     * request lines before they left the test.
     */
    private static int rawStatus(String path) throws IOException {
        try (Socket socket = new Socket("localhost", PORT)) {
            socket.setSoTimeout(10_000);
            OutputStream out = socket.getOutputStream();
            out.write(("GET " + path + " HTTP/1.1\r\nHost: localhost:" + PORT
                    + "\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
            out.flush();
            InputStream in = socket.getInputStream();
            String statusLine = new String(in.readAllBytes(), StandardCharsets.ISO_8859_1)
                    .lines().findFirst().orElse("");
            return Integer.parseInt(statusLine.split(" ")[1]);
        }
    }

    @ParameterizedTest(name = "{0} -> {1}")
    @CsvSource({
            // 404: the proxy's allowlist refuses it; Keycloak never sees the request.
            "/auth/admin/master/console/,                       404",
            "/auth/admin/realms/aran/users,                     404",
            "/auth/realms/master/protocol/openid-connect/token, 404",
            "/auth/realms/master/account,                       404",
            "/auth/realms/Aran/account,                         404",
            "/auth/ADMIN/master/console/,                       404",
            "/auth/health/ready,                                404",
            "/auth/metrics,                                     404",
            "/auth/,                                            404",
            "/auth,                                             404",
            // 400: rejected before the proxy runs (Tomcat or Spring Security's firewall).
            "/auth/realms/aran/../../admin/realms/aran/users,   400",
            "/auth/realms/aran/%2e%2e/%2e%2e/admin/,            400",
            "/auth/realms/aran%2F..%2F..%2Fadmin/,              400",
            "/auth//admin/master/console/,                      400",
            "/auth/admin;x=1/master/console/,                   400",
            "/auth/realms/aran/%252e%252e/admin,                400",
    })
    @DisplayName("administration, other realms and anything ambiguous never reach Keycloak")
    void refusedOverASocket(String path, int status) throws Exception {
        assertThat(rawStatus(path)).isEqualTo(status);
    }
}
