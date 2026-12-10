package edu.upc.dtak.aran.app.config;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.boot.health.contributor.Health;
import org.springframework.boot.health.contributor.Status;

import static org.assertj.core.api.Assertions.assertThat;

class ComponentHealthIndicatorsTest {

    private HttpServer server;
    private String baseUrl;
    private int status;
    private final List<String> paths = new CopyOnWriteArrayList<>();
    private final List<String> requests = new CopyOnWriteArrayList<>();

    @BeforeEach
    void start() throws Exception {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            paths.add(exchange.getRequestURI().getPath());
            requests.add(exchange.getRequestMethod() + " " + exchange.getRequestURI().getPath());
            exchange.sendResponseHeaders(status, -1);
            exchange.close();
        });
        server.start();
        baseUrl = "http://127.0.0.1:" + server.getAddress().getPort();
    }

    @AfterEach
    void stop() {
        server.stop(0);
    }

    private Health probe() {
        return new ComponentHealthIndicators().probe("test", baseUrl + "/health", baseUrl);
    }

    @Test
    @DisplayName("A probe is UP on a 2xx answer")
    void upOn200() {
        status = 200;
        Health health = probe();
        assertThat(health.getStatus()).isEqualTo(Status.UP);
        assertThat(health.getDetails()).containsEntry("status", 200);
    }

    @Test
    @DisplayName("A probe is DOWN on a 404: a health route that is not there is a wrong address")
    void downOn404() {
        status = 404;
        Health health = probe();
        assertThat(health.getStatus()).isEqualTo(Status.DOWN);
        assertThat(health.getDetails()).containsEntry("status", 404);
    }

    @Test
    @DisplayName("A probe is DOWN on a 503: the component reports itself unfit")
    void downOn503() {
        status = 503;
        Health health = probe();
        assertThat(health.getStatus()).isEqualTo(Status.DOWN);
        assertThat(health.getDetails()).containsEntry("status", 503);
    }

    @Test
    @DisplayName("A probe is DOWN when nothing listens on the port")
    void downOnClosedPort() throws Exception {
        int closedPort;
        try (ServerSocket socket = new ServerSocket(0)) {
            closedPort = socket.getLocalPort();
        }
        String url = "http://127.0.0.1:" + closedPort;
        Health health = new ComponentHealthIndicators().probe("test", url + "/health", url);
        assertThat(health.getStatus()).isEqualTo(Status.DOWN);
        assertThat(health.getDetails()).containsKey("error").doesNotContainKey("status");
    }

    @Test
    @DisplayName("The lake is probed at /health, the route the lake serves")
    void lakeProbesHealth() {
        status = 200;
        Health health = new ComponentHealthIndicators().lakeHealthIndicator(baseUrl).health();
        assertThat(health.getStatus()).isEqualTo(Status.UP);
        assertThat(paths).containsExactly("/health");
    }

    @Test
    @DisplayName("The lake is probed as the lake's HTTP contract lists its health route, and is UP on the status it lists")
    void lakeProbeMatchesTheContract() throws IOException {
        JsonNode route = lakeContractRoute("health");
        status = route.get("status").asInt();
        Health health = new ComponentHealthIndicators().lakeHealthIndicator(baseUrl).health();
        assertThat(health.getStatus()).isEqualTo(Status.UP);
        assertThat(requests).containsExactly(route.get("method").asText() + " " + route.get("path").asText());
    }

    /**
     * The entry of {@code tests/sidecar_contract/lake_http_contract.json}, which the lake's own
     * suite checks against the real lake. Gradle runs a module's tests in its own directory, so
     * the repository root is found by walking up.
     */
    private static JsonNode lakeContractRoute(String name) throws IOException {
        Path at = Path.of("").toAbsolutePath();
        while (at != null && !Files.exists(at.resolve("settings.gradle"))) {
            at = at.getParent();
        }
        assertThat(at).as("repository root above " + Path.of("").toAbsolutePath()).isNotNull();
        JsonNode contract = new ObjectMapper()
                .readTree(at.resolve("tests/sidecar_contract/lake_http_contract.json").toFile());
        for (JsonNode route : contract.get("routes")) {
            if (route.get("name").asText().equals(name)) {
                return route;
            }
        }
        throw new AssertionError("the lake's HTTP contract has no entry " + name);
    }

    @Test
    @DisplayName("FREYJA is probed at /healthz and is DOWN when it answers 503")
    void freyjaProbesHealthz() {
        status = 503;
        Health health = new ComponentHealthIndicators().freyjaHealthIndicator(baseUrl).health();
        assertThat(health.getStatus()).isEqualTo(Status.DOWN);
        assertThat(paths).containsExactly("/healthz");
    }

    @Test
    @DisplayName("A base URL ending in a slash is probed without a double slash, as the clients call it")
    void trailingSlashOnBaseUrl() {
        status = 200;
        ComponentHealthIndicators indicators = new ComponentHealthIndicators();
        assertThat(indicators.lakeHealthIndicator(baseUrl + "/").health().getStatus()).isEqualTo(Status.UP);
        assertThat(indicators.freyjaHealthIndicator(baseUrl + "//").health().getStatus()).isEqualTo(Status.UP);
        assertThat(indicators.fusekiHealthIndicator(baseUrl + "/").health().getStatus()).isEqualTo(Status.UP);
        assertThat(indicators.keycloakHealthIndicator(baseUrl + "/realms/aran/", "").health().getStatus())
                .isEqualTo(Status.UP);
        assertThat(paths).containsExactly(
                "/health", "/healthz", "/$/ping", "/realms/aran/.well-known/openid-configuration");
    }

    @Test
    @DisplayName("Keycloak is probed at the JWK set URI when one is configured, not at the issuer")
    void keycloakPrefersJwkSetUri() {
        status = 200;
        Health health = new ComponentHealthIndicators()
                .keycloakHealthIndicator(
                        "http://127.0.0.1:1/realms/aran",
                        baseUrl + "/realms/aran/protocol/openid-connect/certs")
                .health();
        assertThat(health.getStatus()).isEqualTo(Status.UP);
        assertThat(paths).containsExactly("/realms/aran/protocol/openid-connect/certs");
    }

    @Test
    @DisplayName("Keycloak is probed at the issuer's discovery document when no JWK set URI is configured")
    void keycloakFallsBackToDiscovery() {
        status = 200;
        Health health = new ComponentHealthIndicators()
                .keycloakHealthIndicator(baseUrl + "/realms/aran", "")
                .health();
        assertThat(health.getStatus()).isEqualTo(Status.UP);
        assertThat(paths).containsExactly("/realms/aran/.well-known/openid-configuration");
    }

    @Test
    @DisplayName("Keycloak reports not configured when neither address is set")
    void keycloakNotConfigured() {
        Health health = new ComponentHealthIndicators().keycloakHealthIndicator("", "").health();
        assertThat(health.getStatus()).isEqualTo(Status.UP);
        assertThat(health.getDetails()).containsEntry("configured", false);
        assertThat(paths).isEmpty();
    }
}
