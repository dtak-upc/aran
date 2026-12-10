package edu.upc.dtak.aran.operators.queryengine;

import edu.upc.dtak.aran.core.domain.LakeClient;
import edu.upc.dtak.aran.core.domain.ProductCatalog;
import edu.upc.dtak.aran.core.util.DuckDbSession;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Path;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.Statement;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;

/** The cap on what one query may spill to disk. */
class QuerySpillLimitTest {

    private static DuckDbExecutor emptyExecutor() {
        return new DuckDbExecutor(new MappingCatalog(Map.of(), List.of(), List.of(), "v1"),
                d -> "(SELECT 1)");
    }

    @Test
    @DisplayName("a query that would spill past the cap fails instead of filling the disk")
    void spillPastTheCapFails(@TempDir Path dir) throws Exception {
        try (DuckDbExecutor exec = emptyExecutor()) {
            exec.withMaxTempDirectorySize("1MiB").prepare();
            // Small enough that sorting the rows below has to spill.
            exec.execute("SET memory_limit='32MB'");
            String target = dir.resolve("out.parquet").toAbsolutePath().toString();
            assertThatThrownBy(() -> exec.execute("COPY (SELECT i, md5(i::VARCHAR) AS h"
                    + " FROM range(5000000) t(i) ORDER BY h) TO '" + target + "' (FORMAT PARQUET)"))
                    .hasMessageContaining("max_temp_directory_size");
        }
    }

    @Test
    @DisplayName("the cap is set before the lockdown, which refuses any later SET")
    void capSurvivesTheLockdown(@TempDir Path dir) throws Exception {
        try (DuckDbExecutor exec = emptyExecutor()) {
            exec.restrictFilesystemTo(List.of(dir)).withMaxTempDirectorySize("1MiB").prepare();
            assertThat(exec.run("SELECT current_setting('max_temp_directory_size') AS s").rows())
                    .containsExactly(List.of("1.0 MiB"));
        }
    }

    @Test
    @DisplayName("the products tier caps its session too")
    void productsTierIsCapped(@TempDir Path dir) throws Exception {
        try (ProductSqlExecutor exec = new ProductSqlExecutor(UUID.randomUUID(),
                ProductCatalog.of(List.of()), new SnapshotCache(mock(LakeClient.class), "", 0L),
                mock(LakeClient.class), dir)) {
            exec.registerReferencedBy("SELECT 1");
            exec.limitTempDirectory("1MiB");
            exec.lockDown(List.of(dir));
            Path target = dir.resolve("setting.parquet");
            exec.copyToParquet("SELECT current_setting('max_temp_directory_size') AS s", target,
                    Duration.ofMinutes(1));
            try (Connection c = DuckDbSession.open(); Statement st = c.createStatement();
                 ResultSet rs = st.executeQuery("SELECT s FROM read_parquet('" + target + "')")) {
                assertThat(rs.next()).isTrue();
                assertThat(rs.getString(1)).isEqualTo("1.0 MiB");
            }
        }
    }

    @Test
    @DisplayName("a cap of zero is refused at startup: DuckDB accepts it, and every query that spills would fail")
    void zeroCapIsRefused() {
        QueryEngineOperator operator = QueryEngineFixtures.operator().build();
        for (String zero : List.of("0GiB", "0 MB", "0.0GiB")) {
            assertThatThrownBy(() -> operator.setMaxTempDirectorySize(zero))
                    .as(zero)
                    .isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("aran.query.max-temp-directory-size");
        }
        operator.setMaxTempDirectorySize("0.5GiB");
        operator.setMaxTempDirectorySize("10 GiB");
    }
}
