package edu.upc.dtak.aran.operators.queryengine;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.io.File;
import java.io.FileWriter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * M6 — enforced denial constraints filter the {@code int_} view and route the rejects into
 * the {@code q_} quarantine view. The constraint is authored against the class's global
 * property <em>local name</em> ({@code h_index}) while the {@code int_} view exposes columns
 * named by the full property IRI — so this also exercises the local-name → IRI rewrite.
 */
class ConstraintEnforcementTest {

    private static final String H_INDEX = "http://ex/prop/h_index";
    private static final String NAME = "http://ex/prop/name";

    @Test
    void enforcedConstraintFiltersIntViewAndFillsQuarantine() throws Exception {
        Path tempDir = Files.createTempDirectory("aran-m6-test");
        File researchers = tempDir.resolve("researchers.json").toFile();
        try (FileWriter fw = new FileWriter(researchers)) {
            // Ada is kept (h_index 5 ≥ 0); Neg is a reject (h_index -1 < 0).
            fw.write("[{\"name\":\"Ada\",\"h_index\":5},{\"name\":\"Neg\",\"h_index\":-1}]");
        }

        DuckDbExecutor.SnapshotResolver resolver = ds ->
                "read_json_auto('" + researchers.getAbsolutePath() + "')";

        Map<String, String> columnMap = Map.of(NAME, "name", H_INDEX, "h_index");
        MappingCatalog.SourceView src =
                new MappingCatalog.SourceView("researchers", "SELECT * FROM ${SNAPSHOT}", columnMap);
        MappingCatalog.IntegratedClass iResearcher =
                new MappingCatalog.IntegratedClass("urn:IResearcher", List.of(src));
        MappingCatalog catalog = new MappingCatalog(
                Map.of("urn:IResearcher", iResearcher), List.of(), List.of(), "v1");

        Map<String, List<String>> enforced = Map.of("urn:IResearcher", List.of("h_index >= 0"));

        // explain surface: the generated DDL must show the rewritten WHERE clause.
        List<String> ddl = DuckDbExecutor.buildDdl(catalog, resolver, enforced);
        assertThat(ddl).anySatisfy(s -> assertThat(s)
                .contains("CREATE OR REPLACE VIEW int_IResearcher")
                .contains("WHERE (\"" + H_INDEX + "\" >= 0)"));
        assertThat(ddl).anySatisfy(s -> assertThat(s)
                .contains("CREATE OR REPLACE VIEW q_IResearcher")
                .contains(") IS NOT TRUE")
                .contains("\"" + H_INDEX + "\" >= 0"));

        try (DuckDbExecutor exec = new DuckDbExecutor(catalog, resolver, enforced)) {
            exec.prepare();

            // int_ view excludes the negative row.
            DuckDbExecutor.QueryResult kept =
                    exec.run("SELECT \"" + NAME + "\" AS n FROM int_IResearcher ORDER BY n");
            assertThat(kept.rows()).hasSize(1);
            assertThat(kept.rows().get(0)).containsExactly("Ada");

            // q_ view holds exactly the rejected row.
            DuckDbExecutor.QueryResult rejected =
                    exec.run("SELECT \"" + NAME + "\" AS n, \"" + H_INDEX + "\" AS h FROM q_IResearcher");
            assertThat(rejected.rows()).hasSize(1);
            // The quarantined value stays numeric. Which integer type DuckDB's JSON inference
            // picks is not stable across engine versions — 1.3 said BIGINT, 1.5 says HUGEINT —
            // so jsonSafe normalises both to a Long; see JsonSafeTypeTest.
            assertThat(rejected.rows().get(0)).containsExactly("Neg", -1L);
        }
    }

    @Test
    void noConstraintLeavesIntViewUnfilteredAndEmitsNoQuarantine() throws Exception {
        Path tempDir = Files.createTempDirectory("aran-m6-test-none");
        File researchers = tempDir.resolve("researchers.json").toFile();
        try (FileWriter fw = new FileWriter(researchers)) {
            fw.write("[{\"name\":\"Ada\",\"h_index\":5},{\"name\":\"Neg\",\"h_index\":-1}]");
        }
        DuckDbExecutor.SnapshotResolver resolver = ds ->
                "read_json_auto('" + researchers.getAbsolutePath() + "')";
        MappingCatalog.SourceView src = new MappingCatalog.SourceView(
                "researchers", "SELECT * FROM ${SNAPSHOT}", Map.of(NAME, "name", H_INDEX, "h_index"));
        MappingCatalog catalog = new MappingCatalog(
                Map.of("urn:IResearcher", new MappingCatalog.IntegratedClass("urn:IResearcher", List.of(src))),
                List.of(), List.of(), "v1");

        List<String> ddl = DuckDbExecutor.buildDdl(catalog, resolver, Map.of());
        assertThat(ddl).noneMatch(s -> s.contains("q_IResearcher"));

        try (DuckDbExecutor exec = new DuckDbExecutor(catalog, resolver, Map.of())) {
            exec.prepare();
            assertThat(exec.run("SELECT * FROM int_IResearcher").rows()).hasSize(2);
        }
    }

    /** One class over one JSON source, with {@code enforced} on it; the executor is prepared. */
    private static DuckDbExecutor prepared(String json, List<String> enforced) throws Exception {
        Path tempDir = Files.createTempDirectory("aran-quarantine-null");
        File researchers = tempDir.resolve("researchers.json").toFile();
        try (FileWriter fw = new FileWriter(researchers)) {
            fw.write(json);
        }
        DuckDbExecutor.SnapshotResolver resolver = ds ->
                "read_json_auto('" + researchers.getAbsolutePath() + "')";
        MappingCatalog.SourceView src = new MappingCatalog.SourceView(
                "researchers", "SELECT * FROM ${SNAPSHOT}", Map.of(NAME, "name", H_INDEX, "h_index"));
        MappingCatalog catalog = new MappingCatalog(
                Map.of("urn:IResearcher", new MappingCatalog.IntegratedClass("urn:IResearcher", List.of(src))),
                List.of(), List.of(), "v1");
        DuckDbExecutor exec = new DuckDbExecutor(catalog, resolver, Map.of("urn:IResearcher", enforced));
        exec.prepare();
        return exec;
    }

    private static long count(DuckDbExecutor exec, String view) {
        return ((Number) exec.run("SELECT count(*) FROM " + view).rows().get(0).get(0)).longValue();
    }

    private static List<String> names(DuckDbExecutor exec, String view) {
        return exec.run("SELECT \"" + NAME + "\" AS n FROM " + view + " ORDER BY n NULLS LAST").rows().stream()
                .map(r -> (String) r.get(0)).toList();
    }

    /** The class's rows before any rule: its one wrapper view, which no rule filters. */
    private static final String UNION = ViewNames.wrapperView("researchers", "urn:IResearcher");

    @Test
    @DisplayName("a row the rule is NULL on goes to the quarantine view: every row is in exactly one of int_ and q_")
    void aNullVerdictIsQuarantined() throws Exception {
        String json = "[{\"name\":\"Ada\",\"h_index\":5},{\"name\":\"Neg\",\"h_index\":-1},"
                + "{\"name\":\"Nul\",\"h_index\":null}]";
        try (DuckDbExecutor exec = prepared(json, List.of("h_index >= 0"))) {
            assertThat(names(exec, "int_IResearcher")).containsExactly("Ada");
            assertThat(names(exec, "q_IResearcher")).containsExactly("Neg", "Nul");
            assertThat(count(exec, "int_IResearcher") + count(exec, "q_IResearcher"))
                    .isEqualTo(count(exec, UNION)).isEqualTo(3);
        }
    }

    @Test
    @DisplayName("a tautology on a nullable column (x = x) keeps the non-NULL rows and quarantines the NULL one")
    void aTautologyQuarantinesTheNullRow() throws Exception {
        String json = "[{\"name\":\"Ada\",\"h_index\":5},{\"name\":\"Nul\",\"h_index\":null}]";
        try (DuckDbExecutor exec = prepared(json, List.of("h_index = h_index"))) {
            assertThat(names(exec, "int_IResearcher")).containsExactly("Ada");
            assertThat(names(exec, "q_IResearcher")).containsExactly("Nul");
        }
    }

    @Test
    @DisplayName("two rules on one class are one conjunction: a row is quarantined unless the conjunction is TRUE")
    void twoRulesQuarantineEveryRowTheirConjunctionDoesNotPass() throws Exception {
        String json = "["
                + "{\"name\":\"Ada\",\"h_index\":5},"     // TRUE  AND TRUE  -> TRUE
                + "{\"name\":\"Neg\",\"h_index\":-1},"    // FALSE AND TRUE  -> FALSE
                + "{\"name\":\"Bad\",\"h_index\":3},"     // TRUE  AND FALSE -> FALSE
                + "{\"name\":\"Nul\",\"h_index\":null},"  // NULL  AND TRUE  -> NULL
                + "{\"name\":null,\"h_index\":2},"        // TRUE  AND NULL  -> NULL
                + "{\"name\":null,\"h_index\":-2}]";      // FALSE AND NULL  -> FALSE
        try (DuckDbExecutor exec = prepared(json, List.of("h_index >= 0", "name <> 'Bad'"))) {
            assertThat(names(exec, "int_IResearcher")).containsExactly("Ada");
            assertThat(names(exec, "q_IResearcher")).containsExactly("Bad", "Neg", "Nul", null, null);
            assertThat(count(exec, "int_IResearcher") + count(exec, "q_IResearcher"))
                    .isEqualTo(count(exec, UNION)).isEqualTo(6);
        }
    }
}
