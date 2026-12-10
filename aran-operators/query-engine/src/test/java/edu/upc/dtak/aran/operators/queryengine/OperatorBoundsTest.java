package edu.upc.dtak.aran.operators.queryengine;

import edu.upc.dtak.aran.core.testing.TestProjects;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.LakeClient;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.service.DataProductService;
import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.ModelFactory;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static edu.upc.dtak.aran.operators.queryengine.QueryEngineFixtures.TENANT;
import static edu.upc.dtak.aran.operators.queryengine.QueryEngineFixtures.pinSnapshot;
import static edu.upc.dtak.aran.operators.queryengine.QueryEngineFixtures.stubLakeParquet;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * The bounds as the operator wires them, rather than as the executor and the caches offer them:
 * the export ceiling and the product build's exemption on {@code materialize-oql}, and the cache
 * leases a query takes through the snapshot resolver.
 */
class OperatorBoundsTest {

    private static final String PEOPLE = "http://example.com/integration/People";
    private static final String P_NAME = "http://example.com/integration/name";
    private static final String PEOPLE_ROWS =
            "SELECT * FROM (VALUES (1, 'ada'), (2, 'bea'), (3, 'cy'), (4, 'dot'), (5, 'eve')) AS t(id, name)";

    private final MappingCatalogOperator catalogOperator = mock(MappingCatalogOperator.class);
    private final GraphStore graphStore = mock(GraphStore.class);
    private final LakeClient lake = mock(LakeClient.class);

    /** One class over {@code datasets} parquet snapshots of five rows each, read by {@code wrapper}. */
    private void wire(int datasets, String wrapper) {
        List<MappingCatalog.SourceView> views = new ArrayList<>();
        Model graph = ModelFactory.createDefaultModel();
        for (int i = 1; i <= datasets; i++) {
            views.add(new MappingCatalog.SourceView("ds" + i, wrapper, Map.of(P_NAME, "name"), 5L));
            pinSnapshot(graph, "ds" + i, "snap" + i, "PARQUET");
            stubLakeParquet(lake, "snap" + i, PEOPLE_ROWS);
        }
        when(catalogOperator.getCatalog(any(), any())).thenReturn(new MappingCatalog(
                Map.of(PEOPLE, new MappingCatalog.IntegratedClass(PEOPLE, views)),
                List.of(), List.of(), "v1"));
        when(graphStore.query(any(), anyString())).thenReturn(graph);
    }

    private QueryEngineFixtures.OperatorBuilder builder() {
        return QueryEngineFixtures.operator().graphStore(graphStore).catalogOperator(catalogOperator)
                .lake(lake);
    }

    private static OperatorResult materialize(QueryEngineOperator operator, boolean build) {
        Map<String, String> params = new LinkedHashMap<>();
        params.put("oql", "SELECT People.name FROM People");
        if (build) {
            params.put(DataProductService.PRODUCT_BUILD, "true");
        }
        OperatorResult result = operator.execute(TestProjects.request(TENANT, null, "materialize-oql", params));
        if (result.success()) {
            try {
                Files.deleteIfExists(Path.of(result.data().get("path")));
            } catch (Exception ignore) {
                // a stray temporary file
            }
        }
        return result;
    }

    @Test
    @Timeout(value = 300, threadMode = Timeout.ThreadMode.SEPARATE_THREAD)
    @DisplayName("materialize-oql stops an export at the export ceiling; a product build of the same query runs past it")
    void exportIsBoundedAndTheBuildIsNot() {
        // Grown until a build takes three times the one-second ceiling, so the export half cannot
        // pass by finishing in time on a fast machine. Every build runs under that ceiling too:
        // each one that succeeds past it is the exemption working.
        long rowsPerSnapshotRow = 1L << 20;
        long buildMillis;
        while (true) {
            wire(1, "SELECT * FROM ${SNAPSHOT}, range(" + rowsPerSnapshotRow + ")");
            QueryEngineOperator operator = builder().build();
            operator.setExportTimeout(Duration.ofSeconds(1));
            long started = System.nanoTime();
            OperatorResult build = materialize(operator, true);
            buildMillis = (System.nanoTime() - started) / 1_000_000;
            assertThat(build.success()).as(String.valueOf(build.errorMessage())).isTrue();
            if (buildMillis >= 3_000) {
                break;
            }
            rowsPerSnapshotRow *= 2;
        }

        QueryEngineOperator operator = builder().build();
        operator.setExportTimeout(Duration.ofSeconds(1));
        OperatorResult export = materialize(operator, false);

        assertThat(export.success()).as("a build of the same query took " + buildMillis + " ms").isFalse();
        assertThat(export.errorCode()).isEqualTo("QUERY_ENGINE_ERROR");
        assertThat(export.errorMessage()).contains("took longer than 1 second");
    }

    @Test
    @DisplayName("a query binding more snapshots than the cache holds answers, and the cache shrinks back once it ends")
    void aQueryOverMoreSnapshotsThanTheCacheHolds(@TempDir Path dir) throws Exception {
        wire(6, "SELECT * FROM ${SNAPSHOT}");
        SnapshotCache sizer = new SnapshotCache(lake, dir.resolve("sizing").toString(), 1L << 30);
        sizer.get(UUID.fromString(TENANT), "snap1", "PARQUET");
        long entry = sizer.stats().get("bytes");
        assertThat(entry).isPositive();
        long budget = entry * 4 + entry / 2;   // room for four of the six
        SnapshotCache cache = new SnapshotCache(lake, dir.resolve("cache").toString(), budget);
        QueryEngineOperator operator = builder().snapshots(cache).build();
        ObjectMapper mapper = new ObjectMapper();

        for (int run = 0; run < 2; run++) {
            OperatorResult result = operator.execute(TestProjects.request(TENANT, null, "run-oql",
                    Map.of("oql", "SELECT People.name FROM People")));

            assertThat(result.success()).as(String.valueOf(result.errorMessage())).isTrue();
            JsonNode payload = mapper.readTree(result.data().get("result"));
            assertThat(payload.get("rows")).hasSize(30);
            Map<String, Long> stats = new HashMap<>(cache.stats());
            assertThat(stats.get("leased")).as("no lease outlives its query").isZero();
            assertThat(stats.get("bytes")).isLessThanOrEqualTo(budget);
        }
    }
}
