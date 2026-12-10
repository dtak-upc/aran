package edu.upc.dtak.aran.operators.bootstrapping;

import edu.upc.dtak.aran.core.domain.ParquetExtract;
import edu.upc.dtak.aran.core.util.DuckDbSession;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.Statement;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * The COPY tail the object-storage and Iceberg extractors share, over a read DuckDB answers with
 * no extension — the extractors' own tests need httpfs or iceberg and a store to reach.
 */
@DisplayName("ParquetCopy — COPY into the staged file, the import ceiling, the row count")
class ParquetCopyTest {

    @Test
    @DisplayName("the read lands as parquet bytes with its row count, over a file that already exists")
    void copiesAndCounts(@TempDir Path dir) throws Exception {
        Path target = Files.createTempFile(dir, "copy-", ".parquet");

        try (Connection conn = DuckDbSession.open(); Statement stmt = conn.createStatement()) {
            ParquetExtract copied = ParquetCopy.copy(stmt, "range(5)", target, 1L << 20,
                    "object 's3://b/k'", "object 's3://b/k'");

            assertThat(copied.rowCount()).isEqualTo(5);
            assertThat(new String(copied.parquet(), 0, 4, StandardCharsets.US_ASCII))
                    .isEqualTo("PAR1");
        }
    }

    @Test
    @DisplayName("a failed COPY names the copy subject and keeps the engine's reason")
    void copyFailure(@TempDir Path dir) throws Exception {
        Path target = Files.createTempFile(dir, "copy-", ".parquet");
        String missing = dir.resolve("absent.parquet").toAbsolutePath().toString();

        try (Connection conn = DuckDbSession.open(); Statement stmt = conn.createStatement()) {
            assertThatThrownBy(() -> ParquetCopy.copy(stmt, "read_parquet('" + missing + "')",
                    target, 1L << 20, "Iceberg table 'ns.t'", "table 'ns.t'"))
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageStartingWith("failed to copy Iceberg table 'ns.t': ")
                    .hasMessageContaining("absent.parquet");
        }
    }

    @Test
    @DisplayName("a copy over the ceiling is refused in the ceiling subject's words")
    void overCeiling(@TempDir Path dir) throws Exception {
        Path target = Files.createTempFile(dir, "copy-", ".parquet");

        try (Connection conn = DuckDbSession.open(); Statement stmt = conn.createStatement()) {
            assertThatThrownBy(() -> ParquetCopy.copy(stmt, "range(1000)", target, 16,
                    "Iceberg table 'ns.t'", "table 'ns.t'"))
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageStartingWith("table 'ns.t' produced ")
                    .hasMessageEndingWith(" bytes of parquet, over the 16-byte import ceiling");
        }
    }
}
