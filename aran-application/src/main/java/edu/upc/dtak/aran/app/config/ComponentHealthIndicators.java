package edu.upc.dtak.aran.app.config;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import org.jspecify.annotations.NullMarked;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.health.contributor.Health;
import org.springframework.boot.health.contributor.HealthIndicator;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * Liveness checks for the services Aran depends on but does not contain.
 *
 * <p>Spring contributes indicators for what it manages — the datasource, disk, the Flyway
 * migration state — and nothing at all for Fuseki, the lake, freyja or Keycloak. So
 * {@code /actuator/health} said UP while three of the four things a query needs were down, and
 * the "ONLINE" dot in the workspace top bar inherited that: it checks the API and Keycloak's
 * discovery document and infers the rest.
 *
 * <p><b>These do not gate the probes, and must not.</b> Boot's {@code liveness} and
 * {@code readiness} groups contain only the availability-state indicators unless a group is
 * configured to include more, so these four contribute to the overall health and to nothing an
 * orchestrator acts on. That is the intent: an unreachable freyja means profiling is unavailable,
 * not that this process should be restarted, and putting it in the liveness group would turn a
 * degraded sidecar into a crash loop of the whole application. They exist to be <em>read</em>, by
 * an operator deciding which of six containers to restart.
 *
 * <p>Each check is a plain GET with a short timeout, deliberately not authenticated, and every
 * target is a route its component serves to anyone: Fuseki's {@code /$/ping}, the lake's
 * {@code /health}, freyja's {@code /healthz} and Keycloak's JWK set (or, without one, its
 * discovery document). So the rule is the same for all four: UP only on a 2xx answer. A 401 or a
 * 404 from one of these routes means Aran is asking the wrong address, and a 5xx is the component
 * reporting itself unfit; counting either as UP once showed the lake healthy while Aran probed a
 * route the lake does not serve. Using the real credential would turn a health check into a second
 * place credentials can be wrong, and a rotation mistake would look like an outage.
 */
@Configuration
@NullMarked
public class ComponentHealthIndicators {

    /**
     * Short on purpose. A health check that hangs for thirty seconds is worse than one that
     * reports DOWN: it makes the screen that tells you what is broken be the thing that is broken.
     */
    private static final Duration PROBE_TIMEOUT = Duration.ofSeconds(3);

    private final HttpClient http = HttpClient.newBuilder()
            .connectTimeout(PROBE_TIMEOUT)
            .followRedirects(HttpClient.Redirect.NORMAL)
            .build();

    @Bean
    HealthIndicator fusekiHealthIndicator(
            @Value("${aran.fuseki.base-url:http://localhost:3030}") String baseUrl) {
        // Fuseki's ping endpoint is unauthenticated by design and returns 200 with a timestamp.
        return () -> probe("fuseki", withoutTrailingSlash(baseUrl) + "/$/ping", baseUrl);
    }

    @Bean
    HealthIndicator lakeHealthIndicator(
            @Value("${aran.lake.url:http://localhost:8085}") String baseUrl) {
        // The lake answers 503 here when its catalog database does not answer.
        return () -> probe("aran-lake", withoutTrailingSlash(baseUrl) + "/health", baseUrl);
    }

    @Bean
    HealthIndicator freyjaHealthIndicator(
            @Value("${aran.freyja.url:http://localhost:8086}") String baseUrl) {
        // /healthz is FREYJA's only health route, and it answers 503 when the join-ranking model
        // failed to load.
        return () -> probe("freyja", withoutTrailingSlash(baseUrl) + "/healthz", baseUrl);
    }

    @Bean
    HealthIndicator keycloakHealthIndicator(
            @Value("${spring.security.oauth2.resourceserver.jwt.issuer-uri:}") String issuerUri,
            @Value("${spring.security.oauth2.resourceserver.jwt.jwk-set-uri:}") String jwkSetUri) {
        if (!jwkSetUri.isBlank()) {
            // The address the resource server fetches its keys from. In the standalone stack the
            // issuer is the public address, which nothing answers inside the container, while
            // this one is Keycloak's container-network address: probing the issuer reported
            // Keycloak DOWN on every healthy install.
            return () -> probe("keycloak", jwkSetUri, jwkSetUri);
        }
        if (issuerUri.isBlank()) {
            // No issuer configured means no OIDC in this profile — reporting DOWN would be
            // announcing the absence of something nobody asked for.
            return () -> Health.up().withDetail("configured", false).build();
        }
        return () -> probe(
                "keycloak", withoutTrailingSlash(issuerUri) + "/.well-known/openid-configuration", issuerUri);
    }

    /**
     * The clients that call these services strip a configured trailing slash, so the service works
     * with one; a probe that kept it would ask {@code //health}, which the lake answers 404 and
     * Fuseki 400, and show a working service DOWN.
     */
    private static String withoutTrailingSlash(String baseUrl) {
        return baseUrl.replaceAll("/+$", "");
    }

    /**
     * One GET; UP only on a 2xx. Every other answer is DOWN with its status code in the details,
     * and a transport failure or a timeout is DOWN with the exception's class name.
     */
    Health probe(String component, String url, String reportedUrl) {
        try {
            HttpRequest request = HttpRequest.newBuilder(URI.create(url))
                    .timeout(PROBE_TIMEOUT)
                    .GET()
                    .build();
            HttpResponse<Void> response = http.send(request, HttpResponse.BodyHandlers.discarding());
            int status = response.statusCode();
            Health.Builder health = status >= 200 && status < 300 ? Health.up() : Health.down();
            return health
                    .withDetail("component", component)
                    .withDetail("url", reportedUrl)
                    .withDetail("status", status)
                    .build();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return Health.down()
                    .withDetail("component", component)
                    .withDetail("url", reportedUrl)
                    .withDetail("error", "interrupted")
                    .build();
        } catch (Exception e) {
            return Health.down()
                    .withDetail("component", component)
                    .withDetail("url", reportedUrl)
                    // The class name, not the message: messages from a connect failure routinely
                    // carry the resolved host and port, and this is rendered on a screen.
                    .withDetail("error", e.getClass().getSimpleName())
                    .build();
        }
    }
}
