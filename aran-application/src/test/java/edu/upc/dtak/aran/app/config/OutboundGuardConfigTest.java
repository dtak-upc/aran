package edu.upc.dtak.aran.app.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.spi.ILoggingEvent;
import edu.upc.dtak.aran.core.net.OutboundAddressGuard;
import edu.upc.dtak.aran.core.net.OutboundAddressGuard.Endpoint;
import edu.upc.dtak.aran.core.testing.LogCapture;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

class OutboundGuardConfigTest {

    @Test
    @DisplayName("own endpoints come from the configured URLs, a missing port from the scheme, blanks skipped")
    void ownEndpointsFromConfiguration() {
        Map<String, String> urls = new LinkedHashMap<>();
        urls.put("a", "jdbc:postgresql://postgres:5432/aran");
        urls.put("b", "jdbc:postgresql://db.internal/aran");
        urls.put("c", "http://fuseki:3030");
        urls.put("d", "https://keycloak.example/realms/aran");
        urls.put("e", "http://keycloak:8080/auth/realms/aran/protocol/openid-connect/certs");
        urls.put("f", "");
        urls.put("g", null);
        urls.put("h", "not a uri");
        assertThat(OutboundGuardConfig.ownEndpoints(urls))
                .containsExactly(
                        new Endpoint("postgres", 5432),
                        new Endpoint("db.internal", 5432),
                        new Endpoint("fuseki", 3030),
                        new Endpoint("keycloak.example", 443),
                        new Endpoint("keycloak", 8080));
    }

    @Test
    @DisplayName("a set URL whose host cannot be read is named in a warning by its property, never by its value")
    void unreadableHostWarnsByPropertyName() {
        Map<String, String> urls = new LinkedHashMap<>();
        urls.put("spring.datasource.url", "jdbc:postgresql://db1:5432,db2:5432/aran?password=not-a-real-value");
        urls.put("aran.fuseki.base-url", "");

        List<ILoggingEvent> events = LogCapture.capture(OutboundGuardConfig.class, Level.WARN,
                () -> assertThat(OutboundGuardConfig.ownEndpoints(urls)).isEmpty());

        assertThat(events).singleElement().satisfies(e -> {
            assertThat(e.getFormattedMessage()).contains("spring.datasource.url")
                    .doesNotContain("db1").doesNotContain("not-a-real-value");
        });
    }

    @Test
    @DisplayName("aran.security.own-services adds host:port pairs, and the guard refuses them as a target")
    void declaredOwnServicesAreRefused() {
        assertThat(OutboundGuardConfig.declaredEndpoints(" garage:3900, [::1]:3903 ,,"))
                .containsExactly(new Endpoint("garage", 3900), new Endpoint("[::1]", 3903));
        assertThat(OutboundGuardConfig.declaredEndpoints("")).isEmpty();
        assertThat(OutboundGuardConfig.declaredEndpoints(null)).isEmpty();

        OutboundAddressGuard guard = new OutboundGuardConfig().outboundAddressGuard(
                false, "", "", "", "", "", "", "", "localhost:3900", false);

        assertThatThrownBy(() -> guard.checkUri("http://localhost:3900"))
                .isInstanceOf(OutboundAddressGuard.BlockedHostException.class)
                .hasMessageContaining("one of Aran's own services");
        assertThatCode(() -> guard.checkUri("http://localhost:3901")).doesNotThrowAnyException();
    }

    @Test
    @DisplayName("aran.iceberg.allow-local-locations decides whether a catalog may name a local file")
    void localIcebergLocationsFollowTheSetting() {
        String local = "file:///tmp/warehouse/db/people/metadata/v1.metadata.json";

        assertThatThrownBy(() -> new OutboundGuardConfig().outboundAddressGuard(
                false, "", "", "", "", "", "", "", "", false).checkIcebergLocation("db.people", local))
                .isInstanceOf(OutboundAddressGuard.BlockedHostException.class);
        assertThatCode(() -> new OutboundGuardConfig().outboundAddressGuard(
                false, "", "", "", "", "", "", "", "", true).checkIcebergLocation("db.people", local))
                .doesNotThrowAnyException();
    }

    @Test
    @DisplayName("an own-services entry that is not host:port fails startup and names the entry")
    void malformedOwnServiceFailsStartup() {
        for (String bad : List.of("garage", "garage:", "garage:s3", "garage:0", "garage:70000", ":3900")) {
            assertThatThrownBy(() -> OutboundGuardConfig.declaredEndpoints("fuseki:3030," + bad))
                    .as(bad)
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageContaining("'" + bad + "'");
        }
    }

    @Test
    @DisplayName("the token issuer is not an own service: behind the proxy it is Aran's public address")
    void issuerIsNotOnTheList() throws Exception {
        // The bean method takes no issuer at all; a parameter that came back would put the public
        // address on the list again and refuse Aran's own table catalog as a source.
        var method = java.util.Arrays.stream(OutboundGuardConfig.class.getDeclaredMethods())
                .filter(m -> m.getName().equals("outboundAddressGuard")).findFirst().orElseThrow();
        assertThat(java.util.Arrays.stream(method.getParameters())
                .map(p -> p.getAnnotation(org.springframework.beans.factory.annotation.Value.class).value()))
                .noneMatch(v -> v.contains("issuer"));
    }
}
