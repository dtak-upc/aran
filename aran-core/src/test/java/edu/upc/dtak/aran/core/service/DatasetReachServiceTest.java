package edu.upc.dtak.aran.core.service;

import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetStatus;
import edu.upc.dtak.aran.core.domain.FileSystemRepository;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.GraphVersionPort;
import edu.upc.dtak.aran.core.domain.IntegrationModel;
import edu.upc.dtak.aran.core.domain.IntegrationModelRepository;
import edu.upc.dtak.aran.core.domain.IntegrationRun;
import edu.upc.dtak.aran.core.domain.IntegrationRunMode;
import edu.upc.dtak.aran.core.domain.IntegrationRunStatus;
import edu.upc.dtak.aran.core.domain.ModelBundle;
import edu.upc.dtak.aran.core.domain.ModelSource;
import edu.upc.dtak.aran.core.operator.OperatorOrchestrator;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.service.DatasetReachService.ActiveEntry;
import edu.upc.dtak.aran.core.service.DatasetReachService.DatasetReach;
import edu.upc.dtak.aran.core.service.DatasetReachService.ProjectGraphs;
import edu.upc.dtak.aran.core.service.DatasetReachService.State;
import edu.upc.dtak.aran.core.source.DatasetAccessMode;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.Stream;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.mockito.ArgumentCaptor;

import static edu.upc.dtak.aran.core.source.DatasetAccessMode.LIVE;
import static edu.upc.dtak.aran.core.source.DatasetAccessMode.LIVE_WITH_COPY;
import static edu.upc.dtak.aran.core.source.DatasetAccessMode.SNAPSHOT;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class DatasetReachServiceTest {

    private static final UUID DS = UUID.fromString("00000000-0000-4000-8000-0000000000d5");
    private static final String ID = DS.toString();

    private static Dataset dataset(DatasetStatus status, String snapshotId) {
        return new Dataset(DS, UUID.randomUUID(), "orders.csv", "", snapshotId, List.of(), null, status);
    }

    /** Active v{active} and, when {@code draftNumber} is set, a draft v{draftNumber}. */
    private static ProjectGraphs graphs(Map<String, ActiveEntry> active, Integer draftNumber,
                                        Map<String, String> draft) {
        return new ProjectGraphs(active.isEmpty() ? null : 7, active, draftNumber, draft);
    }

    private static Map<String, ActiveEntry> pinned(String pin) {
        return Map.of(ID, new ActiveEntry(pin, List.of("Order")));
    }

    private static Map<String, String> draftPin(String pin) {
        Map<String, String> m = new HashMap<>();
        m.put(ID, pin);
        return m;
    }

    static Stream<Arguments> table() {
        return Stream.of(
                // state, row status, row copy, access, enrolled, graphs, version, draft version
                Arguments.of("bootstrap running", State.NOT_BOOTSTRAPPED, DatasetStatus.PENDING, "s1", SNAPSHOT, false,
                        graphs(Map.of(), null, Map.of()), null, null),
                Arguments.of("bootstrap failed", State.NOT_BOOTSTRAPPED, DatasetStatus.FAILED, "s1", SNAPSHOT, true,
                        graphs(Map.of(), null, Map.of()), null, null),
                Arguments.of("not enrolled", State.NOT_ENROLLED, DatasetStatus.READY, "s1", SNAPSHOT, false,
                        graphs(Map.of(), null, Map.of()), null, null),
                Arguments.of("enrolled, never compiled", State.NOT_COMPILED, DatasetStatus.READY, "s1", SNAPSHOT, true,
                        graphs(Map.of(), null, Map.of()), null, null),
                Arguments.of("enrolled after the draft was compiled", State.NOT_COMPILED, DatasetStatus.READY, "s1",
                        SNAPSHOT, true, graphs(Map.of(), 8, Map.of("other", "x")), null, null),
                Arguments.of("in the draft", State.IN_DRAFT, DatasetStatus.READY, "s1", SNAPSHOT, true,
                        graphs(Map.of(), 8, draftPin("s1")), null, 8),
                Arguments.of("live, the pinned copy is the row's", State.LIVE, DatasetStatus.READY, "s1", SNAPSHOT, true,
                        graphs(pinned("s1"), null, Map.of()), 7, null),
                // An incremental add of another dataset carries this one's pin into a newer version:
                // the copy ids still match, so a later version time does not make it older.
                Arguments.of("live after an incremental add of another dataset", State.LIVE, DatasetStatus.READY, "s1",
                        SNAPSHOT, true, graphs(pinned("s1"), 8, draftPin("s1")), 7, null),
                Arguments.of("refreshed, not rebuilt", State.LIVE_OLDER_COPY, DatasetStatus.READY, "s2", SNAPSHOT, true,
                        graphs(pinned("s1"), null, Map.of()), 7, null),
                // A rollback re-promotes an old graph: its old pin under the newest promote time.
                Arguments.of("rolled back to a version pinning an older copy", State.LIVE_OLDER_COPY,
                        DatasetStatus.READY, "s2", SNAPSHOT, true, graphs(pinned("s1"), null, Map.of()), 7, null),
                Arguments.of("refreshed and rebuilt, not promoted", State.LIVE_OLDER_COPY, DatasetStatus.READY, "s2",
                        SNAPSHOT, true, graphs(pinned("s1"), 8, draftPin("s2")), 7, 8),
                Arguments.of("refreshed, and the draft still pins the old copy", State.LIVE_OLDER_COPY,
                        DatasetStatus.READY, "s2", SNAPSHOT, true, graphs(pinned("s1"), 8, draftPin("s1")), 7, null),
                // Read live with a copy the planner may serve: the row's copy is what it would serve.
                Arguments.of("dual access, pin differs", State.LIVE, DatasetStatus.READY, "s2", LIVE_WITH_COPY, true,
                        graphs(pinned("s1"), null, Map.of()), 7, null),
                Arguments.of("read live", State.LIVE, DatasetStatus.READY, null, LIVE, true,
                        graphs(Map.of(ID, new ActiveEntry(null, List.of("Order"))), null, Map.of()), 7, null),
                Arguments.of("live, the model no longer enrolls it", State.LIVE_LEAVING, DatasetStatus.READY, "s1",
                        SNAPSHOT, false, graphs(pinned("s1"), null, Map.of()), 7, null),
                // A refresh that failed leaves the promoted copy in place: still read.
                Arguments.of("live, its last refresh failed", State.LIVE, DatasetStatus.FAILED, "s1", SNAPSHOT, true,
                        graphs(pinned("s1"), null, Map.of()), 7, null),
                Arguments.of("schema drift held", State.LIVE, DatasetStatus.DRIFTED, "s1", SNAPSHOT, true,
                        graphs(pinned("s1"), null, Map.of()), 7, null),
                Arguments.of("the project could not be read", State.UNKNOWN, DatasetStatus.READY, "s1", SNAPSHOT, true,
                        null, null, null));
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("table")
    @DisplayName("one state per dataset, from its row, its enrolment and the project's graphs")
    void decide(String name, State expected, DatasetStatus status, String rowCopy, DatasetAccessMode access,
                boolean enrolled, ProjectGraphs graphs, Integer version, Integer draftVersion) {
        DatasetReach reach = DatasetReachService.decide(dataset(status, rowCopy), access, enrolled, graphs);

        assertThat(reach.state()).isEqualTo(expected);
        assertThat(reach.versionNumber()).isEqualTo(version);
        assertThat(reach.draftVersionNumber()).isEqualTo(draftVersion);
        if (version != null) {
            assertThat(reach.classes()).containsExactly("Order");
        }
    }

    // ── reachOf: the reads behind the rule ──────────────────────────────────

    private static final TenantContext TENANT = new TenantContext("11111111-1111-1111-1111-111111111111");
    private final OperatorOrchestrator orchestrator = mock(OperatorOrchestrator.class);
    private final IntegrationModelRepository models = mock(IntegrationModelRepository.class);
    private final GraphVersionPort versions = mock(GraphVersionPort.class);
    private final DatasetReachService service = new DatasetReachService(orchestrator, models, versions);

    private static DatasetReachService.Listed listed(UUID projectId) {
        return new DatasetReachService.Listed(dataset(DatasetStatus.READY, "s1"),
                new FileSystemRepository(UUID.randomUUID(), projectId, TENANT.uuid(), "files", ""));
    }

    @Test
    @DisplayName("a graph store that is down gives UNKNOWN for that project's datasets, and the list still answers")
    void outageIsUnknown() {
        UUID project = UUID.randomUUID();
        when(models.findAllModels(TENANT)).thenReturn(List.of());
        when(orchestrator.execute(eq("query-engine"), any(OperatorRequest.class)))
                .thenThrow(new DependencyUnavailableException(DependencyUnavailableException.Component.GRAPH_STORE, "Fuseki is unreachable", null));

        Map<UUID, DatasetReach> reach = service.reachOf(TENANT, List.of(listed(project)));

        assertThat(reach.get(DS).state()).isEqualTo(State.UNKNOWN);
    }

    @Test
    @DisplayName("a failed engine answer is UNKNOWN too, never NOT_ENROLLED")
    void failedAnswerIsUnknown() {
        when(models.findAllModels(TENANT)).thenReturn(List.of());
        when(orchestrator.execute(eq("query-engine"), any(OperatorRequest.class)))
                .thenReturn(OperatorResult.failure("QUERY_ENGINE_ERROR", "boom"));

        assertThat(service.reachOf(TENANT, List.of(listed(UUID.randomUUID()))).get(DS).state())
                .isEqualTo(State.UNKNOWN);
    }

    @Test
    @DisplayName("a project with no model is read without creating one, and its draft is asked for only while it is a draft")
    void readsWithoutCreatingAModel() {
        UUID project = UUID.randomUUID();
        UUID modelId = UUID.randomUUID();
        UUID draftId = UUID.randomUUID();
        when(models.findAllModels(TENANT)).thenReturn(List.of(new IntegrationModel(modelId, TENANT.uuid(), project,
                Instant.now(), Instant.now(), null, false)));
        when(models.load(TENANT, project)).thenReturn(new ModelBundle(
                new IntegrationModel(modelId, TENANT.uuid(), project, Instant.now(), Instant.now(), null, false),
                List.of(new ModelSource(UUID.randomUUID(), TENANT.uuid(), modelId, DS, "c", null, null, null, false)),
                List.of(), List.of()));
        when(models.latestDraftRun(TENANT, modelId)).thenReturn(Optional.of(new IntegrationRun(UUID.randomUUID(),
                TENANT.uuid(), modelId, IntegrationRunMode.REBUILD, IntegrationRunStatus.DRAFT, null, null, draftId,
                null, null, null, null, Instant.now(), Instant.now())));
        when(versions.findById(TENANT, draftId)).thenReturn(Optional.of(new GraphVersion(draftId, TENANT.uuid(),
                project, 3, "DRAFT", Instant.now(), null, null, null)));
        when(orchestrator.execute(eq("query-engine"), any(OperatorRequest.class))).thenReturn(OperatorResult.success(
                Map.of("status", "ok", "reach", "{\"activeVersionId\":null,\"activeVersionNumber\":null,\"active\":{},"
                        + "\"draft\":{\"" + ID + "\":{\"pinnedSnapshotId\":\"s1\"}}}")));

        DatasetReach reach = service.reachOf(TENANT, List.of(listed(project))).get(DS);

        assertThat(reach.state()).isEqualTo(State.IN_DRAFT);
        assertThat(reach.draftVersionNumber()).isEqualTo(3);
        ArgumentCaptor<OperatorRequest> request = ArgumentCaptor.forClass(OperatorRequest.class);
        verify(orchestrator).execute(eq("query-engine"), request.capture());
        assertThat(request.getValue().operation()).isEqualTo("dataset-reach");
        assertThat(request.getValue().parameters()).containsEntry("projectId", project.toString())
                .containsEntry("draftVersionId", draftId.toString());
        verify(models, never()).getOrCreate(any(), any());
    }

    @Test
    @DisplayName("a promoted draft run is not offered as a draft")
    void promotedRunIsNoDraft() {
        UUID project = UUID.randomUUID();
        UUID modelId = UUID.randomUUID();
        UUID versionId = UUID.randomUUID();
        IntegrationModel model = new IntegrationModel(modelId, TENANT.uuid(), project, Instant.now(), Instant.now(),
                null, false);
        when(models.findAllModels(TENANT)).thenReturn(List.of(model));
        when(models.load(TENANT, project)).thenReturn(new ModelBundle(model, List.of(), List.of(), List.of()));
        when(models.latestDraftRun(TENANT, modelId)).thenReturn(Optional.of(new IntegrationRun(UUID.randomUUID(),
                TENANT.uuid(), modelId, IntegrationRunMode.REBUILD, IntegrationRunStatus.DRAFT, null, null,
                versionId, null, null, null, null, Instant.now(), Instant.now())));
        when(versions.findById(TENANT, versionId)).thenReturn(Optional.of(new GraphVersion(versionId, TENANT.uuid(),
                project, 3, "ACTIVE", Instant.now(), null, Instant.now(), null)));
        when(orchestrator.execute(eq("query-engine"), any(OperatorRequest.class))).thenReturn(OperatorResult.success(
                Map.of("status", "ok", "reach", "{\"active\":{},\"draft\":null}")));

        service.reachOf(TENANT, List.of(listed(project)));

        ArgumentCaptor<OperatorRequest> request = ArgumentCaptor.forClass(OperatorRequest.class);
        verify(orchestrator).execute(eq("query-engine"), request.capture());
        assertThat(request.getValue().parameters()).doesNotContainKey("draftVersionId");
    }
}
