package edu.upc.dtak.aran.operators.queryengine;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.NxVocab;
import edu.upc.dtak.aran.core.domain.SchemaGraphs;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import edu.upc.dtak.aran.core.testing.TestProjects;
import org.apache.jena.query.Dataset;
import org.apache.jena.query.DatasetFactory;
import org.apache.jena.query.QueryExecutionFactory;
import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.ModelFactory;
import org.apache.jena.rdf.model.Resource;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static edu.upc.dtak.aran.operators.queryengine.QueryEngineFixtures.TENANT;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * {@code dataset-reach}: which datasets the project's ACTIVE graph and one DRAFT graph hold, the
 * copy each pins, and the integrated classes each feeds in the ACTIVE one. The graph store here
 * runs the operation's own SPARQL over an in-memory dataset, so a query that names the wrong graph
 * or predicate fails this test rather than only against Fuseki.
 */
class DatasetReachTest {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String G = "http://ex.com/g/";
    private static final String S = "http://ex.com/s/";
    private static final UUID PROJECT = TestProjects.DEFAULT;

    private final Dataset store = DatasetFactory.createTxnMem();
    private final GraphStore graphStore = mock(GraphStore.class);
    private final MappingCatalogOperator catalogOperator = mock(MappingCatalogOperator.class);

    DatasetReachTest() {
        when(graphStore.query(any(TenantContext.class), anyString())).thenAnswer(inv -> {
            try (var exec = QueryExecutionFactory.create(inv.<String>getArgument(1), store)) {
                return exec.execConstruct();
            }
        });
    }

    private static Model sourceClasses(Map<String, String> pinByDataset, String... liveDatasets) {
        Model m = ModelFactory.createDefaultModel();
        pinByDataset.forEach((ds, pin) -> {
            Resource c = m.createResource(S + ds + "/Row");
            c.addProperty(m.createProperty(NxVocab.DATASET_ID), ds);
            c.addProperty(m.createProperty(NxVocab.NS + "snapshotId"), pin);
            c.addProperty(m.createProperty(NxVocab.NS + "format"), "CSV");
        });
        for (String ds : liveDatasets) {
            // A dataset read live from its source: on the graph with no copy pinned.
            m.createResource(S + ds + "/Table").addProperty(m.createProperty(NxVocab.DATASET_ID), ds);
        }
        return m;
    }

    private QueryEngineOperator operator(MappingCatalog catalog, GraphVersion active) {
        when(catalogOperator.getCatalog(any(TenantContext.class), any())).thenReturn(catalog);
        when(graphStore.currentVersion(any(TenantContext.class), any())).thenReturn(active);
        return QueryEngineFixtures.operator().graphStore(graphStore).catalogOperator(catalogOperator).build();
    }

    private static GraphVersion version(int number, String status) {
        return new GraphVersion(UUID.randomUUID(), UUID.fromString(TENANT), PROJECT, number, status,
                Instant.now(), null, null, null);
    }

    private static MappingCatalog catalog(Map<String, List<String>> datasetsByClass) {
        Map<String, MappingCatalog.IntegratedClass> classes = new LinkedHashMap<>();
        datasetsByClass.forEach((cls, datasets) -> classes.put(G + cls, new MappingCatalog.IntegratedClass(G + cls,
                datasets.stream().map(ds -> new MappingCatalog.SourceView(ds, "SELECT 1", Map.of(G + "id", "id")))
                        .toList())));
        return new MappingCatalog(classes, List.of(), List.of(), "v3");
    }

    private static OperatorRequest request(UUID draftVersionId) {
        Map<String, String> params = new HashMap<>();
        if (draftVersionId != null) {
            params.put("draftVersionId", draftVersionId.toString());
        }
        return TestProjects.request(TENANT, null, "dataset-reach", params);
    }

    @Test
    @DisplayName("the ACTIVE graph's datasets with the copy each pins and the classes each feeds; a live one pins none")
    void activeDatasetsPinsAndClasses() throws Exception {
        store.addNamedModel(SchemaGraphs.active(PROJECT),
                sourceClasses(Map.of("ds-a", "snap-a1", "ds-b", "snap-b1"), "ds-live"));
        GraphVersion active = version(4, "ACTIVE");

        OperatorResult result = operator(catalog(Map.of("Paper", List.of("ds-a", "ds-live"),
                "Author", List.of("ds-a"))), active).execute(request(null));

        assertThat(result.success()).as(String.valueOf(result.errorMessage())).isTrue();
        JsonNode reach = JSON.readTree(result.data().get("reach"));
        assertThat(reach.get("activeVersionId").asText()).isEqualTo(active.id().toString());
        assertThat(reach.get("activeVersionNumber").asInt()).isEqualTo(4);
        JsonNode a = reach.get("active");
        assertThat(a.get("ds-a").get("pinnedSnapshotId").asText()).isEqualTo("snap-a1");
        assertThat(JSON.convertValue(a.get("ds-a").get("classes"), String[].class))
                .containsExactlyInAnyOrder("Paper", "Author");
        // In the graph but under no class (no accepted alignment): still read, with no class to name.
        assertThat(a.get("ds-b").get("pinnedSnapshotId").asText()).isEqualTo("snap-b1");
        assertThat(a.get("ds-b").get("classes")).isEmpty();
        assertThat(a.get("ds-live").get("pinnedSnapshotId").isNull()).isTrue();
        assertThat(JSON.convertValue(a.get("ds-live").get("classes"), String[].class)).containsExactly("Paper");
        assertThat(reach.get("draft").isNull()).as("no draft asked for").isTrue();
    }

    @Test
    @DisplayName("a draft's datasets and pins come from that version's own graph, not the ACTIVE one")
    void draftDatasetsComeFromTheVersionGraph() throws Exception {
        UUID draftId = UUID.randomUUID();
        store.addNamedModel(SchemaGraphs.active(PROJECT), sourceClasses(Map.of("ds-a", "snap-a1")));
        store.addNamedModel(SchemaGraphs.version(draftId),
                sourceClasses(Map.of("ds-a", "snap-a2", "ds-new", "snap-n1")));

        OperatorResult result = operator(catalog(Map.of("Paper", List.of("ds-a"))), version(2, "ACTIVE"))
                .execute(request(draftId));

        assertThat(result.success()).as(String.valueOf(result.errorMessage())).isTrue();
        JsonNode reach = JSON.readTree(result.data().get("reach"));
        assertThat(reach.get("active").get("ds-a").get("pinnedSnapshotId").asText()).isEqualTo("snap-a1");
        assertThat(reach.get("active").has("ds-new")).isFalse();
        JsonNode draft = reach.get("draft");
        assertThat(draft.get("ds-a").get("pinnedSnapshotId").asText()).isEqualTo("snap-a2");
        assertThat(draft.get("ds-new").get("pinnedSnapshotId").asText()).isEqualTo("snap-n1");
    }

    @Test
    @DisplayName("with no ACTIVE version the project's graph serves nothing, and the catalog is not read")
    void noActiveVersion() throws Exception {
        OperatorResult result = operator(catalog(Map.of()), null).execute(request(null));

        assertThat(result.success()).isTrue();
        JsonNode reach = JSON.readTree(result.data().get("reach"));
        assertThat(reach.get("activeVersionId").isNull()).isTrue();
        assertThat(reach.get("active")).isEmpty();
        org.mockito.Mockito.verifyNoInteractions(catalogOperator);
    }
}
