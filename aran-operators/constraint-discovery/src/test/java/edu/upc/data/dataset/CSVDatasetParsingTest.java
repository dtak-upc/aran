package edu.upc.data.dataset;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import edu.upc.data.schema.Column;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Pins what {@link CSVDataset} reads out of a file: the header names, the inferred column types
 * and every cell. The expected values were recorded from javacsv, the parser this class used
 * before commons-csv, so a change here is a change in what constraint discovery sees. The
 * recorded differences are text after a closing quote, which javacsv dropped, and whitespace other
 * than a space or a tab at a cell's edges (or a tab ending the file), which javacsv kept.
 */
class CSVDatasetParsingTest {

    @Test
    @DisplayName("Quoted delimiters, doubled quotes, padding, an empty line and a trailing delimiter read as before")
    void readsTheSameCellsAsBefore(@TempDir Path dir) throws IOException {
        Path file = dir.resolve("data.csv");
        Files.writeString(file, String.join("\n",
                "id,name, note ,score,extra",
                "1,\"Smith, John\",\"He said \"\"hi\"\"\",  7.5 ,",
                "2,  padded  ,  \"  quoted pad  \"  ,8.0,last,",
                "",
                "3,\"multi",
                "line\",x,9.25,z",
                "4,short",
                ""), StandardCharsets.UTF_8);

        CSVDataset dataset = new CSVDataset(file.toString(), 100, 1L);

        assertThat(Arrays.stream(dataset.schema.columns).map(c -> c.name))
                .containsExactly("id", "name", "note", "score", "extra");
        assertThat(Arrays.stream(dataset.schema.columns).map(c -> c.type))
                .containsExactly(Column.Type.INTEGER, Column.Type.STRING, Column.Type.STRING,
                        Column.Type.REAL, Column.Type.STRING);
        assertThat(dataset.size).isEqualTo(4);
        assertThat(rows(dataset)).containsExactly(
                "1|Smith, John|He said \"hi\"|7.5|",
                "2|padded|  quoted pad  |8.0|last",
                "3|multi\nline|x|9.25|z",
                "4|short||NaN|");
    }

    @Test
    @DisplayName("A semicolon-delimited file is read with its own delimiter")
    void readsTheDetectedDelimiter(@TempDir Path dir) throws IOException {
        Path file = dir.resolve("data.csv");
        Files.writeString(file, "a;b\n1;\"x;y\"\n2;z\n", StandardCharsets.UTF_8);

        CSVDataset dataset = new CSVDataset(file.toString(), 100, 1L);

        assertThat(Arrays.stream(dataset.schema.columns).map(c -> c.name)).containsExactly("a", "b");
        assertThat(rows(dataset)).containsExactly("1|x;y", "2|z");
    }

    @Test
    @DisplayName("CRLF line ends, a whitespace-only line and a quote left open at the end read as before")
    void readsLineEndsBlankLinesAndAnOpenQuoteAsBefore(@TempDir Path dir) throws IOException {
        Path file = dir.resolve("data.csv");
        Files.writeString(file, "a,b\r\n1,x\r\n   \r\n2, \"q\" \r\n3,\"open\r\n", StandardCharsets.UTF_8);

        CSVDataset dataset = new CSVDataset(file.toString(), 100, 1L);

        // A whitespace-only line is a record with one empty cell, not a skipped line.
        assertThat(rows(dataset)).containsExactly("1|x", "0|", "2|q", "3|open\r\n");
    }

    @Test
    @DisplayName("Text after a closing quote fails the read instead of being dropped")
    void textAfterAClosingQuoteFails(@TempDir Path dir) throws IOException {
        Path file = dir.resolve("data.csv");
        Files.writeString(file, "a,b\n1,\"q\" r\n", StandardCharsets.UTF_8);

        assertThatThrownBy(() -> new CSVDataset(file.toString(), 100, 1L))
                .isInstanceOf(UncheckedIOException.class)
                .hasMessageContaining("Invalid character between encapsulated token and delimiter");
    }

    @Test
    @DisplayName("Any Unicode whitespace at a cell's edges is trimmed, and a final tab without a newline")
    void trimsEveryWhitespaceCharacterAtTheEdges(@TempDir Path dir) throws IOException {
        Path file = dir.resolve("data.csv");
        // javacsv trimmed only spaces and tabs, and kept a tab ending a file with no final newline:
        // it read "x\f", "\u2003em" and "y\t".
        Files.writeString(file, "a,b\n1,x\f\n2,\u2003em\n3,y\t", StandardCharsets.UTF_8);

        CSVDataset dataset = new CSVDataset(file.toString(), 100, 1L);

        assertThat(rows(dataset)).containsExactly("1|x", "2|em", "3|y");
    }

    /** Every row as its cells joined by {@code |}, decoded from the typed column arrays. */
    private static List<String> rows(CSVDataset dataset) {
        Map<Integer, String> strings = new HashMap<>();
        for (Map.Entry<String, Integer> entry : dataset.stringMap.entrySet()) {
            strings.put(entry.getValue(), entry.getKey());
        }
        List<String> rows = new ArrayList<>();
        for (int row = 0; row < dataset.size; row++) {
            List<String> cells = new ArrayList<>();
            for (Column column : dataset.schema.columns) {
                cells.add(switch (column.type) {
                    case INTEGER -> String.valueOf(dataset.intData[column.typeID][row]);
                    case REAL -> String.valueOf(dataset.realData[column.typeID][row]);
                    case STRING -> strings.get(dataset.stringData[column.typeID][row]);
                });
            }
            rows.add(String.join("|", cells));
        }
        return rows;
    }
}
