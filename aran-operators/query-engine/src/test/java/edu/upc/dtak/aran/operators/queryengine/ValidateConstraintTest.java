package edu.upc.dtak.aran.operators.queryengine;

import edu.upc.dtak.aran.core.testing.TestProjects;

import static edu.upc.dtak.aran.operators.queryengine.QueryEngineFixtures.TENANT;
import static edu.upc.dtak.aran.operators.queryengine.QueryEngineFixtures.pinSnapshot;
import static edu.upc.dtak.aran.operators.queryengine.QueryEngineFixtures.stubLakeText;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.IntegrationModelRepository;
import edu.upc.dtak.aran.core.domain.LakeClient;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.domain.ModelConstraint;
import java.sql.SQLException;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.apache.jena.rdf.model.ModelFactory;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * {@code validate-constraint} checks a rule in the form enforcement splices it: in brackets, over
 * the {@code int_} view's IRI-named columns. It used to explain the bare text, so a rule valid bare
 * and invalid in brackets was accepted and then broke every query on its class once enforced.
 */
@DisplayName("validate-constraint — a rule is checked in the form it is enforced in")
class ValidateConstraintTest {

    private static final String DATASET = "ds1";
    private static final String CLASS = "urn:IPaper";
    private static final String TITLE = "http://ex/title";
    private static final String YEAR = "http://ex/year";
    private static final String XSD_INT = "http://www.w3.org/2001/XMLSchema#integer";
    private static final String XSD_STRING = "http://www.w3.org/2001/XMLSchema#string";

    private final MappingCatalogOperator catalogOperator = mock(MappingCatalogOperator.class);
    private final GraphStore graphStore = mock(GraphStore.class);
    private final LakeClient lake = mock(LakeClient.class);
    private final IntegrationModelRepository models = mock(IntegrationModelRepository.class);

    private QueryEngineOperator operator() {
        return QueryEngineFixtures.operator().graphStore(graphStore).catalogOperator(catalogOperator).lake(lake)
                .mapper(new ObjectMapper()).models(models).products(new StubProductRepository()).build();
    }

    private static MappingCatalog catalog() {
        MappingCatalog.SourceView view = new MappingCatalog.SourceView(
                DATASET, "SELECT * FROM ${SNAPSHOT}",
                Map.of(TITLE, "title", YEAR, "year"), 0L, List.of(), "",
                Map.of(TITLE, XSD_STRING, YEAR, XSD_INT), Map.of(), "OPAQUE");
        return new MappingCatalog(Map.of(CLASS, new MappingCatalog.IntegratedClass(CLASS, List.of(view))),
                List.of(), List.of(), "v3");
    }

    private OperatorResult run(String operation, String classIri, String expression) {
        return operator().execute(TestProjects.request(TENANT, null, operation,
                Map.of("classIri", classIri, "expression", expression)));
    }

    @ParameterizedTest
    @DisplayName("an expression valid bare and invalid in brackets is refused")
    @ValueSource(strings = {"year > 0 ORDER BY year", "year > 0 LIMIT 1", "year > 0 OFFSET 1"})
    void bracketInvalidIsRefused(String expression) {
        when(catalogOperator.getCatalog(any(), any())).thenReturn(catalog());

        OperatorResult r = run("validate-constraint", CLASS, expression);

        assertThat(r.success()).as("accepted: " + r.data()).isFalse();
        assertThat(r.errorCode()).isEqualTo("INVALID_CONSTRAINT");
    }

    @Test
    @DisplayName("a UNION ALL SELECT tail is refused as a subquery, before the catalog is read")
    void unionTailIsRefused() {
        OperatorResult r = run("validate-constraint", CLASS, "year > 0 UNION ALL SELECT 1");

        assertThat(r.success()).isFalse();
        assertThat(r.errorMessage()).contains("a subquery");
    }

    @Test
    @DisplayName("a good rule over the class's own columns, by local name, still validates")
    void goodRuleValidates() {
        when(catalogOperator.getCatalog(any(), any())).thenReturn(catalog());

        OperatorResult r = run("validate-constraint", CLASS, "year >= 2000 AND title IS NOT NULL");

        assertThat(r.success()).as(String.valueOf(r.errorMessage())).isTrue();
        assertThat(r.data()).containsEntry("validated", "true");
    }

    @Test
    @DisplayName("an unknown column is refused with the engine's sentence")
    void unknownColumnIsRefused() {
        when(catalogOperator.getCatalog(any(), any())).thenReturn(catalog());

        OperatorResult r = run("validate-constraint", CLASS, "yeer > 0");

        assertThat(r.success()).isFalse();
        assertThat(r.errorMessage()).contains("yeer");
    }

    @Test
    @DisplayName("a class not in the active schema is accepted unchecked, and says so")
    void inactiveClassIsUnchecked() {
        when(catalogOperator.getCatalog(any(), any())).thenReturn(catalog());

        OperatorResult r = run("validate-constraint", "urn:Elsewhere", "yeer > 0");

        assertThat(r.success()).isTrue();
        assertThat(r.data()).containsEntry("validated", "false");
    }

    @Test
    @DisplayName("a rule that raises on one real row makes the impact probe fail with the engine's sentence,"
            + " which is what the enforce re-check reads")
    void impactProbeRaisesOnARowTheRuleCannotRead() {
        when(catalogOperator.getCatalog(any(), any())).thenReturn(catalog());
        String snapshotId = "snap-" + DATASET;
        when(graphStore.query(any(), anyString()))
                .thenReturn(pinSnapshot(ModelFactory.createDefaultModel(), DATASET, snapshotId, "json"));
        stubLakeText(lake, snapshotId, "[{\"title\": \"12\", \"year\": 2020},"
                + " {\"title\": \"twelve\", \"year\": 2021}]");

        assertThat(run("validate-constraint", CLASS, "CAST(title AS INTEGER) > 0").success())
                .as("the empty probe cannot see it").isTrue();
        OperatorResult r = run("constraint-impact", CLASS, "CAST(title AS INTEGER) > 0");

        assertThat(r.success()).isFalse();
        assertThat(r.errorMessage()).contains("twelve");
    }

    @Test
    @DisplayName("a pivot subquery is refused at save; a predicate a view cannot hold fails the check's own plan")
    void pivotSubqueryIsRefused() throws SQLException {
        String pivot = "EXISTS (PIVOT_WIDER range(3) ON range USING count(*))";

        OperatorResult r = run("validate-constraint", CLASS, pivot);

        assertThat(r.success()).isFalse();
        assertThat(r.errorMessage()).contains("a subquery");
        // Behind the screen, the check plans the rule inside a view, where enforcement puts it:
        // this one plans in a bare query and not in a view, so a bare check would pass it.
        MappingCatalog.IntegratedClass ic = catalog().classes().get(CLASS);
        assertThatThrownBy(() -> QueryEngineOperator.planEnforcedForm(ic, pivot))
                .isInstanceOf(SQLException.class)
                .hasMessageContaining("cannot be used in views");
        QueryEngineOperator.planEnforcedForm(ic, "year >= 2000");
    }

    @Test
    @DisplayName("with allRows, the impact probe runs the rule over rows another enforced rule sets aside,"
            + " which the quarantine view reads")
    void allRowsProbeReadsRowsAnotherRuleSetsAside() {
        when(catalogOperator.getCatalog(any(), any())).thenReturn(catalog());
        String snapshotId = "snap-" + DATASET;
        when(graphStore.query(any(), anyString()))
                .thenReturn(pinSnapshot(ModelFactory.createDefaultModel(), DATASET, snapshotId, "json"));
        stubLakeText(lake, snapshotId, "[{\"title\": \"12\", \"year\": 2020},"
                + " {\"title\": \"twelve\", \"year\": 2021}]");
        when(models.findEnforcedConstraints(any(), any())).thenReturn(List.of(new ModelConstraint(
                UUID.randomUUID(), UUID.fromString(TENANT), UUID.randomUUID(), CLASS, "title <> 'twelve'",
                true, Instant.now(), ModelConstraint.MANUAL)));
        String cast = "CAST(title AS INTEGER) > 0";

        assertThat(run("constraint-impact", CLASS, cast).success())
                .as("over the rows the other rule keeps, the cast never meets 'twelve'").isTrue();
        OperatorResult r = operator().execute(TestProjects.request(TENANT, null, "constraint-impact",
                Map.of("classIri", CLASS, "expression", cast, "allRows", "true")));

        assertThat(r.success()).as(String.valueOf(r.data())).isFalse();
        assertThat(r.errorMessage()).contains("twelve");
    }
}
