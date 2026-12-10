package edu.upc.dtak.aran.operators.queryengine;

import edu.upc.dtak.aran.core.testing.TestProjects;

import static edu.upc.dtak.aran.operators.queryengine.QueryEngineFixtures.TENANT;
import static edu.upc.dtak.aran.operators.queryengine.QueryEngineFixtures.pinSnapshot;
import static edu.upc.dtak.aran.operators.queryengine.QueryEngineFixtures.stubLakeText;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.IntegrationModelRepository;
import edu.upc.dtak.aran.core.domain.LakeClient;
import edu.upc.dtak.aran.core.domain.ModelConstraint;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.apache.jena.rdf.model.ModelFactory;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * Audit J4-F4: an engineer enforced {@code citation_count >= 0} "to try it" and every ACM row
 * disappeared from IPaper for every user on the next query. {@code constraint-impact} answers the
 * question before the switch is flipped, over the class as it is served now: how many rows break
 * the rule (FALSE), how many it cannot decide because of a NULL (both kinds go to the quarantine
 * view), and how many stay.
 */
@DisplayName("constraint-impact — what enforcing a rule would do, counted before it is enforced (J4-F4)")
class ConstraintImpactTest {

    private static final String DATASET = "ds1";
    private static final String CLASS = "urn:IPaper";
    private static final String CITATIONS = "http://ex/citation_count";
    private static final String YEAR = "http://ex/year";
    private static final String XSD_INT = "http://www.w3.org/2001/XMLSchema#integer";

    private final MappingCatalogOperator catalogOperator = mock(MappingCatalogOperator.class);
    private final GraphStore graphStore = mock(GraphStore.class);
    private final LakeClient lake = mock(LakeClient.class);
    private final IntegrationModelRepository models = mock(IntegrationModelRepository.class);
    private final ObjectMapper mapper = new ObjectMapper();

    private QueryEngineOperator operator() {
        return QueryEngineFixtures.operator().graphStore(graphStore).catalogOperator(catalogOperator).lake(lake)
                .mapper(mapper).models(models).products(new StubProductRepository()).build();
    }

    private static MappingCatalog catalog() {
        MappingCatalog.SourceView view = new MappingCatalog.SourceView(
                DATASET, "SELECT * FROM ${SNAPSHOT}",
                Map.of(CITATIONS, "citation_count", YEAR, "year"), 0L, List.of(), "",
                Map.of(CITATIONS, XSD_INT, YEAR, XSD_INT), Map.of(), "OPAQUE");
        return new MappingCatalog(Map.of(CLASS, new MappingCatalog.IntegratedClass(CLASS, List.of(view))),
                List.of(), List.of(), "v3");
    }

    private void wireSnapshot(String json) {
        String snapshotId = "snap-" + DATASET;
        when(graphStore.query(any(), anyString()))
                .thenReturn(pinSnapshot(ModelFactory.createDefaultModel(), DATASET, snapshotId, "json"));
        stubLakeText(lake, snapshotId, json);
    }

    private OperatorResult impact(String expression) {
        return operator().execute(TestProjects.request(TENANT, null, "constraint-impact",
                Map.of("classIri", CLASS, "expression", expression)));
    }

    private static final String ROWS = "["
            + "{\"citation_count\": 12, \"year\": 2020},"
            + "{\"citation_count\": -1, \"year\": 2021},"
            + "{\"citation_count\": null, \"year\": 2022},"
            + "{\"citation_count\": 3, \"year\": 1999}]";

    @Test
    @DisplayName("counts the rows that break the rule, the rows a NULL leaves undecided, and the rows that stay")
    void countsFailingAndUndecidedRows() {
        when(catalogOperator.getCatalog(any(), any())).thenReturn(catalog());
        wireSnapshot(ROWS);

        OperatorResult r = impact("citation_count >= 0");

        assertThat(r.success()).as(String.valueOf(r.errorMessage())).isTrue();
        assertThat(r.data()).containsEntry("status", "ok")
                .containsEntry("total", "4")
                .containsEntry("failing", "1")
                .containsEntry("undecided", "1")
                .containsEntry("kept", "2")
                .containsEntry("schemaVersionId", "v3")
                .doesNotContainKey("nullDropped");
    }

    @Test
    @DisplayName("the counts are what enforcing does: kept rows are int_, rows that break the rule or are undecided are q_")
    void countsMatchTheViewsOnceEnforced() throws Exception {
        String json = "["
                + "{\"citation_count\": 12, \"year\": 2020},"     // TRUE
                + "{\"citation_count\": -1, \"year\": 2021},"     // FALSE
                + "{\"citation_count\": null, \"year\": 2022}]";  // NULL
        when(catalogOperator.getCatalog(any(), any())).thenReturn(catalog());
        wireSnapshot(json);

        OperatorResult r = impact("citation_count >= 0");

        assertThat(r.data()).containsEntry("total", "3").containsEntry("failing", "1")
                .containsEntry("undecided", "1").containsEntry("kept", "1");

        java.nio.file.Path file = java.nio.file.Files.createTempFile("aran-impact", ".json");
        java.nio.file.Files.writeString(file, json);
        try (DuckDbExecutor exec = new DuckDbExecutor(catalog(), ds -> "read_json_auto('" + file + "')",
                Map.of(CLASS, List.of("citation_count >= 0")))) {
            exec.prepare();
            assertThat(viewCount(exec, ViewNames.intView(CLASS))).isEqualTo(1);
            assertThat(viewCount(exec, ViewNames.quarantineView(CLASS))).isEqualTo(1 + 1);
        } finally {
            java.nio.file.Files.deleteIfExists(file);
        }
    }

    private static long viewCount(DuckDbExecutor exec, String view) {
        return ((Number) exec.run("SELECT count(*) FROM " + view).rows().get(0).get(0)).longValue();
    }

    @Test
    @DisplayName("counts against the class as served now: rows another enforced rule already filters are not counted again")
    void countsAgainstTheServedClass() {
        when(catalogOperator.getCatalog(any(), any())).thenReturn(catalog());
        when(models.findEnforcedConstraints(any(), any())).thenReturn(List.of(new ModelConstraint(
                UUID.randomUUID(), UUID.fromString(TENANT), UUID.randomUUID(), CLASS, "year >= 2000", true,
                Instant.now(), "MANUAL")));
        wireSnapshot(ROWS);

        OperatorResult r = impact("citation_count >= 0");

        assertThat(r.data()).containsEntry("total", "3").containsEntry("failing", "1").containsEntry("undecided", "1");
    }

    private static ModelConstraint enforced(UUID id, String expression) {
        return new ModelConstraint(id, UUID.fromString(TENANT), UUID.randomUUID(), CLASS, expression, true,
                Instant.now(), "MANUAL");
    }

    @Test
    @DisplayName("an enforced copy of the asked rule, spelled with other spacing or keyword case, is left out (C2 review)")
    void theRulesOwnCopyIsLeftOutWhateverItsSpacing() {
        when(catalogOperator.getCatalog(any(), any())).thenReturn(catalog());
        when(models.findEnforcedConstraints(any(), any())).thenReturn(List.of(
                enforced(UUID.randomUUID(), "citation_count>=0 AND year>0")));
        wireSnapshot(ROWS);

        OperatorResult r = impact("citation_count >= 0  and  year > 0");

        assertThat(r.success()).as(String.valueOf(r.errorMessage())).isTrue();
        assertThat(r.data()).containsEntry("total", "4").containsEntry("failing", "1").containsEntry("undecided", "1");
    }

    @Test
    @DisplayName("with constraintId, exactly that stored rule is left out, and every other enforced rule still applies")
    void constraintIdNamesTheRule() {
        UUID own = UUID.randomUUID();
        when(catalogOperator.getCatalog(any(), any())).thenReturn(catalog());
        when(models.findEnforcedConstraints(any(), any())).thenReturn(List.of(
                enforced(own, "citation_count   >=   0"),
                enforced(UUID.randomUUID(), "year >= 2000")));
        wireSnapshot(ROWS);

        OperatorResult r = operator().execute(TestProjects.request(TENANT, null, "constraint-impact",
                Map.of("classIri", CLASS, "expression", "citation_count >= 0", "constraintId", own.toString())));

        assertThat(r.data()).containsEntry("total", "3").containsEntry("failing", "1").containsEntry("undecided", "1");
    }

    @Test
    @DisplayName("rule texts compare equal up to spacing and keyword case, never across a different literal")
    void sameRuleText() {
        assertThat(QueryEngineOperator.sameRuleText("year<=2026", " year <= 2026 ")).isTrue();
        assertThat(QueryEngineOperator.sameRuleText("a IS NOT NULL", "a is  not null")).isTrue();
        assertThat(QueryEngineOperator.sameRuleText("title <> 'Ann'", "title <> 'ann'")).isFalse();
        assertThat(QueryEngineOperator.sameRuleText("title <> 'A  B'", "title <> 'A B'")).isFalse();
        assertThat(QueryEngineOperator.sameRuleText("a or b", "aor b")).isFalse();
    }

    @Test
    @DisplayName("a class not in the active schema answers that, without reading anything")
    void aClassNotInTheActiveSchema() {
        when(catalogOperator.getCatalog(any(), any())).thenReturn(catalog());

        OperatorResult r = operator().execute(TestProjects.request(TENANT, null, "constraint-impact",
                Map.of("classIri", "urn:Elsewhere", "expression", "x > 0")));

        assertThat(r.success()).isTrue();
        assertThat(r.data()).containsEntry("status", "not-active");
        verifyNoInteractions(lake);
    }

    @Test
    @DisplayName("an expression the constraint guard refuses is refused here too, before the catalog is read")
    void theGuardRunsFirst() {
        OperatorResult r = impact("1=1; DROP TABLE x");

        assertThat(r.success()).isFalse();
        assertThat(r.errorCode()).isEqualTo("INVALID_CONSTRAINT");
        verifyNoInteractions(catalogOperator);
    }
}
