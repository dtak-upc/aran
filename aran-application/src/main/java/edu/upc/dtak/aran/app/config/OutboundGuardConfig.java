package edu.upc.dtak.aran.app.config;

import edu.upc.dtak.aran.core.net.OutboundAddressGuard;
import java.net.URI;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * The outbound-address guard as one shared bean, so every path that opens a connection to a
 * user-supplied host screens it the same way (sec-audit F-S1-1/F-S1-11). Before this, only
 * {@code DataRepositoryService}'s test/scan/preview paths screened; the bootstrap, import,
 * catalog-harvest and object-storage paths connected unscreened, so with
 * {@code block-private-networks} on the cloud-metadata endpoint and internal hosts were reachable
 * there even though test/scan would refuse them.
 *
 * <p>{@code aran.security.block-private-networks} is off by default because Aran is normally
 * deployed beside the databases it federates, and flipped on for a multi-tenant SaaS.
 *
 * <p>The guard is also handed Aran's own services, read from the addresses this process already
 * uses to reach them, so a repository can never name one of them whatever the flag says. A blank
 * property is skipped; a property that does not parse as a URI is skipped too, with a warning,
 * rather than failing startup over a check that the service's own client would fail on first.
 *
 * <p>The token issuer is not on that list. Behind the {@code /auth} proxy it is Aran's public
 * address, which every member already reaches with their own credentials, and listing it refused
 * every other service published at that address and port, Aran's own table catalog included.
 * Keycloak itself is covered by its admin URL, the JWK set URL and the proxy target.
 *
 * <p>{@code aran.security.own-services} adds services Aran has no URL for, as {@code host:port}
 * pairs: the lake's object store is the one a standalone install has. An entry that is not
 * {@code host:port} fails startup, because a typo there would silently leave the service open.
 *
 * <p>{@code aran.iceberg.allow-local-locations} lets an Iceberg catalog name a local file, for
 * development over a local warehouse; see {@link OutboundAddressGuard#checkIcebergLocation}.
 */
@Configuration
class OutboundGuardConfig {

    private static final Logger log = LoggerFactory.getLogger(OutboundGuardConfig.class);

    @Bean
    OutboundAddressGuard outboundAddressGuard(
            @Value("${aran.security.block-private-networks:false}") boolean blockPrivateNetworks,
            @Value("${spring.datasource.url:}") String datasourceUrl,
            @Value("${aran.fuseki.base-url:}") String fusekiUrl,
            @Value("${aran.lake.url:}") String lakeUrl,
            @Value("${aran.freyja.url:}") String freyjaUrl,
            @Value("${aran.identity.keycloak.base-url:}") String keycloakAdminUrl,
            @Value("${spring.security.oauth2.resourceserver.jwt.jwk-set-uri:}") String jwkSetUri,
            @Value("${aran.auth-proxy.target:}") String authProxyTarget,
            @Value("${aran.security.own-services:}") String ownServices,
            @Value("${aran.iceberg.allow-local-locations:false}") boolean allowLocalIcebergLocations) {
        Map<String, String> urls = new LinkedHashMap<>();
        urls.put("spring.datasource.url", datasourceUrl);
        urls.put("aran.fuseki.base-url", fusekiUrl);
        urls.put("aran.lake.url", lakeUrl);
        urls.put("aran.freyja.url", freyjaUrl);
        urls.put("aran.identity.keycloak.base-url", keycloakAdminUrl);
        urls.put("spring.security.oauth2.resourceserver.jwt.jwk-set-uri", jwkSetUri);
        urls.put("aran.auth-proxy.target", authProxyTarget);
        List<OutboundAddressGuard.Endpoint> own = new ArrayList<>(ownEndpoints(urls));
        own.addAll(declaredEndpoints(ownServices));
        if (allowLocalIcebergLocations) {
            log.warn("aran.iceberg.allow-local-locations is true: an Iceberg catalog can have Aran"
                    + " read any local file this process can read. Keep it off wherever someone"
                    + " other than the operator can register a catalog.");
        }
        return new OutboundAddressGuard(blockPrivateNetworks, own, allowLocalIcebergLocations);
    }

    /** The {@code host:port} pairs of {@code aran.security.own-services}; blank means none. */
    static List<OutboundAddressGuard.Endpoint> declaredEndpoints(@Nullable String ownServices) {
        List<OutboundAddressGuard.Endpoint> endpoints = new ArrayList<>();
        if (ownServices == null) {
            return endpoints;
        }
        for (String entry : ownServices.split(",")) {
            String trimmed = entry.trim();
            if (trimmed.isEmpty()) {
                continue;
            }
            int colon = trimmed.lastIndexOf(':');
            int port = -1;
            if (colon > 0) {
                try {
                    port = Integer.parseInt(trimmed.substring(colon + 1));
                } catch (NumberFormatException e) {
                    port = -1;
                }
            }
            if (port < 1 || port > 65_535) {
                throw new IllegalStateException("aran.security.own-services: '" + trimmed
                        + "' is not host:port (for example garage:3900)");
            }
            endpoints.add(new OutboundAddressGuard.Endpoint(trimmed.substring(0, colon), port));
        }
        return endpoints;
    }

    /**
     * One endpoint per configured URL whose host and port can be read. A URL that is set but whose
     * host or port cannot be read (a multi-host JDBC URL, {@code jdbc:postgresql:aran}) is logged
     * by its property name, never its value (a datasource URL can carry a password): otherwise the
     * guard would run without that service on its list and nothing would say so.
     */
    static List<OutboundAddressGuard.Endpoint> ownEndpoints(Map<String, @Nullable String> urlsByProperty) {
        List<OutboundAddressGuard.Endpoint> endpoints = new ArrayList<>();
        urlsByProperty.forEach((property, url) -> {
            if (url == null || url.isBlank()) {
                return;
            }
            String trimmed = url.trim();
            String host;
            try {
                host = URI.create(trimmed.startsWith("jdbc:") ? trimmed.substring(5) : trimmed).getHost();
            } catch (IllegalArgumentException e) {
                host = null;
            }
            int port = OutboundAddressGuard.portOf(trimmed);
            if (host != null && port >= 0) {
                endpoints.add(new OutboundAddressGuard.Endpoint(host, port));
            } else {
                log.warn("The host and port of {} could not be read, so the outbound guard does not "
                        + "know that service and will not refuse it as a repository target", property);
            }
        });
        return List.copyOf(endpoints);
    }
}
