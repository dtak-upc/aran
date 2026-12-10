package edu.upc.dtak.aran.operators.queryengine;

import static edu.upc.dtak.aran.core.testing.IcebergFixtureServer.base;
import static edu.upc.dtak.aran.core.testing.IcebergFixtureServer.manifestName;
import static edu.upc.dtak.aran.core.testing.IcebergFixtureServer.publish;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;

import com.sun.net.httpserver.HttpServer;
import edu.upc.dtak.aran.core.domain.DataProduct;
import edu.upc.dtak.aran.core.domain.LakeClient;
import edu.upc.dtak.aran.core.domain.ProductAccessMode;
import edu.upc.dtak.aran.core.domain.ProductCatalog;
import edu.upc.dtak.aran.core.testing.IcebergFixtureServer;
import edu.upc.dtak.aran.core.testing.TestProjects;
import edu.upc.dtak.aran.core.util.DuckDbSession;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * An Iceberg table whose manifests cannot be read fails the one statement that reads it, at every
 * place the query engine binds an {@code iceberg_scan}, and the process carries on.
 *
 * <p><b>If this module's test run stops with "finished with non-zero exit value 134", look here
 * first.</b> On the pinned DuckDB, {@code iceberg_scan} aborts the whole process when it cannot
 * read a manifest while its view binds (the extension rethrows from a destructor), so a regression
 * in the check that runs first does not fail one test: it kills the test JVM and every result the
 * fork had not reported yet. That is why every test that would die that way is in this one class.
 * Each test also opens a second connection after the failure and reads from it, which is the
 * assertion that the process survived.
 */
@DisplayName("an Iceberg table whose manifests cannot be read is an ordinary error")
class IcebergManifestPreflightTest {

    private static final String TABLE = "db.people";

    private final ConcurrentMap<String, AtomicInteger> gets = new ConcurrentHashMap<>();
    private final List<HttpServer> servers = new ArrayList<>();
    private Path served;

    @BeforeEach
    void extensions() throws Exception {
        try (Connection probe = DuckDbSession.open(); Statement st = probe.createStatement()) {
            st.execute("INSTALL httpfs");
            st.execute("INSTALL iceberg");
        } catch (SQLException unavailable) {
            Assumptions.abort("httpfs/iceberg cannot be installed here: " + unavailable.getMessage());
        }
        served = Files.createTempDirectory("aran-preflight-");
    }

    @AfterEach
    void stop() {
        servers.forEach(server -> server.stop(0));
    }

    private HttpServer serve(Path root, Set<String> notFound) throws IOException {
        HttpServer server = IcebergFixtureServer.serve(root, notFound, gets);
        servers.add(server);
        Assumptions.assumeTrue(IcebergFixtureServer.hasFixtureLength(server), "a five-digit port");
        return server;
    }

    /** A table whose one manifest answers 404, published and served. */
    private HttpServer tableWithMissingManifest() throws IOException {
        HttpServer table = serve(served, Set.of(manifestName()));
        publish(served, base(table), base(table));
        return table;
    }

    private static String metadataLocation(HttpServer table) {
        return base(table) + "metadata/v1.metadata.json";
    }

    private static String scan(HttpServer table) {
        return "iceberg_scan('" + metadataLocation(table) + "')";
    }

    private static ConnectionSetup setupFor(HttpServer table) {
        ConnectionSetup setup = new ConnectionSetup();
        setup.addReadPrefixes(List.of(base(table)));
        setup.addIcebergTable(TABLE, metadataLocation(table));
        return setup;
    }

    /** One class over one source read by {@code scan}, locked down, not yet prepared. */
    private static DuckDbExecutor executor(String scan, ConnectionSetup setup) throws IOException {
        MappingCatalog.SourceView view = new MappingCatalog.SourceView(
                "ds", "SELECT * FROM ${SNAPSHOT}", Map.of("title", "title"));
        MappingCatalog catalog = new MappingCatalog(
                Map.of("urn:C", new MappingCatalog.IntegratedClass("urn:C", List.of(view))),
                List.of(), List.of(), "v1");
        return new DuckDbExecutor(catalog, datasetId -> scan)
                .withConnectionSetup(setup)
                .restrictFilesystemTo(List.of(Files.createTempDirectory("aran-preflight-own-")));
    }

    /** A healthy table on a fresh server and a fresh connection reads: the process is alive. */
    private void anotherQueryStillRuns() throws Exception {
        Path healthy = Files.createTempDirectory("aran-preflight-healthy-");
        HttpServer table = serve(healthy, Set.of());
        publish(healthy, base(table), base(table));
        try (DuckDbExecutor exec = executor(scan(table), setupFor(table))) {
            exec.prepare();
            assertThat(exec.run("SELECT * FROM int_C").rows()).hasSize(3);
        }
    }

    @Test
    @DisplayName("a query over a table whose manifest answers 404 fails naming the table, and the next query runs")
    void queryOverMissingManifest() throws Exception {
        HttpServer table = tableWithMissingManifest();

        try (DuckDbExecutor exec = executor(scan(table), setupFor(table))) {
            assertThatThrownBy(exec::prepare)
                    .hasMessageContaining("Iceberg table '" + TABLE + "'")
                    .hasMessageContaining("manifests could not be read")
                    .hasMessageContaining("404")
                    .satisfies(failure -> assertThat(EngineErrors.rootMessage(failure))
                            .as("what the operator's failed result says, once")
                            .containsOnlyOnce("Iceberg table '" + TABLE + "' cannot be read"));
        }
        anotherQueryStillRuns();
    }

    @Test
    @DisplayName("a query over a table whose manifests are outside its location is refused in words that say why, and the next query runs")
    void queryOverManifestsElsewhere() throws Exception {
        Path servedElsewhere = Files.createTempDirectory("aran-preflight-elsewhere-");
        HttpServer table = serve(served, Set.of());
        HttpServer elsewhere = serve(servedElsewhere, Set.of());
        publish(served, base(table), base(elsewhere), base(table));
        publish(servedElsewhere, base(table), base(elsewhere), base(table));

        try (DuckDbExecutor exec = executor(scan(table), setupFor(table))) {
            assertThatThrownBy(exec::prepare)
                    .hasMessageContaining("Iceberg table '" + TABLE + "'")
                    .hasMessageContaining(base(elsewhere))
                    .hasMessageContaining("disabled by configuration")
                    .hasMessageContaining("only under the table's own location");
        }
        assertThat(gets).as("the manifest elsewhere was never fetched").doesNotContainKey(manifestName());
        anotherQueryStillRuns();
    }

    @Test
    @DisplayName("a healthy table still answers; its scan fetches the manifest list and each manifest once, and the metadata file is not checked again")
    void healthyTableReadsEachManifestOnce() throws Exception {
        // The manifests fetched once is DuckDB's external file cache: the scan reads the bytes
        // the check read. The single HEAD is the HTTP metadata cache this connection turns on;
        // without it the metadata file is checked again by every statement (six times here). The
        // metadata file's body is fetched again by each statement either way.
        HttpServer table = serve(served, Set.of());
        publish(served, base(table), base(table));

        try (DuckDbExecutor exec = executor(scan(table), setupFor(table))) {
            exec.prepare();
            assertThat(exec.run("SELECT * FROM int_C").rows()).hasSize(3);
        }

        String manifestList = gets.keySet().stream().filter(name -> name.startsWith("snap-"))
                .findFirst().orElseThrow();
        assertThat(gets.get(manifestName())).as("GETs of the manifest").hasValue(1);
        assertThat(gets.get(manifestList)).as("GETs of the manifest list").hasValue(1);
        assertThat(gets.get("HEAD v1.metadata.json")).as("HEADs of the metadata file").hasValue(1);
    }

    @Test
    @DisplayName("verify-wrapper's source view over a table whose manifest answers 404 is not bound, and the next query runs")
    void verifyWrapperOverMissingManifest() throws Exception {
        HttpServer table = tableWithMissingManifest();

        try (Connection conn = DuckDbSession.open(); Statement st = conn.createStatement()) {
            assertThatThrownBy(() -> WrapperVerifier.bindSourceView(st, "src_ds", scan(table),
                    setupFor(table), List.of(Files.createTempDirectory("aran-preflight-own-"))))
                    .hasMessageContaining("Iceberg table '" + TABLE + "'")
                    .hasMessageContaining("404");
        }
        anotherQueryStillRuns();
    }

    /** A product executor whose one VIRTUAL product reads {@code table} through a source view. */
    private static ProductSqlExecutor virtualProductOver(HttpServer table) throws Exception {
        DataProduct product = DataProduct.draft(UUID.randomUUID(), UUID.randomUUID(),
                        TestProjects.DEFAULT, "people_live", null, "SELECT * FROM C",
                        UUID.randomUUID(), null, Instant.parse("2026-01-01T00:00:00Z"),
                        ProductAccessMode.VIRTUAL)
                .virtualReady(null);
        List<String> graphDdl = List.of(
                "CREATE OR REPLACE VIEW src_ds AS SELECT * FROM " + scan(table));
        ProductSqlExecutor exec = new ProductSqlExecutor(UUID.randomUUID(),
                ProductCatalog.of(List.of(product)),
                new SnapshotCache(mock(LakeClient.class), "", 0L), mock(LakeClient.class),
                QueryTempDir.get());
        return exec.withVirtualContext(graphDdl, p -> "SELECT * FROM src_ds", setupFor(table));
    }

    @Test
    @DisplayName("a virtual product over a table whose manifest answers 404 fails naming the table, and the next query runs")
    void virtualProductOverMissingManifest() throws Exception {
        HttpServer table = tableWithMissingManifest();

        try (ProductSqlExecutor exec = virtualProductOver(table)) {
            exec.lockDown(List.of(QueryTempDir.get()));
            assertThatThrownBy(() -> exec.registerReferencedBy("SELECT * FROM products.people_live"))
                    .hasMessageContaining("Iceberg table '" + TABLE + "'")
                    .hasMessageContaining("404");
        }
        anotherQueryStillRuns();
    }

    @Test
    @DisplayName("a virtual product over a table whose manifests are outside its location is refused in words that say why, and the manifest is never fetched")
    void virtualProductOverManifestsElsewhere() throws Exception {
        Path servedElsewhere = Files.createTempDirectory("aran-preflight-elsewhere-");
        HttpServer table = serve(served, Set.of());
        HttpServer elsewhere = serve(servedElsewhere, Set.of());
        publish(served, base(table), base(elsewhere), base(table));
        publish(servedElsewhere, base(table), base(elsewhere), base(table));

        try (ProductSqlExecutor exec = virtualProductOver(table)) {
            exec.lockDown(List.of(QueryTempDir.get()));
            assertThatThrownBy(() -> exec.registerReferencedBy("SELECT * FROM products.people_live"))
                    .hasMessageContaining("Iceberg table '" + TABLE + "'")
                    .hasMessageContaining(base(elsewhere))
                    .hasMessageContaining("only under the table's own location");
        }
        assertThat(gets).as("the manifest elsewhere was never fetched").doesNotContainKey(manifestName());
        anotherQueryStillRuns();
    }

    @Test
    @DisplayName("a virtual product's graph views do not bind on a connection that is not locked down yet, so nothing is fetched outside the lockdown")
    void virtualProductBeforeLockdownIsRefused() throws Exception {
        Path servedElsewhere = Files.createTempDirectory("aran-preflight-elsewhere-");
        HttpServer table = serve(served, Set.of());
        HttpServer elsewhere = serve(servedElsewhere, Set.of());
        publish(served, base(table), base(elsewhere), base(table));
        publish(servedElsewhere, base(table), base(elsewhere), base(table));

        try (ProductSqlExecutor exec = virtualProductOver(table)) {
            assertThatThrownBy(() -> exec.registerReferencedBy("SELECT * FROM products.people_live"))
                    .isInstanceOf(IllegalStateException.class);
        }
        assertThat(gets).as("nothing of the table was fetched").isEmpty();
    }
}
