package edu.upc.dtak.aran.operators.queryengine;

import edu.upc.dtak.aran.core.testing.TestProjects;

import static edu.upc.dtak.aran.operators.queryengine.QueryEngineFixtures.TENANT;
import static edu.upc.dtak.aran.operators.queryengine.QueryEngineFixtures.pinSnapshot;
import static edu.upc.dtak.aran.operators.queryengine.QueryEngineFixtures.stubLakeParquet;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.LakeClient;
import edu.upc.dtak.aran.core.domain.ObjectStorageRepository;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.service.ProductLineageService;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.ModelFactory;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * What {@code run-oql} and {@code rewrite-oql} now say about a query beyond its rows: typed
 * {@code columns} on a run (W-B3) and the {@code scans} both report (W-B7). Offline, over two
 * parquet snapshots the mocked lake writes — the {@code ProductReadContractTest} harness, with a
 * join so there is more than one relation to read.
 */
@DisplayName("run-oql / rewrite-oql payload: typed columns and the relations read")
class RunOqlPayloadTest {

    private static final String NS = "http://www.essi.upc.edu/DTIM/NextiaDI/integration/";
    private static final String XSD = "http://www.w3.org/2001/XMLSchema#";
    private static final String PEOPLE = NS + "People";
    private static final String TEAM = NS + "Team";
    private static final UUID DS_PEOPLE = UUID.fromString("aaaaaaaa-bbbb-cccc-dddd-000000000001");
    private static final UUID DS_TEAM = UUID.fromString("aaaaaaaa-bbbb-cccc-dddd-000000000002");
    private static final UUID REPO = UUID.fromString("11112222-3333-4444-5555-666677778888");

    private final MappingCatalogOperator catalogOperator = mock(MappingCatalogOperator.class);
    private final GraphStore graphStore = mock(GraphStore.class);
    private final DatasetRepository datasetRepository = mock(DatasetRepository.class);
    private final DataRepositoryRepository dataRepositoryRepository = mock(DataRepositoryRepository.class);
    private final LakeClient lake = mock(LakeClient.class);
    private final ObjectMapper mapper = new ObjectMapper();

    private QueryEngineOperator operator() throws Exception {
        MappingCatalog.SourceView people = new MappingCatalog.SourceView(
                DS_PEOPLE.toString(), "SELECT * FROM ${SNAPSHOT}",
                Map.of(NS + "id", "id", NS + "name", "name", NS + "teamId", "teamId"), 3L, List.of(), "",
                Map.of(NS + "id", XSD + "integer", NS + "teamId", XSD + "integer"));
        MappingCatalog.SourceView team = new MappingCatalog.SourceView(
                DS_TEAM.toString(), "SELECT * FROM ${SNAPSHOT}",
                Map.of(NS + "tid", "tid", NS + "tname", "tname"), 2L, List.of(), "",
                Map.of(NS + "tid", XSD + "integer"));
        Map<String, MappingCatalog.IntegratedClass> classes = new LinkedHashMap<>();
        classes.put(PEOPLE, new MappingCatalog.IntegratedClass(PEOPLE, List.of(people)));
        classes.put(TEAM, new MappingCatalog.IntegratedClass(TEAM, List.of(team)));
        when(catalogOperator.getCatalog(any(), any())).thenReturn(new MappingCatalog(classes,
                List.of(new MappingCatalog.JoinProperty(NS + "inTeam", PEOPLE, TEAM, NS + "teamId", NS + "tid")),
                List.of(), "v1"));

        Model g = ModelFactory.createDefaultModel();
        pinSnapshot(g, DS_PEOPLE.toString(), "snap-people", "PARQUET");
        pinSnapshot(g, DS_TEAM.toString(), "snap-team", "PARQUET");
        when(graphStore.query(any(), anyString())).thenReturn(g);

        when(datasetRepository.findById(any(), eq(DS_PEOPLE)))
                .thenReturn(Optional.of(new Dataset(DS_PEOPLE, REPO, "People", "", "snap-people")));
        when(datasetRepository.findById(any(), eq(DS_TEAM)))
                .thenReturn(Optional.of(new Dataset(DS_TEAM, REPO, "Team", "", "snap-team")));
        DataRepository repo = new ObjectStorageRepository(REPO, UUID.randomUUID(), UUID.randomUUID(),
                "lake", "", "MINIO", "http://127.0.0.1:1", "bucket", "AKID", "SEKRET", "us-east-1");
        when(dataRepositoryRepository.findById(any(), eq(REPO))).thenReturn(Optional.of(repo));

        stubLakeParquet(lake, "snap-people",
                "SELECT * FROM (VALUES (1, 'ada', 10), (2, 'bea', 20), (3, 'cy', 10)) AS t(id, name, teamId)");
        stubLakeParquet(lake, "snap-team", "SELECT * FROM (VALUES (10, 'red'), (20, 'blue')) AS t(tid, tname)");

        return QueryEngineFixtures.operator().graphStore(graphStore).catalogOperator(catalogOperator).lake(lake)
                .mapper(mapper).datasets(datasetRepository).repositories(dataRepositoryRepository).build();
    }

    private static final String QUERY = "SELECT People.name, People.id, Team.tname FROM People -[inTeam]-> Team";

    @Test
    @DisplayName("W-B3: run-oql types every column, in the order of its headers")
    void runOqlTypesItsColumns() throws Exception {
        OperatorResult result = operator().execute(TestProjects.request(TENANT, null, "run-oql", Map.of("oql", QUERY)));
        assertThat(result.success()).as(String.valueOf(result.errorMessage())).isTrue();
        JsonNode payload = mapper.readTree(result.data().get("result"));

        List<String> columns = new ArrayList<>();
        for (JsonNode c : payload.get("columns")) {
            columns.add(c.get("name").asText() + ":" + c.get("typeName").asText() + ":" + c.get("jdbcType").asInt());
        }
        assertThat(columns).containsExactly(
                "name:VARCHAR:" + java.sql.Types.VARCHAR,
                "id:BIGINT:" + java.sql.Types.BIGINT,
                "tname:VARCHAR:" + java.sql.Types.VARCHAR);
        List<String> headers = new ArrayList<>();
        payload.get("headers").forEach(h -> headers.add(h.asText()));
        assertThat(headers).containsExactly("name", "id", "tname");
        assertThat(payload.get("rows")).hasSize(3);
    }

    @Test
    @DisplayName("W-B7: run-oql lists the relations it read, with class, dataset and access mode")
    void runOqlListsItsScans() throws Exception {
        OperatorResult result = operator().execute(TestProjects.request(TENANT, null, "run-oql", Map.of("oql", QUERY)));
        JsonNode scans = mapper.readTree(result.data().get("result")).get("scans");

        assertThat(scans).hasSize(2);
        List<String> described = new ArrayList<>();
        scans.forEach(s -> described.add(s.get("classIri").asText() + " " + s.get("datasetId").asText()
                + " " + s.get("access").asText() + " " + s.get("view").asText().startsWith("u_")));
        assertThat(described).containsExactlyInAnyOrder(
                PEOPLE + " " + DS_PEOPLE + " MATERIALIZED true",
                TEAM + " " + DS_TEAM + " MATERIALIZED true");
    }

    @Test
    @DisplayName("W-B7: rewrite-oql reports the same scans, as a JSON string, without executing")
    void rewriteOqlReportsScans() throws Exception {
        OperatorResult result = operator().execute(TestProjects.request(TENANT, null, "rewrite-oql", Map.of("oql", QUERY)));
        assertThat(result.success()).as(String.valueOf(result.errorMessage())).isTrue();

        JsonNode scans = mapper.readTree(result.data().get("scans"));
        assertThat(scans).hasSize(2);
        assertThat(scans.findValuesAsText("classIri")).containsExactlyInAnyOrder(PEOPLE, TEAM);
        assertThat(scans.findValuesAsText("access")).containsOnly("MATERIALIZED");
    }

    @Test
    @DisplayName("C1: rewrite-oql names the datasets the plan reads (a product page's leaves, J6-F2)")
    void rewriteOqlNamesItsLeafDatasets() throws Exception {
        OperatorResult result = operator().execute(TestProjects.request(TENANT, null, "rewrite-oql", Map.of("oql", QUERY)));
        assertThat(result.success()).as(String.valueOf(result.errorMessage())).isTrue();

        assertThat(mapper.readValue(result.data().get("leafDatasets"), String[].class))
                .containsExactlyInAnyOrder(DS_PEOPLE.toString(), DS_TEAM.toString());
    }

    @Test
    @DisplayName("C1 review 3: rewrite-oql names the snapshot the ACTIVE graph pins for each leaf, not the row's copy")
    void rewriteOqlNamesTheSnapshotEachLeafIsReadFrom() throws Exception {
        QueryEngineOperator operator = operator();
        // A refresh replaced the people dataset's copy after the last promote: the row now says
        // snap-people-2, the graph still pins snap-people, and that is what every read serves.
        when(datasetRepository.findById(any(), eq(DS_PEOPLE)))
                .thenReturn(Optional.of(new Dataset(DS_PEOPLE, REPO, "People", "", "snap-people-2")));

        OperatorResult result = operator.execute(TestProjects.request(TENANT, null, "rewrite-oql",
                Map.of("oql", QUERY, ProductLineageService.WITH_LEAF_SNAPSHOTS, "true")));
        assertThat(result.success()).as(String.valueOf(result.errorMessage())).isTrue();

        JsonNode pins = mapper.readTree(result.data().get("leafSnapshots"));
        assertThat(pins.get(DS_PEOPLE.toString()).asText()).isEqualTo("snap-people");
        assertThat(pins.get(DS_TEAM.toString()).asText()).isEqualTo("snap-team");
        assertThat(pins).hasSize(2);
    }

    @Test
    @DisplayName("C1 review 3: the pins are a service's request — an Explain does not ask for them or pay for the graph read")
    void rewriteOqlNamesNoPinsUnlessAskedAndOnlyAServiceMayAsk() throws Exception {
        QueryEngineOperator operator = operator();

        OperatorResult plain = operator.execute(TestProjects.request(TENANT, null, "rewrite-oql", Map.of("oql", QUERY)));
        assertThat(plain.success()).as(String.valueOf(plain.errorMessage())).isTrue();
        assertThat(plain.data()).doesNotContainKey("leafSnapshots");

        assertThat(operator.internalParameters("rewrite-oql")).containsExactly(ProductLineageService.WITH_LEAF_SNAPSHOTS);
        assertThat(operator.internalParameters("run-oql")).isEmpty();
        assertThat(operator.manifest().operations().stream()
                .flatMap(o -> o.parameters().stream()).map(p -> p.name()))
                .as("not published: a published parameter is an invitation").doesNotContain(ProductLineageService.WITH_LEAF_SNAPSHOTS);
    }
}
