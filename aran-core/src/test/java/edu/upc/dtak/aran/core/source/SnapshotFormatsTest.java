package edu.upc.dtak.aran.core.source;

import edu.upc.dtak.aran.core.util.DuckDbSession;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The one place a snapshot's format decides how it is read.
 *
 * <p>Written because there were three such places and they had already drifted — see the class
 * Javadoc. These tests exist less to check a switch statement than to make the next divergence
 * fail rather than ship.
 */
class SnapshotFormatsTest {

    @Test
    @DisplayName("TSV reads as delimited text, not as JSON — the drift this fold fixes")
    void tsv_reads_as_csv() {
        // SnapshotCache said read_csv_auto; both resolvers said read_json_auto. A TSV snapshot was
        // parsed one way when the cache had it and another way when it did not, so the same
        // dataset had two schemas depending on cache state.
        assertThat(SnapshotFormats.readerFor("TSV")).isEqualTo("read_csv_auto");
        assertThat(SnapshotFormats.fileSuffixFor("TSV")).isEqualTo(".tsv");
    }

    @Test
    @DisplayName("the known formats map to their readers")
    void known_formats() {
        assertThat(SnapshotFormats.readerFor("CSV")).isEqualTo("read_csv_auto");
        assertThat(SnapshotFormats.readerFor("PARQUET")).isEqualTo("read_parquet");
        assertThat(SnapshotFormats.readerFor("JSON")).isEqualTo("read_json_auto");
    }

    @ParameterizedTest
    @ValueSource(strings = {"csv", "Csv", "cSV", "parquet", "Parquet", "tsv"})
    @DisplayName("format matching is case-insensitive, because the lake's content types are not normalised")
    void case_insensitive(String format) {
        assertThat(SnapshotFormats.readerFor(format))
                .isEqualTo(SnapshotFormats.readerFor(format.toUpperCase()));
    }

    @Test
    @DisplayName("an absent or unknown format degrades to a parse attempt, never to a failure")
    void unknown_format_falls_back() {
        // The lake records format from the upload's content type, which is absent often enough
        // that throwing here would break datasets that read perfectly well.
        assertThat(SnapshotFormats.readerFor(null)).isEqualTo("read_json_auto");
        assertThat(SnapshotFormats.readerFor("")).isEqualTo("read_json_auto");
        assertThat(SnapshotFormats.readerFor("application/octet-stream")).isEqualTo("read_json_auto");
        assertThat(SnapshotFormats.fileSuffixFor(null)).isEqualTo(".json");
    }

    @Test
    @DisplayName("reader and file suffix agree about what a format is, for every format")
    void reader_and_suffix_cannot_disagree() {
        // The pairing is the invariant: a file written with one format's suffix and read with
        // another's reader is the bug that keeping these apart produces.
        record Pair(String reader, String suffix) {}
        for (String fmt : new String[] {"CSV", "TSV", "PARQUET", "JSON", "", "nonsense"}) {
            Pair p = new Pair(SnapshotFormats.readerFor(fmt), SnapshotFormats.fileSuffixFor(fmt));
            boolean delimited = p.reader().equals("read_csv_auto");
            boolean parquet = p.reader().equals("read_parquet");
            if (delimited) {
                assertThat(p.suffix()).as("delimited format %s", fmt).isIn(".csv", ".tsv");
            } else if (parquet) {
                assertThat(p.suffix()).as("parquet format %s", fmt).isEqualTo(".parquet");
            } else {
                assertThat(p.suffix()).as("json fallback for %s", fmt).isEqualTo(".json");
            }
        }
    }

    @Test
    @DisplayName("a location's quotes are escaped, so a path cannot close the string literal")
    void read_expression_escapes_quotes() {
        assertThat(SnapshotFormats.readExpression("PARQUET", "/tmp/it's here.parquet"))
                .isEqualTo("read_parquet('/tmp/it''s here.parquet')");
    }

    @Test
    @DisplayName("a local parquet file reads by its absolute path, as the hand-built reads did")
    void read_parquet_uses_the_absolute_path() {
        java.nio.file.Path relative = java.nio.file.Path.of("it's.parquet");
        assertThat(SnapshotFormats.readParquet(relative))
                .isEqualTo("read_parquet('"
                        + relative.toAbsolutePath().toString().replace("'", "''") + "')");
    }

    @Test
    @DisplayName("read expressions work over URIs as well as paths")
    void read_expression_over_uri() {
        assertThat(SnapshotFormats.readExpression("CSV", "snapshot://abc-123"))
                .isEqualTo("read_csv_auto('snapshot://abc-123', header=true, sample_size=-1)");
        assertThat(SnapshotFormats.readExpression("JSON", "snapshot://abc-123"))
                .isEqualTo("read_json_auto('snapshot://abc-123', sample_size=-1, map_inference_threshold=-1)");
    }

    // ── the reader contract, run on DuckDB ──────────────────────────────────

    /** Past DuckDB's default sniff sample of 20 480 rows, which is what these tests are about. */
    private static final int ROWS = 25_000;

    @Test
    @DisplayName("a CSV column numeric for 25 000 rows and then 'n/a' reads without error")
    void csv_type_is_decided_over_the_whole_file(@TempDir Path dir) throws Exception {
        StringBuilder csv = new StringBuilder("id,n\n");
        for (int i = 1; i <= ROWS; i++) {
            csv.append(i).append(',').append(i).append('\n');
        }
        csv.append(ROWS + 1).append(",n/a\n");
        Path file = Files.writeString(dir.resolve("late.csv"), csv, StandardCharsets.UTF_8);

        assertThat(column(SnapshotFormats.readExpression("CSV", file.toString()),
                "SELECT n FROM %s WHERE id = " + (ROWS + 1))).containsExactly("n/a");
    }

    @Test
    @DisplayName("a JSON key that first appears in record 25 000 is a column")
    void json_keys_are_read_over_the_whole_file(@TempDir Path dir) throws Exception {
        StringBuilder json = new StringBuilder("[");
        for (int i = 1; i <= ROWS; i++) {
            if (i > 1) json.append(',');
            json.append("{\"id\":").append(i);
            if (i == ROWS) json.append(",\"late\":\"here\"");
            json.append('}');
        }
        json.append(']');
        Path file = Files.writeString(dir.resolve("late.json"), json, StandardCharsets.UTF_8);

        assertThat(column(SnapshotFormats.readExpression("JSON", file.toString()),
                "SELECT late FROM %s WHERE late IS NOT NULL")).containsExactly("here");
    }

    @Test
    @DisplayName("a CSV's first line is its header, stated rather than sniffed")
    void csv_header_is_stated(@TempDir Path dir) throws Exception {
        // Header cells of the same type as the data (years over counts): the sniffer then guesses
        // "no header", and the first line becomes a record under the names column0, column1 —
        // names bootstrap never recorded.
        Path file = Files.writeString(dir.resolve("years.csv"), "2020,2021\n5,6\n", StandardCharsets.UTF_8);
        assertThat(column(SnapshotFormats.readExpression("CSV", file.toString()),
                "SELECT \"2020\" FROM %s")).containsExactly("5");
    }

    private static List<String> column(String read, String sqlTemplate) throws Exception {
        List<String> out = new ArrayList<>();
        try (Connection c = DuckDbSession.open();
             Statement s = c.createStatement();
             ResultSet rs = s.executeQuery(sqlTemplate.formatted(read))) {
            while (rs.next()) {
                out.add(rs.getString(1));
            }
        }
        return out;
    }
}
