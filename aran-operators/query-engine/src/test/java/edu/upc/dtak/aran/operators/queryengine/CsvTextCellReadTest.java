package edu.upc.dtak.aran.operators.queryengine;

import edu.upc.dtak.aran.core.source.SnapshotFormats;
import edu.upc.dtak.aran.operators.queryengine.oql.OqlParser;
import edu.upc.dtak.aran.operators.queryengine.plan.OqlPlanner;
import edu.upc.dtak.aran.operators.queryengine.plan.PlanExecutor;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * What a text cell in an otherwise numeric CSV column does to a query, read through the query
 * path's own reader. The documentation states this behaviour, so it is pinned here.
 */
class CsvTextCellReadTest {

    private static final String NS = "http://www.essi.upc.edu/DTIM/NextiaDI/";
    private static final String ITEMS = NS + "integration/Items";
    private static final String CODE = NS + "integration/code";
    private static final String N = NS + "integration/n";
    private static final String XSD_STRING = "http://www.w3.org/2001/XMLSchema#string";

    /** What CSV bootstrap records: every column {@code xsd:string}. */
    private static MappingCatalog csvCatalog() {
        var items = new MappingCatalog.IntegratedClass(ITEMS, List.of(
                new MappingCatalog.SourceView("csv", "SELECT * FROM ${SNAPSHOT}",
                        Map.of(CODE, "code", N, "n"), 3L, List.of(), "",
                        Map.of(CODE, XSD_STRING, N, XSD_STRING))));
        return new MappingCatalog(Map.of(ITEMS, items), List.of(), List.of(), "v1");
    }

    private static List<List<Object>> run(Path csv, String oql) throws Exception {
        MappingCatalog catalog = csvCatalog();
        String sql = PlanExecutor.toSqlFromOptimized(PlanExecutor.optimize(
                new OqlPlanner(catalog, Map.of()).lower(OqlParser.parse(oql))));
        DuckDbExecutor.SnapshotResolver resolver =
                ds -> SnapshotFormats.readExpression("CSV", csv.toString());
        try (DuckDbExecutor exec = new DuckDbExecutor(catalog, resolver, Map.of())) {
            exec.prepare();
            return exec.run(sql).rows();
        }
    }

    @Test
    @DisplayName("a CSV column holding 'n/a' among numbers reads as text, 'n/a' included, not as NULL")
    void textCellKeepsItsText(@TempDir Path dir) throws Exception {
        Path csv = Files.writeString(dir.resolve("items.csv"), "code,n\na,1\nb,2\nc,n/a\n");

        assertThat(run(csv, "SELECT Items.n FROM Items").stream().map(r -> String.valueOf(r.get(0))))
                .containsExactlyInAnyOrder("1", "2", "n/a");
    }

    @Test
    @DisplayName("a numeric comparison on that column fails the query: the column is text")
    void numericComparisonFailsOnATextColumn(@TempDir Path dir) throws Exception {
        Path csv = Files.writeString(dir.resolve("items.csv"), "code,n\na,1\nb,2\nc,n/a\n");

        assertThatThrownBy(() -> run(csv, "SELECT Items.code FROM Items WHERE Items.n > 1"))
                .hasMessageContaining("Cannot compare values of type VARCHAR");
    }
}
