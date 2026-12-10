package edu.upc.dtak.aran.operators.bootstrapping;

import static edu.upc.dtak.aran.core.testing.IcebergFixtureServer.base;
import static edu.upc.dtak.aran.core.testing.IcebergFixtureServer.manifestName;
import static edu.upc.dtak.aran.core.testing.IcebergFixtureServer.publish;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.sun.net.httpserver.HttpServer;
import edu.upc.dtak.aran.core.domain.IcebergCatalogClient;
import edu.upc.dtak.aran.core.domain.IcebergRestRepository;
import edu.upc.dtak.aran.core.net.OutboundAddressGuard;
import edu.upc.dtak.aran.core.testing.IcebergFixtureServer;
import edu.upc.dtak.aran.core.util.DuckDbSession;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * The copy of an Iceberg table whose manifests cannot be read fails as an ordinary job failure
 * naming the table, and the process carries on.
 *
 * <p><b>If this module's test run stops with "finished with non-zero exit value 134", look here
 * first.</b> On the pinned DuckDB, {@code iceberg_scan} aborts the whole process when it cannot
 * read a manifest, so a regression in the check the copy runs first kills the test JVM and every
 * result the fork had not reported yet. That is why the test that would die that way is in a class
 * of its own. It copies a healthy table after the failure, which is the assertion that the process
 * survived.
 */
@DisplayName("the copy of an Iceberg table whose manifests cannot be read is an ordinary failure")
class IcebergCopyManifestPreflightTest {

    @BeforeEach
    void extensions() {
        try (Connection probe = DuckDbSession.open(); Statement st = probe.createStatement()) {
            st.execute("INSTALL httpfs");
            st.execute("INSTALL iceberg");
        } catch (SQLException unavailable) {
            Assumptions.abort("httpfs/iceberg cannot be installed here: " + unavailable.getMessage());
        }
    }

    @Test
    @DisplayName("a manifest that answers 404 fails the copy naming the table, and the next copy runs")
    void missingManifestFailsTheCopy() throws Exception {
        Path missingDir = Files.createTempDirectory("aran-copy-preflight-");
        Path healthyDir = Files.createTempDirectory("aran-copy-preflight-healthy-");
        ConcurrentMap<String, AtomicInteger> requests = new ConcurrentHashMap<>();
        HttpServer missing = IcebergFixtureServer.serve(missingDir, Set.of(manifestName()), requests);
        HttpServer healthy = IcebergFixtureServer.serve(healthyDir, Set.of(), requests);
        try {
            Assumptions.assumeTrue(IcebergFixtureServer.hasFixtureLength(missing)
                    && IcebergFixtureServer.hasFixtureLength(healthy), "a five-digit port");
            publish(missingDir, base(missing), base(missing));
            publish(healthyDir, base(healthy), base(healthy));

            assertThatThrownBy(() -> extractorFor(missing)
                    .extract(repository(), "products.people", 64L << 20))
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageStartingWith("Iceberg table 'products.people' cannot be read")
                    .hasMessageContaining("404");

            assertThat(extractorFor(healthy).extract(repository(), "products.people", 64L << 20)
                    .rowCount()).isEqualTo(3);
        } finally {
            missing.stop(0);
            healthy.stop(0);
        }
    }

    private static DuckDbIcebergTableExtractor extractorFor(HttpServer table) {
        String location = base(table) + "metadata/v1.metadata.json";
        IcebergCatalogClient catalog = new IcebergCatalogClient() {
            @Override public Map<String, String> config(IcebergRestRepository repository) {
                return Map.of();
            }
            @Override public List<String> listTables(IcebergRestRepository repository) {
                return List.of("products.people");
            }
            @Override public IcebergTable loadTable(IcebergRestRepository repository, String name) {
                return new IcebergTable(location, List.of(), List.of(base(table)), List.of());
            }
        };
        return new DuckDbIcebergTableExtractor(Optional.of(catalog), new OutboundAddressGuard(false));
    }

    private static IcebergRestRepository repository() {
        return new IcebergRestRepository(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(),
                "catalog", "", "http://127.0.0.1:1/api/iceberg", "", "", "S3", "", "", "", "");
    }
}
