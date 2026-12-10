package edu.upc.dtak.aran.operators.bootstrapping;

import edu.upc.dtak.aran.core.source.SnapshotFormats;
import edu.upc.dtak.aran.core.util.DuckDbSession;
import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.Resource;
import org.apache.jena.vocabulary.RDFS;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * A CSV class's columns are the ones the query path's reader produces, so every generated wrapper
 * names a column that exists when the query runs.
 */
class CsvBootstrapTest {

    private static final String DS = "ds-csv";
    private static final String NAME = "people";

    private static Model bootstrap(String csv) throws Exception {
        return new CsvBootstrap().bootstrap(DS, NAME, "snap-1", csv.getBytes(StandardCharsets.UTF_8));
    }

    /** The class's {@code sourceRef}s in the order the properties were written. */
    private static List<String> sourceRefs(Model m) {
        Resource cls = m.createResource(BootstrapEngine.sourceClassIri(DS, NAME));
        List<String> refs = new ArrayList<>();
        m.listSubjectsWithProperty(RDFS.domain, cls).forEach(p ->
                refs.add(p.getProperty(WrapperVocab.SOURCE_REF).getString()));
        return refs;
    }

    /**
     * Runs the wrapper bootstrap attached to the class over {@code csv}, with {@code ${SNAPSHOT}}
     * bound to a view over the query path's own read expression, as the query engine binds it.
     */
    static List<List<String>> runWrapper(Model m, Path file, String format) throws Exception {
        WrapperGenerator.attachPerClassWrappers(m);
        String wrapper = m.listObjectsOfProperty(WrapperVocab.WRAPPER_SQL).next().asLiteral().getString();
        List<List<String>> rows = new ArrayList<>();
        try (Connection c = DuckDbSession.open(); Statement s = c.createStatement()) {
            s.execute("CREATE VIEW src AS SELECT * FROM "
                    + SnapshotFormats.readExpression(format, file.toString()));
            try (ResultSet rs = s.executeQuery(wrapper.replace(WrapperVocab.SNAPSHOT_PLACEHOLDER, "src"))) {
                ResultSetMetaData md = rs.getMetaData();
                while (rs.next()) {
                    List<String> row = new ArrayList<>();
                    for (int i = 1; i <= md.getColumnCount(); i++) row.add(rs.getString(i));
                    rows.add(row);
                }
            }
        }
        return rows;
    }

    @Test
    @DisplayName("a comma CSV whose quoted header holds a semicolon keeps its columns and its wrapper runs")
    void semicolonInsideAQuotedHeader(@TempDir Path dir) throws Exception {
        String csv = "\"price;eur\",name\n10,ada\n20,grace\n";
        Path file = Files.writeString(dir.resolve("p.csv"), csv);

        Model m = bootstrap(csv);

        assertThat(sourceRefs(m)).containsExactlyInAnyOrder("price;eur", "name");
        assertThat(runWrapper(m, file, "CSV")).hasSize(2)
                .allSatisfy(row -> assertThat(row).hasSize(2).doesNotContainNull());
    }

    @Test
    @DisplayName("a TSV is read with the reader's own delimiter")
    void tabSeparated() throws Exception {
        assertThat(sourceRefs(bootstrap("product\tprice\nLaptop\t2499\n")))
                .containsExactlyInAnyOrder("product", "price");
    }

    @Test
    @DisplayName("a header name with spaces is recorded as the reader names it")
    void namesWithSpaces(@TempDir Path dir) throws Exception {
        String csv = "first name,last name\nAda,Lovelace\n";
        Model m = bootstrap(csv);

        assertThat(sourceRefs(m)).containsExactlyInAnyOrder("first name", "last name");
        assertThat(runWrapper(m, Files.writeString(dir.resolve("n.csv"), csv), "CSV"))
                .singleElement().satisfies(row -> assertThat(row).containsExactlyInAnyOrder("Ada", "Lovelace"));
    }

    @Test
    @DisplayName("DuckDB trims the spaces around a header name, and bootstrap records the trimmed name")
    void spacesAroundAHeaderNameAreTrimmedByTheReader(@TempDir Path dir) throws Exception {
        String csv = "id, name ,\"  padded  \"\n1,a,b\n";
        Model m = bootstrap(csv);

        assertThat(sourceRefs(m)).containsExactlyInAnyOrder("id", "name", "padded");
        assertThat(runWrapper(m, Files.writeString(dir.resolve("t.csv"), csv), "CSV"))
                .singleElement().satisfies(row -> assertThat(row).containsExactlyInAnyOrder("1", "a", "b"));
    }

    @Test
    @DisplayName("lines the reader cannot parse before the header are skipped: the header is the first line that fits")
    void leadingLinesAreSkipped() throws Exception {
        assertThat(sourceRefs(bootstrap("Report of 2024\nexported by hand\nid,name\n1,a\n")))
                .containsExactlyInAnyOrder("id", "name");
    }

    @Test
    @DisplayName("a repeated header name gets the reader's suffix, and the class keeps both columns")
    void repeatedHeaderName(@TempDir Path dir) throws Exception {
        String csv = "id,id\n1,2\n";
        Model m = bootstrap(csv);

        assertThat(sourceRefs(m)).containsExactlyInAnyOrder("id", "id_1");
        assertThat(runWrapper(m, Files.writeString(dir.resolve("d.csv"), csv), "CSV")).hasSize(1)
                .first().satisfies(row -> assertThat(row).containsExactlyInAnyOrder("1", "2"));
    }

    @Test
    @DisplayName("a header-only file still gives one property per column")
    void headerOnly() throws Exception {
        assertThat(sourceRefs(bootstrap("id,name\n"))).containsExactlyInAnyOrder("id", "name");
    }

    @Test
    @DisplayName("an empty file, or one of blank lines only, is refused instead of getting a made-up column")
    void emptyFileIsRefused() {
        for (String empty : new String[] {"", "\n\n", " \r\n"}) {
            assertThatThrownBy(() -> bootstrap(empty))
                    .isInstanceOf(java.io.IOException.class)
                    .hasMessageContaining("empty");
        }
    }

    @Test
    @DisplayName("a file the reader cannot read fails bootstrap with the reader's message")
    void unreadableFileFails() {
        byte[] notUtf8 = {(byte) 0xff, (byte) 0xfe, 'a', ',', 'b', '\n', (byte) 0xc3, 'x', '\n'};
        assertThatThrownBy(() -> new CsvBootstrap().bootstrap(DS, NAME, "snap-1", notUtf8))
                .isInstanceOf(java.io.IOException.class)
                .hasMessageContaining("not utf-8 encoded")
                // The server's temporary path and the JDBC driver's preamble are noise to the
                // user, and the path is the server's own business.
                .hasMessageNotContaining("aran-bootstrap-csv-")
                .hasMessageNotContaining(System.getProperty("java.io.tmpdir"))
                .hasMessageNotContaining("pending query result");
    }
}
