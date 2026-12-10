package edu.upc.dtak.aran.operators.queryengine;

import edu.upc.dtak.aran.core.testing.TestProjects;
import static edu.upc.dtak.aran.operators.queryengine.QueryEngineFixtures.pinSnapshot;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.domain.BuildProvenance;
import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRefresh;
import edu.upc.dtak.aran.core.domain.DatasetRefreshRepository;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.FileSystemRepository;
import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.LakeClient;
import edu.upc.dtak.aran.core.domain.RelationalDatabaseRepository;
import edu.upc.dtak.aran.core.source.RefreshPolicy;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import edu.upc.dtak.aran.operators.queryengine.oql.OqlParser;
import edu.upc.dtak.aran.operators.queryengine.plan.OqlPlanner;
import edu.upc.dtak.aran.operators.queryengine.plan.PlacementDecider;
import edu.upc.dtak.aran.operators.queryengine.plan.PlanExecutor;
import edu.upc.dtak.aran.operators.queryengine.plan.Planning;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.apache.jena.rdf.model.ModelFactory;
import org.apache.calcite.rel.RelNode;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * What a materialization records about how it was built (UI Tier D6, audit J6-F16): each dataset
 * the plan read, live or from a copy — which copy, and how old — and whether the planner's budget
 * ran out. The decisions are handed in the way {@code materialize-oql} hands them from placement, so
 * every branch is observable offline; the operator's own wiring is pinned by the dual-access test.
 */
@DisplayName("build provenance — what this build read, recorded while it is known")
class BuildProvenanceTest {

    private static final TenantContext TENANT = new TenantContext("11111111-1111-1111-1111-111111111111");
    private static final String NS = "http://www.essi.upc.edu/DTIM/NextiaDI/";
    private static final String PEOPLE = NS + "integration/People";
    private static final UUID DS = UUID.fromString("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeee07");
    private static final UUID REPO = UUID.fromString("11112222-3333-4444-5555-666677778807");
    private static final Instant ATTACHED = Instant.parse("2026-09-01T08:00:00Z");
    private static final Instant REFRESHED = Instant.parse("2026-09-30T06:30:00Z");

    private final DatasetRepository datasets = mock(DatasetRepository.class);
    private final DataRepositoryRepository repositories = mock(DataRepositoryRepository.class);
    private final DatasetRefreshRepository refreshes = mock(DatasetRefreshRepository.class);
    private final GraphStore graphStore = mock(GraphStore.class);
    private final LakeClient lake = mock(LakeClient.class);
    private final ObjectMapper json = new ObjectMapper();

    private QueryEngineOperator operator() {
        return QueryEngineFixtures.operator().graphStore(graphStore).lake(lake).mapper(json)
                .datasets(datasets).repositories(repositories).refreshes(refreshes).build();
    }

    private static MappingCatalog catalog() {
        MappingCatalog.SourceView sv = new MappingCatalog.SourceView(
                DS.toString(), "SELECT * FROM ${SNAPSHOT}", Map.of(NS + "integration/name", "name"),
                100L, List.of());
        return new MappingCatalog(
                Map.of(PEOPLE, new MappingCatalog.IntegratedClass(PEOPLE, List.of(sv))),
                List.of(), List.of(), "v1");
    }

    private static final class Plan {
        final MappingCatalog cat = catalog();
        final RelNode optimized;
        final Planning planning;

        Plan() {
            RelNode logical = new OqlPlanner(cat, Map.of()).lower(OqlParser.parse("SELECT People.name"));
            PlanExecutor.Optimized planned = PlanExecutor.optimize(logical, PlannerConfig.defaults().budget());
            optimized = planned.plan();
            planning = planned.planning();
        }
    }

    private void wireDataset(DataRepository repo, String rowSnapshot) {
        when(datasets.findById(any(), eq(DS)))
                .thenReturn(Optional.of(new Dataset(DS, REPO, "people", "", rowSnapshot, List.of())));
        when(repositories.findById(any(), eq(REPO))).thenReturn(Optional.of(repo));
        when(datasets.snapshotTimes(any(), any())).thenReturn(Map.of(DS, ATTACHED));
        Optional<DatasetRefresh> refresh = Optional.of(new DatasetRefresh(
                DS, UUID.fromString(TENANT.value()), REPO, UUID.randomUUID(), UUID.randomUUID(), "people",
                new RefreshPolicy.Every(Duration.ofHours(1)), REFRESHED, Instant.now().plus(Duration.ofDays(1)), null));
        when(refreshes.findByDataset(any(), eq(DS))).thenReturn(refresh);
    }

    private static RelationalDatabaseRepository warehouse() {
        return new RelationalDatabaseRepository(REPO, UUID.randomUUID(), UUID.randomUUID(), "warehouse", "",
                "POSTGRESQL", "127.0.0.1", 5432, "db", "user", "pw", "public", true);
    }

    private static PlacementDecider.Decision decision(String chosen, String reason) {
        return new PlacementDecider.Decision(DS.toString(), chosen, 10, 20, 5, 100, reason);
    }

    private JsonNode provenance(Plan plan, Map<String, PlacementDecider.Decision> placement,
                                Map<String, SourceResolver.Snapshot> pins) throws Exception {
        String doc = operator().datasetAccess.buildProvenance(TENANT, plan.cat, plan.optimized, plan.planning, placement, pins, Map.of());
        assertThat(doc).as("a provenance document").isNotNull();
        return json.readTree(doc);
    }

    @Test
    @DisplayName("a dataset read live says so, with placement's reason when it chose live over a copy")
    void aLiveReadSaysLive() throws Exception {
        wireDataset(warehouse(), "row-snap-2");

        JsonNode leaf = provenance(new Plan(),
                Map.of(DS.toString(), decision("FEDERATED", "live wins on cost: 10 < 20")), Map.of()).get("leaves").get(0);

        assertThat(leaf.get("datasetId").asText()).isEqualTo(DS.toString());
        assertThat(leaf.get("datasetName").asText()).isEqualTo("people");
        assertThat(leaf.get("repositoryName").asText()).isEqualTo("warehouse");
        assertThat(leaf.get("read").asText()).isEqualTo("LIVE");
        assertThat(leaf.get("snapshotId").isNull()).isTrue();
        assertThat(leaf.get("copyAt").isNull()).isTrue();
        assertThat(leaf.get("reason").asText()).contains("live wins on cost");
    }

    @Test
    @DisplayName("a copy placement chose is the dataset ROW's own, aged by its latest refresh — the one the freshness gate measured")
    void aPlacementCopyIsTheRowsCopy() throws Exception {
        wireDataset(warehouse(), "row-snap-2");
        // The graph pins a different, older snapshot; placement serves the row's.
        Map<String, SourceResolver.Snapshot> pins =
                Map.of(DS.toString(), new SourceResolver.Snapshot("pinned-snap-1", "PARQUET", "row"));

        JsonNode leaf = provenance(new Plan(),
                Map.of(DS.toString(), decision("MATERIALIZED", "snapshot wins on cost: 20 <= 10")), pins).get("leaves").get(0);

        assertThat(leaf.get("read").asText()).isEqualTo("COPY");
        assertThat(leaf.get("snapshotId").asText()).isEqualTo("row-snap-2");
        assertThat(leaf.get("copyAt").asText()).isEqualTo(REFRESHED.toString());
        assertThat(leaf.get("reason").asText()).contains("snapshot wins on cost");
    }

    @Test
    @DisplayName("an uploaded dataset reads the copy the ACTIVE graph pinned; its age is recorded only while the row still holds that copy")
    void aPinnedCopyIsAgedOnlyWhileTheRowHoldsIt() throws Exception {
        wireDataset(new FileSystemRepository(REPO, UUID.randomUUID(), UUID.randomUUID(), "uploads", ""), "snap-now");

        JsonNode same = provenance(new Plan(), Map.of(),
                Map.of(DS.toString(), new SourceResolver.Snapshot("snap-now", "CSV", "row"))).get("leaves").get(0);
        assertThat(same.get("read").asText()).isEqualTo("COPY");
        assertThat(same.get("snapshotId").asText()).isEqualTo("snap-now");
        assertThat(same.get("copyAt").asText()).isEqualTo(REFRESHED.toString());
        assertThat(same.get("reason").isNull()).isTrue();

        // The row has taken a newer copy since the last promote: the pin is what was read, and its
        // own age is stored nowhere — claiming the row's would overstate how fresh the rows are.
        JsonNode moved = provenance(new Plan(), Map.of(),
                Map.of(DS.toString(), new SourceResolver.Snapshot("snap-old", "CSV", "row"))).get("leaves").get(0);
        assertThat(moved.get("snapshotId").asText()).isEqualTo("snap-old");
        assertThat(moved.get("copyAt").isNull()).isTrue();
    }

    @Test
    @DisplayName("a dataset whose row is gone is reported unknown rather than guessed")
    void aMissingRowIsUnknown() throws Exception {
        when(datasets.findById(any(), eq(DS))).thenReturn(Optional.empty());
        when(datasets.snapshotTimes(any(), any())).thenReturn(Map.of());

        JsonNode leaf = provenance(new Plan(), Map.of(), Map.of()).get("leaves").get(0);

        assertThat(leaf.get("read").asText()).isEqualTo("UNKNOWN");
        assertThat(leaf.get("datasetName").isNull()).isTrue();
    }

    @Test
    @DisplayName("the planner's own account rides along, so a build on a cut budget says so")
    void thePlanningAccountRidesAlong() throws Exception {
        wireDataset(warehouse(), "row-snap-2");
        Plan plan = new Plan();

        JsonNode planning = provenance(plan, Map.of(), Map.of()).get("planning");

        assertThat(planning.get("degradation").asText()).isEqualTo("NONE");
        assertThat(planning.get("budget").asInt()).isEqualTo(PlannerConfig.defaults().budget().productionBudget());
        assertThat(planning.has("tripped")).isTrue();

        // A degraded one, as the budget guard reports it — through the operator's own writer.
        Planning cut = new Planning(120_000, Map.of(), 100_000, 4_200, Planning.Degradation.BEST_SO_FAR,
                Planning.Tripped.PRODUCTION_BUDGET);
        JsonNode doc = json.readTree(operator().datasetAccess.buildProvenance(
                TENANT, plan.cat, plan.optimized, cut, Map.of(), Map.of(), Map.of()));
        assertThat(doc.get("planning").get("degradation").asText()).isEqualTo("BEST_SO_FAR");
        assertThat(doc.get("planning").get("tripped").asText()).isEqualTo("PRODUCTION_BUDGET");
        assertThat(doc.get("planning").get("productions").asInt()).isEqualTo(120_000);
    }

    @Test
    @DisplayName("what the operator writes is what the products API reads: one shape, written and read back")
    void theWrittenDocumentReadsBack() {
        wireDataset(warehouse(), "row-snap-2");
        Plan plan = new Plan();
        String doc = operator().datasetAccess.buildProvenance(TENANT, plan.cat, plan.optimized, plan.planning,
                Map.of(DS.toString(), decision("MATERIALIZED", "snapshot wins on cost: 20 <= 10")), Map.of(),
                Map.of());

        BuildProvenance read = BuildProvenance.parse(doc);

        assertThat(read).as("the reader recognises the writer's document").isNotNull();
        assertThat(read.planning()).isEqualTo(BuildProvenance.Planning.of(
                "NONE", null, plan.planning.productions(), plan.planning.budget()));
        assertThat(read.leaves()).singleElement().satisfies(leaf -> {
            assertThat(leaf.datasetId()).isEqualTo(DS.toString());
            assertThat(leaf.datasetName()).isEqualTo("people");
            assertThat(leaf.repositoryName()).isEqualTo("warehouse");
            assertThat(leaf.read()).isEqualTo(BuildProvenance.COPY);
            assertThat(leaf.snapshotId()).isEqualTo("row-snap-2");
            assertThat(leaf.copyAt()).isEqualTo(REFRESHED);
            assertThat(leaf.reason()).contains("snapshot wins on cost");
        });
    }

    @Test
    @DisplayName("a lookup that fails never fails the build: it yields the unavailable marker, not an exception and not silence")
    void aFailingLookupYieldsTheUnavailableMarker() {
        when(datasets.snapshotTimes(any(), any())).thenThrow(new RuntimeException("database down"));
        Plan plan = new Plan();

        String doc = operator().datasetAccess.buildProvenance(TENANT, plan.cat, plan.optimized, plan.planning, Map.of(), Map.of(),
                Map.of());

        assertThat(BuildProvenance.isUnavailable(doc)).as(doc).isTrue();
        assertThat(BuildProvenance.parse(doc)).isNull();
        assertThat(doc).as("the failure's own text stays out of the stored record").doesNotContain("database down");
    }

    // ── what the resolver DID, not what it was told (UD2.B1) ────────────────────────────────────

    /** The graph facts the resolver reads: a real pinned snapshot, so a copy exists to fall back on or serve. */
    private void wireGraphPin(String snapshotId) {
        when(graphStore.query(any(), any()))
                .thenReturn(pinSnapshot(ModelFactory.createDefaultModel(), DS.toString(), snapshotId, "PARQUET"));
    }

    private JsonNode provenanceAfterBinding(Plan plan, Map<String, PlacementDecider.Decision> placement)
            throws Exception {
        QueryEngineOperator op = operator();
        Map<String, String> overrides = new java.util.HashMap<>();
        placement.forEach((ds, d) -> overrides.put(ds, d.chosen()));
        SourceResolver.ResolutionContext ctx = op.sourceResolver.snapshotResolver(
                TENANT, TestProjects.DEFAULT, UUID.fromString(TENANT.value()), overrides, java.nio.file.Files.createTempDirectory("prov-"));
        ctx.resolver().resolveReadExpression(DS.toString()); // what prepare() does for each leaf
        String doc = op.datasetAccess.buildProvenance(TENANT, plan.cat, plan.optimized, plan.planning, placement,
                ctx.snapshots(), ctx.reads());
        assertThat(doc).isNotNull();
        return json.readTree(doc).get("leaves").get(0);
    }

    @Test
    @DisplayName("placement forced a copy the lake could not serve: the resolver read live, and the record says LIVE with why")
    void aForcedCopyThatFailsOpenIsRecordedLive() throws Exception {
        wireDataset(warehouse(), "row-snap-2");
        wireGraphPin("snap-people-1");
        when(lake.downloadSnapshotTo(any(), any(), any(java.nio.file.Path.class)))
                .thenThrow(new RuntimeException("lake outage: connection refused (http://lake.internal:8085)"));

        JsonNode leaf = provenanceAfterBinding(new Plan(),
                Map.of(DS.toString(), decision("MATERIALIZED", "snapshot wins on cost: 20 <= 10")));

        assertThat(leaf.get("read").asText()).as("what was read, not what was chosen").isEqualTo("LIVE");
        assertThat(leaf.get("snapshotId").isNull()).isTrue();
        assertThat(leaf.get("copyAt").isNull()).isTrue();
        assertThat(leaf.get("reason").asText())
                .contains("snapshot wins on cost")
                .contains("could not be read");
        // The record is shown on a page: the failure's own text (a host, a URL) never rides along.
        assertThat(leaf.get("reason").asText()).doesNotContain("lake.internal").doesNotContain("outage");
    }

    @Test
    @DisplayName("the same decision with a lake that answers: COPY of the dataset ROW's snapshot, aged by its refresh, no deviation noted")
    void aForcedCopyThatIsServedIsRecordedAsTheCopy() throws Exception {
        wireDataset(warehouse(), "row-snap-2");
        wireGraphPin("snap-people-1");
        when(lake.downloadSnapshotTo(any(), any(), any(java.nio.file.Path.class))).thenReturn("ok");

        JsonNode leaf = provenanceAfterBinding(new Plan(),
                Map.of(DS.toString(), decision("MATERIALIZED", "snapshot wins on cost: 20 <= 10")));

        assertThat(leaf.get("read").asText()).isEqualTo("COPY");
        assertThat(leaf.get("snapshotId").asText()).isEqualTo("row-snap-2");
        assertThat(leaf.get("copyAt").asText()).isEqualTo(REFRESHED.toString());
        assertThat(leaf.get("reason").asText()).isEqualTo("snapshot wins on cost: 20 <= 10");
    }

    @Test
    @DisplayName("a live read placement chose is recorded live, and a leaf the resolver never bound falls back to what it was told")
    void aLiveDecisionStaysLiveAndAnUnboundLeafKeepsItsIntention() throws Exception {
        wireDataset(warehouse(), "row-snap-2");
        wireGraphPin("snap-people-1");

        JsonNode live = provenanceAfterBinding(new Plan(),
                Map.of(DS.toString(), decision("FEDERATED", "live wins on cost: 10 < 20")));
        assertThat(live.get("read").asText()).isEqualTo("LIVE");
        assertThat(live.get("reason").asText()).isEqualTo("live wins on cost: 10 < 20");

        // No read recorded for the leaf (the resolver was not asked): the account is the decision's.
        Plan plan = new Plan();
        String doc = operator().datasetAccess.buildProvenance(TENANT, plan.cat, plan.optimized, plan.planning,
                Map.of(DS.toString(), decision("MATERIALIZED", "snapshot wins on cost: 20 <= 10")), Map.of(), Map.of());
        assertThat(json.readTree(doc).get("leaves").get(0).get("read").asText()).isEqualTo("COPY");
    }
}
