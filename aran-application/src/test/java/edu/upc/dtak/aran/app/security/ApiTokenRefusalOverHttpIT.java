package edu.upc.dtak.aran.app.security;

import static org.assertj.core.api.Assertions.assertThat;

import com.jayway.jsonpath.JsonPath;
import edu.upc.dtak.aran.app.BaseIntegrationTest;
import edu.upc.dtak.aran.app.JwtTestHelper;
import edu.upc.dtak.aran.core.domain.ApiTokenScope;
import edu.upc.dtak.aran.core.domain.UserRepository;
import edu.upc.dtak.aran.core.service.ApiTokenService;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.web.server.LocalServerPort;

/**
 * A refused API token over real HTTP. MockMvc does not run the container's error dispatch, which is
 * where a {@code sendError} became a 302 to the sign-in page, so only a socket shows the bug.
 * {@link HttpClient} does not follow redirects by default, so a 302 is seen as a 302.
 */
@DisplayName("A refused API token answers 403 with a problem body, never a redirect")
class ApiTokenRefusalOverHttpIT extends BaseIntegrationTest {

    private static final UUID TENANT = UUID.fromString("00000000-0000-0000-0000-000000000001");

    @LocalServerPort int port;
    @Autowired ApiTokenService tokens;
    @Autowired UserRepository users;

    private String token(ApiTokenScope scope) {
        UUID alice = users.findBySubject(JwtTestHelper.ALICE_SUBJECT).orElseThrow().id();
        return tokens.create(new TenantContext(TENANT.toString()), alice,
                "refusal-it-" + UUID.randomUUID(), scope, null).secret();
    }

    private HttpResponse<String> send(String method, String path, String token) throws Exception {
        HttpRequest request = HttpRequest.newBuilder(URI.create("http://localhost:" + port + path))
                .header("Authorization", "Bearer " + token)
                .header("Content-Type", "application/json")
                .method(method, HttpRequest.BodyPublishers.ofString(
                        "POST".equals(method) ? "{\"name\":\"never\",\"description\":\"\"}" : ""))
                .build();
        return HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
    }

    private static void assertRefused(HttpResponse<String> response, String path, String detail) {
        assertThat(response.statusCode()).isEqualTo(403);
        assertThat(response.headers().firstValue("Location")).isEmpty();
        assertThat(response.headers().firstValue("Content-Type")).hasValueSatisfying(
                type -> assertThat(type).startsWith("application/problem+json"));
        assertThat((Integer) JsonPath.read(response.body(), "$.status")).isEqualTo(403);
        assertThat((String) JsonPath.read(response.body(), "$.title")).isEqualTo("Access denied");
        assertThat((String) JsonPath.read(response.body(), "$.detail")).isEqualTo(detail);
        assertThat((String) JsonPath.read(response.body(), "$.instance")).isEqualTo(path);
    }

    @Test
    @DisplayName("a read-only token on a write gets 403 and 'This API token is read-only.'")
    void readOnlyTokenOnAWrite() throws Exception {
        assertRefused(send("POST", "/api/projects", token(ApiTokenScope.READ)),
                "/api/projects", "This API token is read-only.");
    }

    @Test
    @DisplayName("any token on an administrative route gets 403 and the interactive-session sentence")
    void tokenOnAnAdministrativeRoute() throws Exception {
        assertRefused(send("GET", "/api/tenant/members", token(ApiTokenScope.FULL)),
                "/api/tenant/members",
                "Administration requires an interactive session; API tokens cannot be used here.");
    }
}
