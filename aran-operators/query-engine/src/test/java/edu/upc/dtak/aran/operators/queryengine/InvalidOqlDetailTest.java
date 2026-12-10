package edu.upc.dtak.aran.operators.queryengine;

import edu.upc.dtak.aran.core.testing.TestProjects;

import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static edu.upc.dtak.aran.operators.queryengine.QueryEngineFixtures.TENANT;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * W-B2 at the operator boundary: an {@code INVALID_OQL} failure carries its structured detail in
 * {@code data} — the invocation endpoint answers 422 with the whole {@link OperatorResult}, so this
 * map is the body's {@code data} — while {@code errorMessage} stays the exception's text verbatim.
 */
class InvalidOqlDetailTest {

    private static final String NS = "http://ex.com/";

    private final MappingCatalogOperator catalogOperator = mock(MappingCatalogOperator.class);

    private OperatorResult invoke(String operation, String oql) {
        MappingCatalog cat = new MappingCatalog(
                Map.of(NS + "Paper", new MappingCatalog.IntegratedClass(NS + "Paper", List.of(
                        new MappingCatalog.SourceView("ds1", "SELECT 1",
                                Map.of(NS + "title", "title", NS + "year", "year"))))),
                List.of(), List.of(), "v1");
        when(catalogOperator.getCatalog(any(TenantContext.class), any())).thenReturn(cat);
        QueryEngineOperator operator = QueryEngineFixtures.operator().catalogOperator(catalogOperator).build();
        return operator.execute(TestProjects.request(TENANT, null, operation, Map.of("oql", oql)));
    }

    @ParameterizedTest(name = "{0}")
    @ValueSource(strings = {"run-oql", "rewrite-oql", "materialize-oql"})
    @DisplayName("W-B2: a parse error reports its line and column in the text as sent, and keeps its message")
    void parseErrorLocatesItselfInTheTextAsSent(String operation) {
        // Two leading newlines: the parser reads the trimmed text, so its message counts from the
        // S of SELECT; the structured position counts in what the editor sent.
        String sent = "\n\nSELECT Paper.title\nFROM";

        OperatorResult result = invoke(operation, sent);

        assertThat(result.success()).isFalse();
        assertThat(result.errorCode()).isEqualTo("INVALID_OQL");
        assertThat(result.errorMessage())
                .isEqualTo("Expected a class name at position 23, got the end of the query");
        assertThat(result.data())
                .containsEntry("stage", "parse")
                .containsEntry("position", "25")
                .containsEntry("line", "4")
                .containsEntry("column", "5")
                .doesNotContainKeys("hint", "sqlMode");
    }

    @ParameterizedTest(name = "{0}")
    @ValueSource(strings = {"run-oql", "rewrite-oql", "materialize-oql", "check-oql"})
    @DisplayName("a refused SQL habit ends the message with its hint and carries it in the detail")
    void refusedHabitCarriesItsHint(String operation) {
        OperatorResult result = invoke(operation, "SELECT Paper.title FROM Paper WHERE Paper.title LIKE '%data%'");

        String hint = "OQL has no LIKE: it compares with =, <>, <, <=, > and >=. To match a pattern, use SQL mode.";
        assertThat(result.errorCode()).isEqualTo("INVALID_OQL");
        assertThat(result.errorMessage())
                .isEqualTo("Expected a comparison operator at position 48, got 'LIKE'. " + hint);
        assertThat(result.data())
                .containsEntry("stage", "parse")
                .containsEntry("hint", hint)
                .containsEntry("sqlMode", "true");
    }

    @Test
    @DisplayName("a hint that keeps to OQL says so: sqlMode is false")
    void hintWithinOql() {
        OperatorResult result = invoke("run-oql", "SELECT p.title FROM Paper p");

        assertThat(result.errorMessage()).isEqualTo("Expected the end of the query at position 26, got 'p'. "
                + "OQL has no table aliases: write the class name Paper where the query writes p.");
        assertThat(result.data()).containsEntry("sqlMode", "false");
    }

    @Test
    @DisplayName("W-B2: a planner refusal carries its token and the alternatives as a JSON array")
    void planErrorCarriesTokenAndAlternatives() throws Exception {
        OperatorResult result = invoke("run-oql", "SELECT Paper.titel");

        assertThat(result.errorMessage())
                .isEqualTo("Class 'Paper' has no property 'titel'. Available: title, year");
        assertThat(result.data())
                .containsEntry("stage", "plan")
                .containsEntry("token", "titel")
                .doesNotContainKey("position");
        assertThat(new ObjectMapper().readValue(result.data().get("alternatives"), String[].class))
                .containsExactly("title", "year");
    }

    @Test
    @DisplayName("W-B2: a refusal with nothing to point at carries only its stage")
    void refusalWithNothingToPointAt() {
        OperatorResult result = invoke("run-oql", "SELECT Paper.title FROM Paper HAVING COUNT(*) > 1");

        assertThat(result.data()).containsOnlyKeys("stage");
    }
}
