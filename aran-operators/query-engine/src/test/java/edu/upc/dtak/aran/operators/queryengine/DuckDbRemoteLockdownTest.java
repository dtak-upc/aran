package edu.upc.dtak.aran.operators.queryengine;

import static edu.upc.dtak.aran.core.testing.IcebergFixtureServer.base;
import static edu.upc.dtak.aran.core.testing.IcebergFixtureServer.publish;
import static edu.upc.dtak.aran.core.testing.IcebergFixtureServer.publishData;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.sun.net.httpserver.HttpServer;
import edu.upc.dtak.aran.core.testing.IcebergFixtureServer;
import edu.upc.dtak.aran.core.util.DuckDbSession;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * A query that reads a remote source is locked down like any other: the connection may read the
 * remote prefixes its sources were given and its own directories, and nothing else, local or
 * remote. The Iceberg table is the product fixture, served over HTTP by {@link IcebergFixtureServer}.
 *
 * <p>What it proves is what screening cannot: the manifests are Avro files only DuckDB reads, so a
 * data file a manifest places on another host, or a local file a statement names, can only be
 * refused by the engine itself.
 */
@DisplayName("a remote read is locked down to its own prefixes")
class DuckDbRemoteLockdownTest {

    private HttpServer table;
    private HttpServer elsewhere;
    private Path served;
    private Path servedElsewhere;

    @BeforeEach
    void serve() throws Exception {
        try (Connection probe = DuckDbSession.open(); Statement st = probe.createStatement()) {
            st.execute("INSTALL httpfs");
            st.execute("INSTALL iceberg");
        } catch (SQLException unavailable) {
            Assumptions.abort("httpfs/iceberg cannot be installed here: " + unavailable.getMessage());
        }
        served = Files.createTempDirectory("aran-remote-lockdown-");
        servedElsewhere = Files.createTempDirectory("aran-remote-lockdown-elsewhere-");
        table = IcebergFixtureServer.serve(served);
        elsewhere = IcebergFixtureServer.serve(servedElsewhere);
        Assumptions.assumeTrue(IcebergFixtureServer.hasFixtureLength(table)
                && IcebergFixtureServer.hasFixtureLength(elsewhere), "a five-digit port");
    }

    @AfterEach
    void stop() {
        for (HttpServer server : new HttpServer[] {table, elsewhere}) {
            if (server != null) {
                server.stop(0);
            }
        }
    }

    @Test
    @DisplayName("an Iceberg table under its prefix reads; a data file on another host is refused")
    void icebergConfinedToItsPrefix() throws Exception {
        publish(served, base(table), base(table));
        try (DuckDbExecutor exec = icebergExecutor(base(table))) {
            assertThat(exec.run("SELECT * FROM int_C").rows()).hasSize(3);
        }

        // Metadata and manifests on the table's host, the data file a manifest names elsewhere.
        publish(served, base(table), base(elsewhere));
        publishData(servedElsewhere);
        try (DuckDbExecutor exec = icebergExecutor(base(table))) {
            assertThatThrownBy(() -> exec.run("SELECT * FROM int_C"))
                    .hasMessageContaining(base(elsewhere))
                    .hasMessageContaining("disabled by configuration");
        }
    }

    @Test
    @DisplayName("the lockdown already holds while the views bind")
    void viewsBindLockedDown() throws Exception {
        // An Iceberg view reads its manifest list and every manifest while it binds, and the paths
        // in a manifest reach no screen. A source read that binds outside the prefixes stands in
        // for such a manifest: it must be refused before anything is fetched, not at the first row.
        Files.writeString(servedElsewhere.resolve("x.csv"), "title\nFROM_ELSEWHERE\n");
        assertThatThrownBy(() -> executor(base(table), "read_csv_auto('" + base(elsewhere) + "x.csv')"))
                .hasMessageContaining(base(elsewhere))
                .hasMessageContaining("disabled by configuration");

        Path secret = Files.createTempFile("aran-remote-lockdown-bind-", ".csv");
        Files.writeString(secret, "title\nSHOULD_NOT_BE_READABLE\n");
        try {
            assertThatThrownBy(() -> executor(base(table), "read_csv_auto('" + secret.toAbsolutePath() + "')"))
                    .hasMessageContaining("disabled by configuration");
        } finally {
            Files.deleteIfExists(secret);
        }
    }

    @Test
    @DisplayName("after the lockdown a local file outside the allowlist is unreadable, by iceberg_scan or a plain read, and the configuration cannot be reopened")
    void localFilesStayClosed() throws Exception {
        publish(served, base(table), base(table));
        Path secret = Files.createTempFile("aran-remote-lockdown-secret-", ".csv");
        Files.writeString(secret, "col\nSHOULD_NOT_BE_READABLE\n");
        Path localTable = Files.createTempDirectory("aran-remote-lockdown-local-");
        Files.copy(served.resolve("metadata/v1.metadata.json"), localTable.resolve("v1.metadata.json"));
        try (DuckDbExecutor exec = icebergExecutor(base(table))) {
            assertThatThrownBy(() -> exec.run("SELECT * FROM '" + secret.toAbsolutePath() + "'"))
                    .hasMessageContaining("disabled by configuration");
            assertThatThrownBy(() -> exec.run("SELECT * FROM iceberg_scan('"
                    + localTable.resolve("v1.metadata.json").toAbsolutePath() + "')"))
                    .hasMessageContaining("disabled by configuration");
            assertThatThrownBy(() -> exec.run("SELECT * FROM read_csv_auto('"
                    + base(elsewhere) + "x.csv')"))
                    .hasMessageContaining("disabled by configuration");
            assertThatThrownBy(() -> exec.execute("SET enable_external_access=true"))
                    .hasMessageContaining("locked");
            assertThatThrownBy(() -> exec.execute("SET allowed_directories=['/']"))
                    .hasMessageContaining("locked");
        } finally {
            Files.deleteIfExists(secret);
        }
    }

    /** One class over one Iceberg source, its prefix registered the way the resolver does. */
    private static DuckDbExecutor icebergExecutor(String prefix) throws IOException {
        return executor(prefix, "iceberg_scan('" + prefix + "metadata/v1.metadata.json')");
    }

    /** One class over one source read by {@code scan}, with {@code prefix} registered. */
    private static DuckDbExecutor executor(String prefix, String scan) throws IOException {
        MappingCatalog.SourceView view = new MappingCatalog.SourceView(
                "ds", "SELECT * FROM ${SNAPSHOT}", Map.of("title", "title"));
        MappingCatalog catalog = new MappingCatalog(
                Map.of("urn:C", new MappingCatalog.IntegratedClass("urn:C", List.of(view))),
                List.of(), List.of(), "v1");
        ConnectionSetup setup = new ConnectionSetup();
        setup.addReadPrefixes(List.of(prefix));
        DuckDbExecutor exec = new DuckDbExecutor(catalog, datasetId -> scan)
                .withConnectionSetup(setup)
                .restrictFilesystemTo(List.of(Files.createTempDirectory("aran-remote-lockdown-own-")));
        exec.prepare();
        return exec;
    }
}
