package edu.upc.dtak.aran.operators.bootstrapping;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.sun.net.httpserver.HttpServer;
import edu.upc.dtak.aran.core.domain.IcebergCatalogClient;
import edu.upc.dtak.aran.core.domain.IcebergRestRepository;
import edu.upc.dtak.aran.core.net.OutboundAddressGuard;
import edu.upc.dtak.aran.core.testing.IcebergFixtureServer;
import edu.upc.dtak.aran.core.util.DuckDbSession;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * The MATERIALIZED Iceberg copy authenticates an {@code http(s)} data plane the way the live
 * path does: with the catalog's own bearer token. A catalog that serves its files over HTTP —
 * another Aran's produce surface does — answered every read of the copy with a 401, because the
 * extractor bound only an S3 secret.
 *
 * <p>The server here is a stand-in that records the {@code Authorization} header of whatever the
 * real DuckDB requests and refuses without the token; the check of the table's manifests before
 * the copy then fails on the stand-in's content either way, which is not what is under test.
 */
@DisplayName("DuckDbIcebergTableExtractor sends the catalog's bearer token for http(s) files")
class DuckDbIcebergTableExtractorTest {

    private static final String TOKEN = "aran_pat_extract_test";

    private final List<String> authorizations = new CopyOnWriteArrayList<>();
    private HttpServer files;

    @BeforeEach
    void startFileServer() throws Exception {
        try (Connection probe = DuckDbSession.open(); Statement st = probe.createStatement()) {
            st.execute("INSTALL httpfs");
            st.execute("INSTALL iceberg");
        } catch (SQLException unavailable) {
            Assumptions.abort("httpfs/iceberg cannot be installed here: " + unavailable.getMessage());
        }
        files = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        files.createContext("/", exchange -> {
            String auth = exchange.getRequestHeaders().getFirst("Authorization");
            authorizations.add(auth == null ? "<none>" : auth);
            exchange.sendResponseHeaders(("Bearer " + TOKEN).equals(auth) ? 404 : 401, -1);
            exchange.close();
        });
        files.start();
    }

    @AfterEach
    void stopFileServer() {
        if (files != null) {
            files.stop(0);
        }
    }

    private DuckDbIcebergTableExtractor extractorServing(String metadataLocation) {
        IcebergCatalogClient catalog = new IcebergCatalogClient() {
            @Override public Map<String, String> config(IcebergRestRepository repository) {
                return Map.of();
            }

            @Override public List<String> listTables(IcebergRestRepository repository) {
                return List.of("products.people");
            }

            @Override public IcebergTable loadTable(IcebergRestRepository repository, String table) {
                return new IcebergTable(metadataLocation, List.of(), List.of(), List.of());
            }
        };
        return new DuckDbIcebergTableExtractor(Optional.of(catalog), new OutboundAddressGuard(false));
    }

    private static IcebergRestRepository repository(String token) {
        return new IcebergRestRepository(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(),
                "other-aran", "", "http://127.0.0.1:1/api/iceberg", "", token, "S3", "", "", "", "");
    }

    @Test
    @DisplayName("an http metadata location is read with Authorization: Bearer <catalog token>")
    void httpFilesCarryTheCatalogToken() {
        String location = "http://127.0.0.1:" + files.getAddress().getPort()
                + "/api/iceberg/files/people/s1/metadata/v1.metadata.json";

        assertThatThrownBy(() -> extractorServing(location)
                .extract(repository(TOKEN), "products.people", 64L << 20))
                .hasMessageContaining("Iceberg table 'products.people' cannot be read")
                .hasMessageNotContaining(TOKEN);

        assertThat(authorizations).as("what DuckDB sent the file server").isNotEmpty()
                .allMatch(("Bearer " + TOKEN)::equals);
    }

    @Test
    @DisplayName("a stored catalog that now resolves to a link-local address is refused before the catalog is called")
    void storedTargetScreenedAgain() {
        IcebergRestRepository metadataEndpoint = new IcebergRestRepository(UUID.randomUUID(),
                UUID.randomUUID(), UUID.randomUUID(), "other-aran", "",
                "http://169.254.169.254/api/iceberg", "", TOKEN, "S3", "", "", "", "");
        IcebergCatalogClient mustNotBeCalled = new IcebergCatalogClient() {
            @Override public Map<String, String> config(IcebergRestRepository repository) {
                throw new AssertionError("the catalog was called");
            }
            @Override public List<String> listTables(IcebergRestRepository repository) {
                throw new AssertionError("the catalog was called");
            }
            @Override public IcebergTable loadTable(IcebergRestRepository repository, String table) {
                throw new AssertionError("the catalog was called");
            }
        };

        assertThatThrownBy(() -> new DuckDbIcebergTableExtractor(Optional.of(mustNotBeCalled),
                new OutboundAddressGuard(false)).extract(metadataEndpoint, "products.people", 64L << 20))
                .isInstanceOf(OutboundAddressGuard.BlockedHostException.class)
                .hasMessageContaining("link-local");
        assertThat(authorizations).isEmpty();
    }

    @Test
    @DisplayName("a metadata location the catalog names at a link-local address is refused before DuckDB reads it")
    void catalogNamedLocationScreened() {
        assertThatThrownBy(() -> extractorServing("http://169.254.169.254/latest/v1.metadata.json")
                .extract(repository(TOKEN), "products.people", 64L << 20))
                .isInstanceOf(OutboundAddressGuard.BlockedHostException.class)
                .hasMessageContaining("link-local");
    }

    @Test
    @DisplayName("a repository without a token binds no bearer — the read goes out unauthenticated")
    void noTokenNoBearer() {
        String location = "http://127.0.0.1:" + files.getAddress().getPort()
                + "/api/iceberg/files/people/s1/metadata/v1.metadata.json";

        assertThatThrownBy(() -> extractorServing(location)
                .extract(repository(""), "products.people", 64L << 20))
                .hasMessageContaining("Iceberg table 'products.people' cannot be read");

        assertThat(authorizations).isNotEmpty().allMatch("<none>"::equals);
    }

    @Test
    @DisplayName("a metadata location on the local disk is refused before DuckDB reads it")
    void localMetadataLocationRefused() throws Exception {
        java.nio.file.Path local = java.nio.file.Files.createTempFile("aran-local-", ".metadata.json");
        try {
            assertThatThrownBy(() -> extractorServing(local.toUri().toString())
                    .extract(repository(TOKEN), "products.people", 64L << 20))
                    .isInstanceOf(OutboundAddressGuard.BlockedHostException.class)
                    .hasMessageContaining("'products.people'")
                    .hasMessageNotContaining(local.toString());
        } finally {
            java.nio.file.Files.deleteIfExists(local);
        }
    }

    @Test
    @DisplayName("a table whose metadata names a local manifest list is refused before DuckDB reads anything")
    void localManifestListRefused() {
        String location = "http://127.0.0.1:" + files.getAddress().getPort()
                + "/api/iceberg/files/people/s1/metadata/v1.metadata.json";
        IcebergCatalogClient catalog = new IcebergCatalogClient() {
            @Override public Map<String, String> config(IcebergRestRepository repository) {
                return Map.of();
            }
            @Override public List<String> listTables(IcebergRestRepository repository) {
                return List.of("products.people");
            }
            @Override public IcebergTable loadTable(IcebergRestRepository repository, String table) {
                return new IcebergTable(location, List.of(), List.of(),
                        List.of("file:///etc/aran/snap-1.avro"));
            }
        };

        assertThatThrownBy(() -> new DuckDbIcebergTableExtractor(Optional.of(catalog),
                new OutboundAddressGuard(false)).extract(repository(TOKEN), "products.people", 64L << 20))
                .isInstanceOf(OutboundAddressGuard.BlockedHostException.class)
                .hasMessageContaining("'file'");
        assertThat(authorizations).as("DuckDB read nothing").isEmpty();
    }

    @Test
    @DisplayName("a table copies from under its own location; a data file its manifest places on another host is refused by DuckDB, in words that say why")
    void copyConfinedToTheTablesLocation() throws Exception {
        java.nio.file.Path tableDir = java.nio.file.Files.createTempDirectory("aran-extract-table-");
        java.nio.file.Path otherDir = java.nio.file.Files.createTempDirectory("aran-extract-other-");
        HttpServer table = IcebergFixtureServer.serve(tableDir);
        HttpServer other = IcebergFixtureServer.serve(otherDir);
        try {
            Assumptions.assumeTrue(IcebergFixtureServer.hasFixtureLength(table)
                    && IcebergFixtureServer.hasFixtureLength(other), "a five-digit port");
            String base = IcebergFixtureServer.base(table);
            String metadata = base + "/metadata/v1.metadata.json";
            // The catalog's answer names the table's directory, as a real one's location does.
            java.util.function.Function<String, DuckDbIcebergTableExtractor> serving = location ->
                    new DuckDbIcebergTableExtractor(Optional.of(catalogAnswering(location, base)),
                            new OutboundAddressGuard(false));

            IcebergFixtureServer.publish(tableDir, base, base);
            assertThat(serving.apply(metadata).extract(repository(""), "products.people", 64L << 20)
                    .rowCount()).isEqualTo(3);

            IcebergFixtureServer.publish(tableDir, base, IcebergFixtureServer.base(other));
            IcebergFixtureServer.publishData(otherDir);
            assertThatThrownBy(() -> serving.apply(metadata)
                    .extract(repository(""), "products.people", 64L << 20))
                    .hasMessageContaining(IcebergFixtureServer.base(other))
                    .hasMessageContaining("only under the table's own location");
        } finally {
            table.stop(0);
            other.stop(0);
        }
    }

    private static IcebergCatalogClient catalogAnswering(String metadataLocation, String tableDirectory) {
        return new IcebergCatalogClient() {
            @Override public Map<String, String> config(IcebergRestRepository repository) {
                return Map.of();
            }
            @Override public List<String> listTables(IcebergRestRepository repository) {
                return List.of("products.people");
            }
            @Override public IcebergTable loadTable(IcebergRestRepository repository, String table) {
                return new IcebergTable(metadataLocation, List.of(), List.of(tableDirectory), List.of());
            }
        };
    }
}
