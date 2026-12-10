package edu.upc.dtak.aran.operators.queryengine;

import edu.upc.dtak.aran.core.testing.TestProjects;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import edu.upc.dtak.aran.core.util.DuckDbSession;
import edu.upc.dtak.aran.operators.queryengine.plan.PlanExecutor;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.MockedStatic;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static edu.upc.dtak.aran.operators.queryengine.QueryEngineFixtures.TENANT;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockStatic;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * UI Tier C1: {@code oql-references} — for several stored OQL texts at once (every product of a
 * tenant), the classes each reads and their datasets, from one catalog read. It backs "used by" on
 * the dataset and class pages and the promote-time check that a VIRTUAL product still resolves
 * (J6-F12); like {@code check-oql} it lowers and never optimizes or executes.
 */
class OqlReferencesTest {

    private static final String G = "http://ex.com/g/";
    private static final String PAPER = G + "Paper";
    private static final String AUTHOR = G + "Author";
    private static final ObjectMapper JSON = new ObjectMapper();

    private final MappingCatalogOperator catalogOperator = mock(MappingCatalogOperator.class);

    private static MappingCatalog catalog() {
        var paper = new MappingCatalog.IntegratedClass(PAPER, List.of(
                new MappingCatalog.SourceView("ds-acm", "SELECT 1",
                        Map.of(G + "title", "title", G + "authorId", "author_id")),
                new MappingCatalog.SourceView("ds-semantic", "SELECT 1",
                        Map.of(G + "title", "title", G + "authorId", "authors"))));
        var author = new MappingCatalog.IntegratedClass(AUTHOR, List.of(
                new MappingCatalog.SourceView("ds-researchers", "SELECT 1",
                        Map.of(G + "id", "id", G + "name", "name"))));
        Map<String, MappingCatalog.IntegratedClass> classes = new LinkedHashMap<>();
        classes.put(PAPER, paper);
        classes.put(AUTHOR, author);
        return new MappingCatalog(classes,
                List.of(new MappingCatalog.JoinProperty(G + "hasAuthor", PAPER, AUTHOR, G + "authorId", G + "id")),
                List.of(), "v7");
    }

    private QueryEngineOperator operator(MappingCatalog cat) {
        when(catalogOperator.getCatalog(any(TenantContext.class), any())).thenReturn(cat);
        return QueryEngineFixtures.operator().catalogOperator(catalogOperator).build();
    }

    private static OperatorRequest request(List<String> oqls) throws Exception {
        return TestProjects.request(TENANT, null, "oql-references", Map.of("oqls", JSON.writeValueAsString(oqls)));
    }

    @Test
    @DisplayName("C1: each text answers for itself, in order — classes and datasets, or the refusal")
    void eachTextAnswersForItself() throws Exception {
        OperatorResult result = operator(catalog()).execute(request(List.of(
                "SELECT Paper.title, Author.name FROM Paper -[hasAuthor]-> Author",
                "SELECT Gone.x FROM Gone",
                "SELECT Author.name FROM Author")));

        assertThat(result.success()).as(String.valueOf(result.errorMessage())).isTrue();
        assertThat(result.data()).containsEntry("schemaVersionId", "v7");
        JsonNode refs = JSON.readTree(result.data().get("references"));
        assertThat(refs).hasSize(3);

        assertThat(refs.get(0).get("status").asText()).isEqualTo("ok");
        assertThat(refs.get(0).get("classes").findValuesAsText("iri")).containsExactly(PAPER, AUTHOR);
        assertThat(JSON.convertValue(refs.get(0).get("datasetIds"), String[].class))
                .containsExactly("ds-acm", "ds-semantic", "ds-researchers");

        // A text that no longer resolves says so without hiding the others (a broken product).
        assertThat(refs.get(1).get("status").asText()).isEqualTo("error");
        assertThat(refs.get(1).get("errorCode").asText()).isEqualTo("INVALID_OQL");
        assertThat(refs.get(1).get("message").asText()).contains("Gone");

        assertThat(refs.get(2).get("classes").findValuesAsText("name")).containsExactly("Author");
        assertThat(JSON.convertValue(refs.get(2).get("datasetIds"), String[].class)).containsExactly("ds-researchers");
    }

    @Test
    @DisplayName("a text refused for a SQL habit carries the same message, hint included, as check-oql gives")
    void aRefusedHabitCarriesItsHint() throws Exception {
        OperatorResult result = operator(catalog()).execute(request(List.of(
                "SELECT Paper.title FROM Paper JOIN Author ON Paper.authorId = Author.id")));

        JsonNode refs = JSON.readTree(result.data().get("references"));
        assertThat(refs.get(0).get("message").asText()).isEqualTo(
                "Expected the end of the query at position 30, got 'JOIN'. OQL has no JOIN: follow a join "
                        + "property in FROM instead, as in FROM Paper -[joinProperty]-> Author.");
    }

    @Test
    @DisplayName("D8: a resolving text carries its row shape under this catalog — a star across a join class-qualified")
    void aResolvingTextCarriesItsColumns() throws Exception {
        OperatorResult result = operator(catalog()).execute(request(List.of(
                "SELECT * FROM Paper -[hasAuthor]-> Author",
                "SELECT Gone.x FROM Gone")));

        JsonNode refs = JSON.readTree(result.data().get("references"));
        assertThat(refs.get(0).get("columns").findValuesAsText("name"))
                .containsExactly("Paper_authorId", "Paper_title", "Author_id", "Author_name");
        assertThat(refs.get(0).get("columns").findValuesAsText("typeName")).containsOnly("VARCHAR");
        assertThat(refs.get(1).has("columns")).as("a refusal has no row shape").isFalse();
    }

    @Test
    @DisplayName("C1: one catalog read for every text, and never Volcano, never DuckDB (P1)")
    void oneCatalogReadAndNoPlanning() throws Exception {
        QueryEngineOperator operator = operator(catalog());
        try (MockedStatic<DuckDbSession> duckDb = mockStatic(DuckDbSession.class);
             MockedStatic<PlanExecutor> optimizer = mockStatic(PlanExecutor.class)) {
            OperatorResult result = operator.execute(request(List.of(
                    "SELECT Paper.title FROM Paper", "SELECT Author.name FROM Author", "SELECT Paper.title FROM Paper")));
            assertThat(result.success()).isTrue();
            duckDb.verifyNoInteractions();
            optimizer.verifyNoInteractions();
        }
        verify(catalogOperator, times(1)).getCatalog(any(TenantContext.class), any());
    }

    @Test
    @DisplayName("C1: with no schema promoted the whole call is refused NO_SCHEMA; a malformed list is refused")
    void noSchemaAndMalformedInput() throws Exception {
        OperatorResult noSchema = operator(new MappingCatalog(Map.of(), List.of(), List.of(), null))
                .execute(request(List.of("SELECT Paper.title FROM Paper")));
        assertThat(noSchema.errorCode()).isEqualTo("NO_SCHEMA");

        OperatorResult malformed = operator(catalog())
                .execute(TestProjects.request(TENANT, null, "oql-references", Map.of("oqls", "not json")));
        assertThat(malformed.errorCode()).isEqualTo("INVALID_PARAMETER");

        OperatorResult empty = operator(catalog()).execute(request(List.of()));
        assertThat(JSON.readTree(empty.data().get("references"))).isEmpty();
    }
}
