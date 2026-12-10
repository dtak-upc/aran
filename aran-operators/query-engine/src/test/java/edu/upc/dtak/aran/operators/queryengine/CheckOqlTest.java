package edu.upc.dtak.aran.operators.queryengine;

import edu.upc.dtak.aran.core.testing.TestProjects;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.domain.DataProductRepository;
import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.IntegrationModelRepository;
import edu.upc.dtak.aran.core.domain.LakeClient;
import edu.upc.dtak.aran.core.operator.OperationSpec;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.operator.ParameterSpec;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import edu.upc.dtak.aran.core.util.DuckDbSession;
import edu.upc.dtak.aran.operators.queryengine.plan.PlanExecutor;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.MockedStatic;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static edu.upc.dtak.aran.operators.queryengine.QueryEngineFixtures.TENANT;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockStatic;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * W-B1: {@code check-oql} — what an editor asks on every pause in typing. Parse and lower, never
 * optimize and never execute: the answer is the query's typed output columns, the classes it reads
 * and the datasets behind them, or the same {@code INVALID_OQL}/{@code NO_SCHEMA} refusal
 * {@code run-oql} would give, with W-B2's detail.
 */
class CheckOqlTest {

    private static final String G = "http://ex.com/g/";
    private static final String XSD = "http://www.w3.org/2001/XMLSchema#";
    private static final String PAPER = G + "Paper";
    private static final String AUTHOR = G + "Author";

    private final MappingCatalogOperator catalogOperator = mock(MappingCatalogOperator.class);
    private final LakeClient lake = mock(LakeClient.class);
    private final SnapshotCache snapshotCache = mock(SnapshotCache.class);
    private final DatasetRepository datasets = mock(DatasetRepository.class);
    private final DataRepositoryRepository repositories = mock(DataRepositoryRepository.class);
    private final DataProductRepository products = mock(DataProductRepository.class);
    private final IntegrationModelRepository models = mock(IntegrationModelRepository.class);
    private final GraphStore graphStore = mock(GraphStore.class);

    private static MappingCatalog catalog() {
        // Paper is a two-source union; Author one source. year is typed on both Paper sources.
        var paper = new MappingCatalog.IntegratedClass(PAPER, List.of(
                new MappingCatalog.SourceView("ds-acm", "SELECT 1",
                        Map.of(G + "title", "title", G + "year", "year", G + "authorId", "author_id"),
                        0L, List.of(), "", Map.of(G + "year", XSD + "integer")),
                new MappingCatalog.SourceView("ds-semantic", "SELECT 1",
                        Map.of(G + "title", "title", G + "year", "year", G + "authorId", "authors"),
                        0L, List.of(), "", Map.of(G + "year", XSD + "integer"))));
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
        return QueryEngineFixtures.operator().graphStore(graphStore).catalogOperator(catalogOperator).lake(lake)
                .models(models).datasets(datasets).repositories(repositories).snapshots(snapshotCache)
                .products(products).build();
    }

    private OperatorResult check(MappingCatalog cat, String oql) {
        return operator(cat).execute(TestProjects.request(TENANT, null, "check-oql", Map.of("oql", oql)));
    }

    private static List<String> columns(OperatorResult result) throws Exception {
        List<String> out = new ArrayList<>();
        for (JsonNode c : new ObjectMapper().readTree(result.data().get("columns"))) {
            out.add(c.get("name").asText() + ":" + c.get("typeName").asText());
        }
        return out;
    }

    @Test
    @DisplayName("W-B1: check-oql answers the typed output columns, the classes read and their datasets")
    void answersColumnsClassesAndDatasets() throws Exception {
        OperatorResult result = check(catalog(),
                "SELECT Paper.title, Paper.year AS y, Author.name FROM Paper -[hasAuthor]-> Author");

        assertThat(result.success()).as(String.valueOf(result.errorMessage())).isTrue();
        assertThat(result.data()).containsEntry("status", "ok");
        assertThat(columns(result)).containsExactly("title:VARCHAR", "y:BIGINT", "name:VARCHAR");

        JsonNode classes = new ObjectMapper().readTree(result.data().get("classes"));
        assertThat(classes).hasSize(2);
        assertThat(classes.get(0).get("iri").asText()).isEqualTo(PAPER);
        assertThat(classes.get(0).get("name").asText()).isEqualTo("Paper");
        assertThat(classes.get(1).get("name").asText()).isEqualTo("Author");

        assertThat(new ObjectMapper().readValue(result.data().get("datasetIds"), String[].class))
                .containsExactly("ds-acm", "ds-semantic", "ds-researchers");
    }

    @Test
    @DisplayName("W-B1: an aggregate's column is typed as the planner types it")
    void aggregateColumnsAreTyped() throws Exception {
        OperatorResult result = check(catalog(),
                "SELECT Paper.title, COUNT(*) AS n FROM Paper GROUP BY Paper.title ORDER BY n DESC LIMIT 10");

        assertThat(columns(result)).last().isEqualTo("n:BIGINT");
    }

    @Test
    @DisplayName("W-B1: check-oql never optimizes, never opens DuckDB, and reads neither the lake nor any repository")
    void neverOptimizesOrTouchesDuckDb() {
        QueryEngineOperator operator = operator(catalog());
        try (MockedStatic<DuckDbSession> duckDb = mockStatic(DuckDbSession.class);
             MockedStatic<PlanExecutor> optimizer = mockStatic(PlanExecutor.class)) {

            OperatorResult ok = operator.execute(TestProjects.request(TENANT, null, "check-oql",
                    Map.of("oql", "SELECT Paper.title, Author.name FROM Paper -[hasAuthor]-> Author "
                            + "WHERE Paper.year > 2020 ORDER BY Paper.title LIMIT 5")));
            OperatorResult refused = operator.execute(TestProjects.request(TENANT, null, "check-oql",
                    Map.of("oql", "SELECT Paper.titel")));

            assertThat(ok.success()).as(String.valueOf(ok.errorMessage())).isTrue();
            assertThat(refused.errorCode()).isEqualTo("INVALID_OQL");
            // P1: planning cost explodes with join depth, so the typing path must never reach
            // Volcano — nor PlanExecutor at all. And a check is not a query: no DuckDB connection.
            duckDb.verifyNoInteractions();
            optimizer.verifyNoInteractions();
        }
        // Not the lake, not a snapshot, not a dataset or repository row, not the model's
        // constraints (the row type and the classes read do not depend on them).
        verifyNoInteractions(lake, snapshotCache, datasets, repositories, products, models);
    }

    @Test
    @DisplayName("W-B1: a query that does not plan is INVALID_OQL with W-B2's detail, as run-oql would answer")
    void invalidOqlCarriesDetail() {
        OperatorResult result = check(catalog(), "SELECT Paper.title FROM Paper -[hasAuthr]-> Author");

        assertThat(result.success()).isFalse();
        assertThat(result.errorCode()).isEqualTo("INVALID_OQL");
        assertThat(result.errorMessage()).isEqualTo("Unknown join property 'hasAuthr'. Available: hasAuthor");
        assertThat(result.data()).containsEntry("token", "hasAuthr").containsEntry("stage", "plan");
    }

    @Test
    @DisplayName("W-B1: a parse error is located in the text as sent")
    void parseErrorIsLocated() {
        OperatorResult result = check(catalog(), "SELECT Paper.title\nWHERE Paper.year = ");

        assertThat(result.errorCode()).isEqualTo("INVALID_OQL");
        assertThat(result.data()).containsEntry("stage", "parse")
                .containsEntry("line", "2").containsEntry("column", "19");
    }

    @Test
    @DisplayName("W-B1: with no schema promoted, check-oql says NO_SCHEMA like run-oql")
    void noSchema() {
        OperatorResult result = check(new MappingCatalog(Map.of(), List.of(), List.of(), null),
                "SELECT Paper.title");

        assertThat(result.errorCode()).isEqualTo("NO_SCHEMA");
    }

    @Test
    @DisplayName("W-B1: an empty query is INVALID_OQL before the catalog is read")
    void emptyQuery() {
        OperatorResult result = check(catalog(), "   ");

        assertThat(result.errorCode()).isEqualTo("INVALID_OQL");
        assertThat(result.errorMessage()).isEqualTo("OQL query is empty.");
    }

    @Test
    @DisplayName("W-B1: the manifest lists check-oql with its project and one required oql parameter")
    void manifestListsCheckOql() {
        OperationSpec spec = operator(catalog()).manifest().operations().stream()
                .filter(op -> op.name().equals("check-oql")).findFirst().orElseThrow();

        assertThat(spec.parameters()).extracting(ParameterSpec::name).containsExactly("projectId", "oql");
        assertThat(spec.parameters()).allSatisfy(p -> assertThat(p.required()).isTrue());
    }
}
