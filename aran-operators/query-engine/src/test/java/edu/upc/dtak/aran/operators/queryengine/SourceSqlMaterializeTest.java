package edu.upc.dtak.aran.operators.queryengine;

import edu.upc.dtak.aran.core.testing.TestProjects;

import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.LakeClient;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import org.apache.jena.rdf.model.ModelFactory;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static edu.upc.dtak.aran.operators.queryengine.QueryEngineFixtures.TENANT;
import static edu.upc.dtak.aran.operators.queryengine.QueryEngineFixtures.pinSnapshot;
import static edu.upc.dtak.aran.operators.queryengine.QueryEngineFixtures.stubLakeText;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * {@code materialize-source-sql}: client SQL over the sources-tier alias views, written whole to
 * a parquet file — the sources analogue of {@code materialize-product-sql}, running against the
 * same snapshot view stack as {@code run}.
 */
class SourceSqlMaterializeTest {

    private static final String SRC_CLASS = "http://ex.com/source/ds1/acm";

    private final MappingCatalogOperator catalogOperator = mock(MappingCatalogOperator.class);
    private final GraphStore graphStore = mock(GraphStore.class);
    private final LakeClient lake = mock(LakeClient.class);
    private final List<Path> cleanup = new ArrayList<>();

    private QueryEngineOperator operator() {
        return QueryEngineFixtures.operator().graphStore(graphStore).catalogOperator(catalogOperator).lake(lake)
                .build();
    }

    @AfterEach
    void cleanUp() throws Exception {
        for (Path p : cleanup) {
            Files.deleteIfExists(p);
        }
    }

    /** One class fed by dataset ds1, wrapper aliasing raw columns to source IRIs, alias {@code acm}. */
    private void wireCatalogAndSnapshot() throws Exception {
        String wrapperSql = "SELECT title AS \"" + SRC_CLASS + "/title\", year AS \""
                + SRC_CLASS + "/year\" FROM ${SNAPSHOT}";
        MappingCatalog cat = new MappingCatalog(Map.of(
                "urn:IPaper", new MappingCatalog.IntegratedClass("urn:IPaper", List.of(
                        new MappingCatalog.SourceView("ds1", wrapperSql,
                                Map.of("http://ex.com/g/title", SRC_CLASS + "/title",
                                        "http://ex.com/g/year", SRC_CLASS + "/year"),
                                0L, List.of(), SRC_CLASS)))),
                List.of(), List.of(), "v1");
        when(catalogOperator.getCatalog(any(TenantContext.class), any())).thenReturn(cat);

        when(graphStore.query(any(TenantContext.class), anyString()))
                .thenReturn(pinSnapshot(ModelFactory.createDefaultModel(), "ds1", "snap1", "json"));
        stubLakeText(lake, "snap1", "{\"title\":\"a\",\"year\":2001}\n{\"title\":\"b\",\"year\":2002}\n");
    }

    private OperatorResult execute(String sql) {
        return operator().execute(TestProjects.request(TENANT, null, "materialize-source-sql",
                Map.of("sql", sql)));
    }

    @Test
    @DisplayName("client SQL over an alias view lands whole in a parquet file")
    void sqlOverAliasMaterializes() throws Exception {
        wireCatalogAndSnapshot();

        OperatorResult result = execute("SELECT title, year FROM acm ORDER BY year");

        assertThat(result.success()).as(String.valueOf(result.errorMessage())).isTrue();
        Path parquet = Path.of(result.data().get("path"));
        cleanup.add(parquet);
        assertThat(parquet).exists();
        assertThat(result.data().get("rowCount")).isEqualTo("2");
        // Echoed byte-identical — the "no rewrite" claim, assertable.
        assertThat(result.data().get("sql")).isEqualTo("SELECT title, year FROM acm ORDER BY year");

        try (Connection conn = DriverManager.getConnection("jdbc:duckdb:");
             Statement stmt = conn.createStatement();
             ResultSet rs = stmt.executeQuery(
                     "SELECT title FROM read_parquet('" + parquet.toAbsolutePath() + "') ORDER BY year")) {
            assertThat(rs.next()).isTrue();
            assertThat(rs.getString(1)).isEqualTo("a");
        }
    }

    @Test
    @DisplayName("a statement ending in a line comment materializes: the comment cannot reach the server's COPY target")
    void trailingLineCommentMaterializes() throws Exception {
        wireCatalogAndSnapshot();

        OperatorResult result = execute("SELECT title, year FROM acm -- note");

        assertThat(result.success()).as(String.valueOf(result.errorMessage())).isTrue();
        Path parquet = Path.of(result.data().get("path"));
        cleanup.add(parquet);
        assertThat(result.data().get("rowCount")).isEqualTo("2");
    }

    @Test
    @DisplayName("a runaway statement is stopped at the export ceiling with the error an interactive timeout gets")
    void runawayStatementIsStopped() throws Exception {
        wireCatalogAndSnapshot();
        QueryEngineOperator operator = operator();
        operator.setExportTimeout(java.time.Duration.ofSeconds(1));

        long started = System.currentTimeMillis();
        OperatorResult result = operator.execute(TestProjects.request(TENANT, null,
                "materialize-source-sql", Map.of("sql", "SELECT count(*) AS n FROM generate_series(1, 2000000000) a, generate_series(1, 2000000000) b")));

        assertThat(System.currentTimeMillis() - started).isLessThan(30_000L);
        assertThat(result.success()).isFalse();
        // QUERY_ENGINE_ERROR, as for an interactive query that hits its ceiling — not INVALID_SQL,
        // which would tell the client its statement was wrong.
        assertThat(result.errorCode()).isEqualTo("QUERY_ENGINE_ERROR");
        assertThat(result.errorMessage()).contains("took longer than 1 second");
    }

    @Test
    @DisplayName("an error that spells 'interrupt' keeps its own message and code: only the ceiling makes a timeout")
    void anErrorNamingInterruptIsNotATimeout() throws Exception {
        wireCatalogAndSnapshot();

        OperatorResult missingColumn = execute("SELECT interrupt_flag FROM acm");
        OperatorResult dirtyCell = execute("SELECT CAST('interrupted' AS INTEGER) AS n FROM acm");

        for (OperatorResult result : List.of(missingColumn, dirtyCell)) {
            assertThat(result.success()).isFalse();
            assertThat(result.errorCode()).isEqualTo("INVALID_SQL");
            assertThat(result.errorMessage()).doesNotContain("took longer than");
        }
        assertThat(missingColumn.errorMessage()).contains("interrupt_flag");
        assertThat(dirtyCell.errorMessage()).contains("interrupted");
    }

    @Test
    @DisplayName("a forbidden function is rejected before anything is prepared")
    void guardShortCircuits() {
        // No catalog stubbing: reaching the catalog would NPE, so a clean INVALID_SQL proves
        // the guard ran first.
        OperatorResult result = execute("SELECT * FROM read_csv_auto('/etc/passwd')");

        assertThat(result.success()).isFalse();
        assertThat(result.errorCode()).isEqualTo("INVALID_SQL");
        assertThat(result.errorMessage()).contains("read_csv_auto");
    }

    @Test
    @DisplayName("client SQL cannot close the COPY wrap and write a file into a directory its lockdown allows")
    void cannotCloseTheCopyWrapAndChooseTheFile(@TempDir Path cacheDir) throws Exception {
        wireCatalogAndSnapshot();
        SnapshotCache snapshots = new SnapshotCache(lake, cacheDir.toString(), 100_000_000L);
        QueryEngineOperator operator = QueryEngineFixtures.operator().graphStore(graphStore)
                .catalogOperator(catalogOperator).lake(lake).snapshots(snapshots).build();
        // The tenant's snapshot cache is on the allowlist, so a file planted there would be
        // served to the tenant's later queries as a cached snapshot.
        Path planted = snapshots.tenantRoot(java.util.UUID.fromString(TENANT)).orElseThrow()
                .resolve("planted.csv");

        OperatorResult result = operator.execute(TestProjects.request(TENANT, null,
                "materialize-source-sql", Map.of("sql", "SELECT title FROM acm) TO '"
                        + planted.toAbsolutePath() + "' (FORMAT CSV) --")));

        assertThat(planted).doesNotExist();
        assertThat(result.success()).isFalse();
        assertThat(result.errorCode()).isEqualTo("INVALID_SQL");
    }

    @Test
    @DisplayName("the catalog payload carries each source's sources-tier table and column names")
    void catalogPayloadCarriesSourceNames() throws Exception {
        wireCatalogAndSnapshot();

        OperatorResult result = operator().execute(
                TestProjects.request(TENANT, null, "catalog", Map.of()));

        assertThat(result.success()).as(String.valueOf(result.errorMessage())).isTrue();
        com.fasterxml.jackson.databind.JsonNode payload =
                new ObjectMapper().readTree(result.data().get("catalog"));
        com.fasterxml.jackson.databind.JsonNode source =
                payload.get("classes").get(0).get("sources").get(0);
        // The authoring names for SQL mode: what a user actually types.
        assertThat(source.get("sourceTable").asText()).isEqualTo("acm");
        List<String> cols = new ArrayList<>();
        source.get("sourceColumns").forEach(c -> cols.add(c.asText()));
        assertThat(cols).containsExactly("title", "year");
    }

    @Test
    @DisplayName("an unknown table comes back with the source names that would have worked")
    void unknownTableListsSourceNames() throws Exception {
        wireCatalogAndSnapshot();

        OperatorResult result = execute("SELECT * FROM acm_papers");

        assertThat(result.success()).isFalse();
        assertThat(result.errorCode()).isEqualTo("INVALID_SQL");
        assertThat(result.errorMessage()).contains("acm");
    }
}
