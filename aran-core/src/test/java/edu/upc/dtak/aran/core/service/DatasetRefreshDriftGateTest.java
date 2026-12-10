package edu.upc.dtak.aran.core.service;

import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRefresh;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.DatasetStatus;
import edu.upc.dtak.aran.core.domain.Job;
import edu.upc.dtak.aran.core.domain.ParquetExtract;
import edu.upc.dtak.aran.core.domain.RelationalDatabaseRepository;
import edu.upc.dtak.aran.core.domain.TableExtractor;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.fake.CapturingLakeClient;
import edu.upc.dtak.aran.core.fake.InMemoryDatasetRefreshRepository;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.operator.Operator;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.operator.ProgressReporter;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.when;

/**
 * REFRESH_DRIFT-1: what a refresh leaves behind when the drift gate withholds the new schema.
 *
 * <p>A refresh attaches the new snapshot before bootstrap runs, because bootstrap reads the
 * dataset row to find the bytes it is about to describe. That ordering is fine right up to the
 * moment the gate says no: the graph then keeps describing the OLD schema while the dataset
 * points at the NEW bytes, so every wrapper compiled from that graph reads columns that moved or
 * vanished — a hard error on a dropped column, a silently different answer on a changed one.
 * These tests pin the compensation: the pointer goes back, the refresh row says why, and the job
 * does not report a success it did not have.
 *
 * <p>Fixture shape follows {@code DatasetJdbcExtractImportTest} — the job body runs inline, so a
 * failure inside it surfaces here as the exception a job worker would record — with the bootstrap
 * operator scripted per test to the payload {@code BootstrappingDriftGateTest} pins
 * ({@code applied=false} plus a {@code driftSummary}).
 */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class DatasetRefreshDriftGateTest {

    private static final UUID TENANT = UUID.randomUUID();
    private static final UUID PROJECT = UUID.randomUUID();
    private static final UUID REPOSITORY = UUID.randomUUID();
    private static final UUID DATASET = UUID.randomUUID();
    private static final String PRIOR_SNAPSHOT = "snap-previous";
    private static final Instant PRIOR_TAKEN = Instant.parse("2026-12-06T09:00:00Z");

    @Mock
    private DataRepositoryService repositoryService;
    @Mock
    private DatasetRepository datasetRepository;
    @Mock
    private JobService jobService;

    private final CapturingLakeClient lake = new CapturingLakeClient();
    private final InMemoryDatasetRefreshRepository refreshStore = new InMemoryDatasetRefreshRepository();
    private final ScriptedBootstrap bootstrap = new ScriptedBootstrap();
    private final Map<UUID, Dataset> stored = new LinkedHashMap<>();
    /** When each stored copy was taken, stamped as the persistence adapter stamps it: on a new snapshot id. */
    private final Map<UUID, Instant> takenAt = new LinkedHashMap<>();
    private final StubExtractor extractor = new StubExtractor();

    /** A bootstrapping operator that returns whatever verdict the test under way needs. */
    private static final class ScriptedBootstrap implements Operator {
        OperatorResult next = OperatorResult.success(Map.of("applied", "true"));
        /** Runs while the bootstrap is under way, that is while the refresh holds its claim. */
        Runnable during = () -> { };

        @Override public String getOperatorId() {
            return "bootstrapping";
        }

        @Override public String getDisplayName() {
            return "scripted bootstrap";
        }

        @Override public OperatorResult execute(OperatorRequest request) {
            // Only the bootstrap op is scripted; auto-profiling runs through a different operator
            // id, which is absent here and therefore a no-op the pipeline already swallows.
            during.run();
            return next;
        }
    }

    private DatasetService service() {
        return DatasetServiceFixture.over(datasetRepository, repositoryService, lake)
                .operators(bootstrap).jobService(jobService)
                .tableExtractor(Optional.of(extractor)).refreshes(Optional.of(refreshStore))
                .build();
    }

    /** Hands back parquet-shaped bytes without a database, so the refresh produces a NEW snapshot. */
    private static final class StubExtractor implements TableExtractor {
        boolean unreachable;

        @Override public ParquetExtract extract(RelationalDatabaseRepository repository, String table, long maxBytes) {
            if (unreachable) {
                throw new IllegalStateException("the source database did not answer");
            }
            return new ParquetExtract("PAR1-refreshed".getBytes(java.nio.charset.StandardCharsets.UTF_8), 7);
        }
    }

    private static AuthenticatedUser caller() {
        return new AuthenticatedUser(UUID.randomUUID(), "sub", TENANT, TenantRole.OWNER);
    }

    private static RelationalDatabaseRepository mysqlRepo() {
        return new RelationalDatabaseRepository(
                REPOSITORY, PROJECT, TENANT, "MySQL box", "",
                "MYSQL", "db.internal", 3306, "sales", "u", "p", null, false);
    }

    /** The withheld payload, exactly as {@code BootstrappingOperator.driftPayload(.., false)} builds it. */
    private static OperatorResult withheld() {
        return OperatorResult.success(Map.of(
                "datasetId", DATASET.toString(),
                "applied", "false",
                "driftVerdict", "BREAKING",
                "driftBaseline", "false",
                "driftUnchanged", "false",
                "driftChangeCount", "1",
                "driftSummary", "1 change(s): [BREAKING] column 'total' was removed "));
    }

    private DatasetRefresh refreshRow() {
        return DatasetRefresh.manual(DATASET, TENANT, REPOSITORY, PROJECT, UUID.randomUUID(), "orders");
    }

    private void datasetHasSnapshot(@org.jspecify.annotations.Nullable String snapshotId) {
        stored.put(DATASET, new Dataset(DATASET, REPOSITORY, "orders", "", snapshotId,
                List.of(), null, DatasetStatus.READY));
        if (snapshotId != null) {
            takenAt.put(DATASET, PRIOR_TAKEN);
        }
    }

    @BeforeEach
    void setUp() {
        when(datasetRepository.save(any(), any())).thenAnswer(inv -> {
            Dataset d = inv.getArgument(1);
            Dataset previous = stored.put(d.id(), d);
            if (previous == null || !java.util.Objects.equals(previous.snapshotId(), d.snapshotId())) {
                takenAt.put(d.id(), Instant.now());
            }
            return d;
        });
        when(datasetRepository.snapshotTimes(any(), any())).thenAnswer(inv -> {
            Map<UUID, Instant> out = new LinkedHashMap<>();
            inv.<java.util.Collection<UUID>>getArgument(1).forEach(id -> {
                if (takenAt.containsKey(id)) {
                    out.put(id, takenAt.get(id));
                }
            });
            return out;
        });
        doAnswer(inv -> takenAt.put(inv.getArgument(1), inv.getArgument(2)))
                .when(datasetRepository).restoreSnapshotTime(any(), any(), any());
        when(datasetRepository.findById(any(), any()))
                .thenAnswer(inv -> Optional.ofNullable(stored.get(inv.<UUID>getArgument(1))));
        when(repositoryService.getRepository(any(), any(), any(), any())).thenReturn(mysqlRepo());
        when(repositoryService.listAvailableDatasets(any(), any(), any(), any())).thenReturn(List.of("orders"));

        // Inline, like DatasetJdbcExtractImportTest: everything worth asserting on is inside the
        // job body, and a body that throws must surface here rather than be swallowed by a mock.
        when(jobService.submit(any(), any(), any(), any(), any(), any(), any())).thenAnswer(inv -> {
            JobService.JobTask task = inv.getArgument(5);
            task.run(ProgressReporter.NOOP);
            return new Job(
                    UUID.randomUUID(), TENANT, PROJECT, inv.getArgument(2),
                    edu.upc.dtak.aran.core.domain.JobStatus.PENDING, Map.of(),
                    null, null, null, null, null, null, Instant.now(), null, null);
        });

        refreshStore.save(new TenantContext(TENANT.toString()), refreshRow());
    }

    @Test
    @DisplayName("a withheld verdict puts the previous snapshot back — new bytes under an old graph is the wrong-results channel")
    void withheld_verdict_restores_the_previous_snapshot() {
        datasetHasSnapshot(PRIOR_SNAPSHOT);
        bootstrap.next = withheld();

        assertThatThrownBy(() -> service()
                .refreshDataset(caller(), PROJECT, REPOSITORY, DATASET, refreshRow()))
                .isInstanceOf(JobFailureException.class);

        assertThat(stored.get(DATASET).snapshotId())
                .describedAs("the graph still describes the old schema, so it must still be served the old bytes")
                .isEqualTo(PRIOR_SNAPSHOT);
        assertThat(stored.get(DATASET).bootstrapStatus()).isEqualTo(DatasetStatus.DRIFTED);
        assertThat(takenAt.get(DATASET))
                .describedAs("the copy put back is as old as it was: a refresh that was withheld took nothing")
                .isEqualTo(PRIOR_TAKEN);
    }

    @Test
    @DisplayName("a withheld verdict records the drift on the refresh row, not a success")
    void withheld_verdict_records_the_drift_error() {
        datasetHasSnapshot(PRIOR_SNAPSHOT);
        bootstrap.next = withheld();

        assertThatThrownBy(() -> service()
                .refreshDataset(caller(), PROJECT, REPOSITORY, DATASET, refreshRow()))
                .isInstanceOf(JobFailureException.class);

        DatasetRefresh after = refreshStore.byDataset.get(DATASET);
        assertThat(after.lastError())
                .describedAs("the refresh row is where a user looks for 'why is this stale'")
                .isNotNull()
                .containsIgnoringCase("drift");
        assertThat(after.lastRefreshAt())
                .describedAs("nothing was refreshed — stamping a success here is the defect")
                .isNull();
    }

    @Test
    @DisplayName("the blocked refresh job carries its own error code rather than reading as a clean success")
    void withheld_verdict_fails_the_job_with_a_typed_code() {
        datasetHasSnapshot(PRIOR_SNAPSHOT);
        bootstrap.next = withheld();

        assertThatThrownBy(() -> service()
                .refreshDataset(caller(), PROJECT, REPOSITORY, DATASET, refreshRow()))
                .isInstanceOf(JobFailureException.class)
                .extracting(e -> ((JobFailureException) e).errorCode())
                .isEqualTo("REFRESH_BLOCKED_BY_DRIFT");
    }

    @Test
    @DisplayName("with the previous copy back, the message sends the user to the alignments, not to a re-bootstrap")
    void withheld_verdict_does_not_advise_a_re_bootstrap_that_would_re_read_the_old_copy() {
        datasetHasSnapshot(PRIOR_SNAPSHOT);
        bootstrap.next = withheld();

        assertThatThrownBy(() -> service()
                .refreshDataset(caller(), PROJECT, REPOSITORY, DATASET, refreshRow()))
                .hasMessageContaining("keeps its previous copy")
                .hasMessageContaining("refresh again")
                .hasMessageNotContaining("re-bootstrap");
    }

    @Test
    @DisplayName("a clean bootstrap keeps the new snapshot and records the refresh as succeeded")
    void clean_bootstrap_is_unchanged() {
        datasetHasSnapshot(PRIOR_SNAPSHOT);
        bootstrap.next = OperatorResult.success(Map.of("applied", "true"));

        service().refreshDataset(caller(), PROJECT, REPOSITORY, DATASET, refreshRow());

        assertThat(stored.get(DATASET).snapshotId())
                .describedAs("the refresh did what it was for")
                .isEqualTo(lake.completedSnapshotId)
                .isNotEqualTo(PRIOR_SNAPSHOT);
        assertThat(stored.get(DATASET).bootstrapStatus()).isEqualTo(DatasetStatus.READY);
        DatasetRefresh after = refreshStore.byDataset.get(DATASET);
        assertThat(after.lastRefreshAt()).isNotNull();
        assertThat(after.lastError()).isNull();
    }

    @Test
    @DisplayName("a bootstrap failure is recorded on the refresh row, not only in the job log")
    void bootstrap_failure_is_recorded_on_the_refresh_row() {
        datasetHasSnapshot(PRIOR_SNAPSHOT);
        bootstrap.next = OperatorResult.failure("BOOTSTRAP_BROKE", "the snapshot could not be read");

        assertThatThrownBy(() -> service()
                .refreshDataset(caller(), PROJECT, REPOSITORY, DATASET, refreshRow()))
                .isInstanceOf(JobFailureException.class);

        DatasetRefresh after = refreshStore.byDataset.get(DATASET);
        assertThat(after.lastError())
                .describedAs("job rows are pruned; the refresh row is the durable channel")
                .isEqualTo("the snapshot could not be read");
        assertThat(after.lastRefreshAt()).isNull();
    }

    @Test
    @DisplayName("a first-ever refresh blocked by drift keeps the new snapshot — there is no prior one to restore")
    void first_refresh_withheld_has_nothing_to_restore() {
        // Reachable: a dataset registered against a repository table whose very first bootstrap
        // was itself withheld has no snapshot to go back to. Re-attaching null would blank the
        // dataset; the honest state is the new snapshot plus DRIFTED.
        datasetHasSnapshot(null);
        bootstrap.next = withheld();

        assertThatThrownBy(() -> service()
                .refreshDataset(caller(), PROJECT, REPOSITORY, DATASET, refreshRow()))
                .isInstanceOf(JobFailureException.class);

        assertThat(stored.get(DATASET).snapshotId()).isEqualTo(lake.completedSnapshotId);
        assertThat(stored.get(DATASET).bootstrapStatus()).isEqualTo(DatasetStatus.DRIFTED);
        assertThat(refreshStore.byDataset.get(DATASET).lastError()).containsIgnoringCase("drift");
    }

    @Test
    @DisplayName("a bootstrap that fails on the new copy puts the previous copy back, with the status it had — the graph still describes the old bytes")
    void bootstrap_failure_restores_the_previous_snapshot() {
        datasetHasSnapshot(PRIOR_SNAPSHOT);
        bootstrap.next = OperatorResult.failure("BOOTSTRAP_BROKE", "the snapshot could not be read");

        assertThatThrownBy(() -> service()
                .refreshDataset(caller(), PROJECT, REPOSITORY, DATASET, refreshRow()))
                .isInstanceOf(JobFailureException.class)
                .hasMessage("the snapshot could not be read")
                .extracting(e -> ((JobFailureException) e).errorCode())
                .isEqualTo("BOOTSTRAP_BROKE");

        assertThat(stored.get(DATASET).snapshotId())
                .describedAs("a planner that places a read on the row's copy must find bytes its graph describes")
                .isEqualTo(PRIOR_SNAPSHOT);
        assertThat(stored.get(DATASET).bootstrapStatus())
                .describedAs("the previous copy and its graph serve again, as they did before the attempt")
                .isEqualTo(DatasetStatus.READY);
        assertThat(takenAt.get(DATASET))
                .describedAs("a failed refresh must not make the old bytes look freshly taken")
                .isEqualTo(PRIOR_TAKEN);
    }

    @Test
    @DisplayName("a bootstrap that throws on the new copy puts the previous copy back too")
    void bootstrap_exception_restores_the_previous_snapshot() {
        datasetHasSnapshot(PRIOR_SNAPSHOT);
        bootstrap.during = () -> {
            throw new IllegalStateException("operator crashed");
        };

        assertThatThrownBy(() -> service()
                .refreshDataset(caller(), PROJECT, REPOSITORY, DATASET, refreshRow()))
                // An exception nobody threw for the caller reaches the job as the generic sentence.
                .isInstanceOf(JobFailureException.class)
                .hasMessageNotContaining("operator crashed");

        assertThat(stored.get(DATASET).snapshotId()).isEqualTo(PRIOR_SNAPSHOT);
        assertThat(stored.get(DATASET).bootstrapStatus()).isEqualTo(DatasetStatus.READY);
    }

    @Test
    @DisplayName("a failed bootstrap with no previous copy keeps the new one and says FAILED — there is nothing to restore")
    void bootstrap_failure_without_a_previous_copy_keeps_the_new_one() {
        datasetHasSnapshot(null);
        bootstrap.next = OperatorResult.failure("BOOTSTRAP_BROKE", "the snapshot could not be read");

        assertThatThrownBy(() -> service()
                .refreshDataset(caller(), PROJECT, REPOSITORY, DATASET, refreshRow()))
                .isInstanceOf(JobFailureException.class);

        assertThat(stored.get(DATASET).snapshotId()).isEqualTo(lake.completedSnapshotId);
        assertThat(stored.get(DATASET).bootstrapStatus()).isEqualTo(DatasetStatus.FAILED);
    }

    @Test
    @DisplayName("a second refresh while one runs is refused — DATASET_BUSY — and the running one is unaffected")
    void a_second_refresh_while_one_runs_is_refused() {
        datasetHasSnapshot(PRIOR_SNAPSHOT);
        DatasetService service = service();
        AtomicReference<RuntimeException> second = new AtomicReference<>();
        bootstrap.during = () -> {
            try {
                service.refreshDataset(caller(), PROJECT, REPOSITORY, DATASET, refreshRow());
            } catch (RuntimeException e) {
                second.set(e);
            }
        };

        service.refreshDataset(caller(), PROJECT, REPOSITORY, DATASET, refreshRow());

        assertThat(second.get())
                .isInstanceOfSatisfying(ConflictException.class, e -> {
                    assertThat(e.errorCode()).isEqualTo(DatasetVersionService.DATASET_BUSY);
                    assertThat(e.getMessage()).contains("'orders' is already being refreshed");
                });
        assertThat(stored.get(DATASET).snapshotId()).isEqualTo(lake.completedSnapshotId);
    }

    @Test
    @DisplayName("a refresh while the dataset's first import runs is refused — DATASET_BUSY")
    void a_refresh_during_the_first_import_is_refused() {
        DatasetService service = service();
        AtomicReference<RuntimeException> refresh = new AtomicReference<>();
        AtomicReference<UUID> imported = new AtomicReference<>();
        bootstrap.during = () -> {
            try {
                UUID id = stored.keySet().iterator().next();
                imported.set(id);
                service.refreshDataset(caller(), PROJECT, REPOSITORY, id,
                        DatasetRefresh.manual(id, TENANT, REPOSITORY, PROJECT, UUID.randomUUID(), "orders"));
            } catch (RuntimeException e) {
                refresh.set(e);
            }
        };

        service.registerDatasetFromRepositoryTable(caller(), PROJECT, REPOSITORY, "orders");

        assertThat(refresh.get())
                .isInstanceOfSatisfying(ConflictException.class,
                        e -> assertThat(e.errorCode()).isEqualTo(DatasetVersionService.DATASET_BUSY));
        bootstrap.during = () -> { };
        service.refreshDataset(caller(), PROJECT, REPOSITORY, imported.get(),
                DatasetRefresh.manual(imported.get(), TENANT, REPOSITORY, PROJECT, UUID.randomUUID(), "orders"));
    }

    @Test
    @DisplayName("the claim is free again after a refresh succeeds, is blocked by drift, fails in the operator, or cannot read its upstream")
    void the_claim_is_released_however_the_refresh_ends() {
        datasetHasSnapshot(PRIOR_SNAPSHOT);
        DatasetService service = service();

        service.refreshDataset(caller(), PROJECT, REPOSITORY, DATASET, refreshRow());

        bootstrap.next = withheld();
        assertThatThrownBy(() -> service.refreshDataset(caller(), PROJECT, REPOSITORY, DATASET, refreshRow()))
                .isInstanceOf(JobFailureException.class);

        bootstrap.next = OperatorResult.failure("BOOTSTRAP_BROKE", "the snapshot could not be read");
        assertThatThrownBy(() -> service.refreshDataset(caller(), PROJECT, REPOSITORY, DATASET, refreshRow()))
                .isInstanceOf(JobFailureException.class);

        bootstrap.next = OperatorResult.success(Map.of("applied", "true"));
        extractor.unreachable = true;
        assertThatThrownBy(() -> service.refreshDataset(caller(), PROJECT, REPOSITORY, DATASET, refreshRow()))
                .hasMessage("the source database did not answer");

        extractor.unreachable = false;
        datasetHasSnapshot(PRIOR_SNAPSHOT);
        service.refreshDataset(caller(), PROJECT, REPOSITORY, DATASET, refreshRow());
        assertThat(stored.get(DATASET).snapshotId())
                .describedAs("each ending released the claim, so the last refresh ran")
                .isEqualTo(lake.completedSnapshotId);
    }
}
