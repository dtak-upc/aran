package edu.upc.dtak.aran.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRefresh;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.DatasetStatus;
import edu.upc.dtak.aran.core.domain.FileSystemRepository;
import edu.upc.dtak.aran.core.domain.Job;
import edu.upc.dtak.aran.core.domain.PendingDatasetVersion;
import edu.upc.dtak.aran.core.domain.PendingDatasetVersionRepository;
import edu.upc.dtak.aran.core.domain.RelationalDatabaseRepository;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.fake.CapturingLakeClient;
import edu.upc.dtak.aran.core.fake.InMemoryDatasetRefreshRepository;
import edu.upc.dtak.aran.core.fake.RecordingUsageEventRepository;
import edu.upc.dtak.aran.core.fake.UncappedLicenses;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.operator.Operator;
import edu.upc.dtak.aran.core.operator.OperatorOrchestrator;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.operator.ProgressReporter;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * Audit J2-F23: a new version of an upload is checked before it is attached, held when it would
 * break a mapping, and applied or discarded by a person. The job bodies run inline (the
 * {@code DatasetRefreshDriftGateTest} idiom), against a scripted bootstrapping operator.
 */
@DisplayName("DatasetVersionService — upload a new version, held for review when it breaks a mapping (J2-F23)")
class DatasetVersionServiceTest {

    private static final UUID TENANT = UUID.randomUUID();
    private static final UUID PROJECT = UUID.randomUUID();
    private static final UUID REPOSITORY = UUID.randomUUID();
    private static final UUID DATASET = UUID.randomUUID();
    private static final String CURRENT = "snap-current";
    private static final TenantContext CTX = new TenantContext(TENANT.toString());

    private final DatasetRepository datasetRepository = mock(DatasetRepository.class);
    private final DataRepositoryService repositoryService = mock(DataRepositoryService.class);
    private final JobService jobService = mock(JobService.class);
    private final IntegrationModelService models = mock(IntegrationModelService.class);
    private final CapturingLakeClient lake = new CapturingLakeClient();
    private final ScriptedBootstrap bootstrapping = new ScriptedBootstrap();
    private final InMemoryPending pending = new InMemoryPending();
    private final InMemoryDatasetRefreshRepository refreshes = new InMemoryDatasetRefreshRepository();
    private final Map<UUID, Dataset> stored = new LinkedHashMap<>();
    /** When each stored copy was taken, stamped as the persistence adapter stamps it: on a new snapshot id. */
    private final Map<UUID, Instant> takenAt = new LinkedHashMap<>();
    private static final Instant CURRENT_TAKEN = Instant.parse("2026-12-06T09:00:00Z");
    /** The job bodies' outcomes: the exception a worker would record, or null on success. */
    private final List<Throwable> jobFailures = new ArrayList<>();
    /** The results of the job bodies that succeeded, in order. */
    private final List<Map<String, String>> jobResults = new ArrayList<>();
    /**
     * When set, a submitted job body is kept here instead of run — a job a worker has not finished
     * yet, so a second request arrives while it is in flight.
     */
    private boolean deferJobs = false;
    private final List<JobService.JobTask> deferred = new ArrayList<>();

    private final AuthenticatedUser caller =
            new AuthenticatedUser(UUID.randomUUID(), "sub", TENANT, TenantRole.MEMBER);

    /** Answers drift-check and bootstrap separately, and keeps every request it was sent. */
    private static final class ScriptedBootstrap implements Operator {
        OperatorResult driftCheck = clean();
        OperatorResult bootstrap = OperatorResult.success(Map.of("applied", "true"));
        final List<OperatorRequest> requests = new ArrayList<>();
        /** Runs when a bootstrap request arrives — what happens elsewhere while the operator works. */
        Runnable onBootstrap = () -> { };

        @Override public String getOperatorId() {
            return "bootstrapping";
        }

        @Override public String getDisplayName() {
            return "scripted bootstrap";
        }

        @Override public OperatorResult execute(OperatorRequest request) {
            requests.add(request);
            if (!"drift-check".equals(request.operation())) {
                onBootstrap.run();
            }
            return "drift-check".equals(request.operation()) ? driftCheck : bootstrap;
        }

        List<OperatorRequest> of(String operation) {
            return requests.stream().filter(r -> r.operation().equals(operation)).toList();
        }
    }

    private static final class InMemoryPending implements PendingDatasetVersionRepository {
        final Map<UUID, PendingDatasetVersion> byDataset = new LinkedHashMap<>();
        /** Runs inside a delete, before the row goes — what another request does meanwhile. */
        Runnable duringDelete = () -> { };
        /**
         * Runs once a find has read its row and before it answers — what another request does in
         * the window between a caller's read and its next statement.
         */
        Runnable afterFind = () -> { };

        @Override public Optional<PendingDatasetVersion> find(TenantContext t, UUID datasetId) {
            Optional<PendingDatasetVersion> read = Optional.ofNullable(byDataset.get(datasetId));
            Runnable hook = afterFind;
            afterFind = () -> { };
            hook.run();
            return read;
        }

        @Override public List<PendingDatasetVersion> findAll(TenantContext t, Collection<UUID> ids) {
            return byDataset.values().stream().filter(v -> ids.contains(v.datasetId())).toList();
        }

        @Override public void save(TenantContext t, PendingDatasetVersion version) {
            byDataset.put(version.datasetId(), version);
        }

        @Override public void delete(TenantContext t, UUID datasetId) {
            duringDelete.run();
            byDataset.remove(datasetId);
        }

        @Override public boolean deleteIfSnapshot(TenantContext t, UUID datasetId, String snapshotId) {
            PendingDatasetVersion held = byDataset.get(datasetId);
            if (held == null || !held.snapshotId().equals(snapshotId)) {
                return false;
            }
            byDataset.remove(datasetId);
            return true;
        }
    }

    private static OperatorResult clean() {
        return OperatorResult.success(Map.of("applied", "false", "driftVerdict", "INFO",
                "driftSummary", "No change to the source schema."));
    }

    private static OperatorResult breaking() {
        return OperatorResult.success(Map.of("applied", "false", "driftVerdict", "BREAKING",
                "driftSummary", "1 change(s): [BREAKING] column 'author_ref' renamed to 'author_id'"));
    }

    /** One instance per test, as the bean is one per JVM: what it holds in memory is shared. */
    private DatasetVersionService service;

    private DatasetVersionService service() {
        if (service == null) {
            service = newService();
        }
        return service;
    }

    private DatasetVersionService newService() {
        UsageService usage = new UsageService(new RecordingUsageEventRepository());
        OperatorOrchestrator orchestrator = new OperatorOrchestrator(List.of(bootstrapping));
        DatasetService datasets = DatasetServiceFixture.over(datasetRepository, repositoryService, lake)
                .orchestrator(orchestrator).jobService(jobService).usage(usage)
                .refreshes(Optional.of(refreshes)).integrationModels(models)
                .build();
        return new DatasetVersionService(datasets, datasetRepository, repositoryService, lake, orchestrator,
                jobService, usage, UncappedLicenses.create(), pending, Optional.of(refreshes), models);
    }

    private void given(DataRepository repository, DatasetStatus status) {
        when(repositoryService.getRepository(any(), any(), any(), any())).thenReturn(repository);
        stored.put(DATASET, new Dataset(DATASET, REPOSITORY, "acm", "", CURRENT, List.of(), null, status));
        takenAt.put(DATASET, CURRENT_TAKEN);
    }

    private static FileSystemRepository uploads() {
        return new FileSystemRepository(REPOSITORY, PROJECT, TENANT, "files", "");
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
            inv.<Collection<UUID>>getArgument(1).forEach(id -> {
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
        when(jobService.submit(any(), any(), any(), any(), any(), any())).thenAnswer(inv -> {
            JobService.JobTask task = inv.getArgument(5);
            if (deferJobs) {
                deferred.add(task);
            } else {
                runJob(task);
            }
            return Job.pending(UUID.randomUUID(), TENANT, PROJECT, inv.getArgument(2), inv.getArgument(3),
                    null, Instant.now());
        });
    }

    private void runJob(JobService.JobTask task) {
        try {
            jobResults.add(task.run(ProgressReporter.NOOP));
        } catch (Exception e) {
            jobFailures.add(e);
        }
    }

    private Job upload() {
        return service().uploadVersion(caller, PROJECT, REPOSITORY, DATASET,
                "paper_id,author_id\n1,R-1\n".getBytes(), "text/csv", "acm_v2.csv");
    }

    @Test
    @DisplayName("a version that breaks a mapping is held: never attached, saved for review, and the job SUCCEEDS saying held=true — nothing failed, a decision waits")
    void aBreakingVersionIsHeld() {
        given(uploads(), DatasetStatus.READY);
        bootstrapping.driftCheck = breaking();

        upload();

        assertThat(stored.get(DATASET).snapshotId())
                .describedAs("queries keep reading the copy the active schema was compiled against")
                .isEqualTo(CURRENT);
        assertThat(stored.get(DATASET).bootstrapStatus()).isEqualTo(DatasetStatus.DRIFTED);
        assertThat(pending.byDataset.get(DATASET)).isNotNull();
        assertThat(pending.byDataset.get(DATASET).snapshotId()).isEqualTo(lake.completedSnapshotId);
        assertThat(pending.byDataset.get(DATASET).filename()).isEqualTo("acm_v2.csv");
        assertThat(bootstrapping.of("bootstrap")).describedAs("nothing is bootstrapped").isEmpty();
        assertThat(jobFailures).describedAs("a held version is not a failed job").isEmpty();
        assertThat(jobResults).singleElement().satisfies(result -> {
            assertThat(result).containsEntry(DatasetVersionService.HELD_KEY, "true")
                    .containsEntry("applied", "false")
                    .containsEntry("driftVerdict", "BREAKING");
            assertThat(result.get("driftSummary")).contains("author_ref");
        });
    }

    @Test
    @DisplayName("a clean version whose bootstrap fails keeps the version held earlier — it is released only once its successor is live")
    void aFailedSuccessorKeepsTheHeldVersion() {
        given(uploads(), DatasetStatus.DRIFTED);
        pending.save(CTX, new PendingDatasetVersion(DATASET, TENANT, "snap-v2", "acm_v2.csv", Instant.now(), null));
        bootstrapping.bootstrap = OperatorResult.failure("BOOTSTRAP_FAILED", "two primitive arrays");

        upload();

        assertThat(jobFailures).hasSize(1);
        assertThat(pending.byDataset.get(DATASET)).describedAs("v2 still waits for its review")
                .isNotNull()
                .satisfies(v -> assertThat(v.snapshotId()).isEqualTo("snap-v2"));
        assertThat(stored.get(DATASET).snapshotId()).isEqualTo(CURRENT);
        assertThat(stored.get(DATASET).bootstrapStatus())
                .describedAs("SCHEMA DRIFT with something to review, not with nothing held")
                .isEqualTo(DatasetStatus.DRIFTED);
    }

    @Test
    @DisplayName("the copy put back after a failed version keeps the age it had: its bytes are not new")
    void aRestoredCopyKeepsItsAge() {
        given(uploads(), DatasetStatus.READY);
        bootstrapping.bootstrap = OperatorResult.failure("BOOTSTRAP_FAILED", "two primitive arrays");

        upload();

        assertThat(stored.get(DATASET).snapshotId()).isEqualTo(CURRENT);
        assertThat(takenAt.get(DATASET)).isEqualTo(CURRENT_TAKEN);
    }

    @Test
    @DisplayName("a failure after the graph was written restores nothing: the new graph describes the new bytes")
    void aFailureAfterTheGraphWasWrittenRestoresNothing() {
        given(uploads(), DatasetStatus.READY);
        doThrow(new IllegalStateException("connection reset")).when(models).reseedUneditedWrappers(any(), any());

        upload();

        assertThat(jobFailures).singleElement().isInstanceOf(IllegalStateException.class);
        assertThat(stored.get(DATASET).snapshotId())
                .describedAs("the old bytes under the new graph would be the mismatch REFRESH_DRIFT-1 removed")
                .isEqualTo(lake.completedSnapshotId);
    }

    @Test
    @DisplayName("an apply whose post-write step fails still releases the held version: its bytes are live, and a held row over them had no review to reach it (C3 review)")
    void anApplyFailingAfterTheGraphWasWrittenReleasesTheHeldVersion() {
        given(uploads(), DatasetStatus.DRIFTED);
        pending.save(CTX, new PendingDatasetVersion(DATASET, TENANT, "snap-held", "acm_v2.csv", Instant.now(), null));
        doThrow(new IllegalStateException("connection reset")).when(models).reseedUneditedWrappers(any(), any());

        service().applyPendingVersion(caller, PROJECT, REPOSITORY, DATASET);

        assertThat(jobFailures).singleElement().isInstanceOf(IllegalStateException.class);
        assertThat(stored.get(DATASET).snapshotId()).isEqualTo("snap-held");
        assertThat(pending.byDataset).describedAs("the version is live; nothing is held").doesNotContainKey(DATASET);
        assertThat(stored.get(DATASET).bootstrapStatus()).isEqualTo(DatasetStatus.READY);
    }

    @Test
    @DisplayName("an upload whose post-write step fails still releases the version it superseded (C3 review)")
    void anUploadFailingAfterTheGraphWasWrittenReleasesTheSupersededVersion() {
        given(uploads(), DatasetStatus.DRIFTED);
        pending.save(CTX, new PendingDatasetVersion(DATASET, TENANT, "snap-older", "old.csv", Instant.now(), null));
        doThrow(new IllegalStateException("connection reset")).when(models).reseedUneditedWrappers(any(), any());

        upload();

        assertThat(jobFailures).singleElement().isInstanceOf(IllegalStateException.class);
        assertThat(stored.get(DATASET).snapshotId()).isEqualTo(lake.completedSnapshotId);
        assertThat(pending.byDataset).doesNotContainKey(DATASET);
    }

    @Test
    @DisplayName("a version the bootstrap's own gate withholds after a clean check is held, and the current copy put back")
    void aVersionWithheldByTheBootstrapGateIsHeld() {
        given(uploads(), DatasetStatus.READY);
        bootstrapping.bootstrap = OperatorResult.success(Map.of("applied", "false", "driftVerdict", "BREAKING",
                "driftSummary", "1 change(s): [BREAKING] column 'year' removed"));

        upload();

        assertThat(jobFailures).isEmpty();
        assertThat(stored.get(DATASET).snapshotId()).isEqualTo(CURRENT);
        assertThat(stored.get(DATASET).bootstrapStatus()).isEqualTo(DatasetStatus.DRIFTED);
        assertThat(pending.byDataset.get(DATASET)).isNotNull()
                .satisfies(v -> assertThat(v.snapshotId()).isEqualTo(lake.completedSnapshotId));
        assertThat(jobResults).singleElement()
                .satisfies(r -> assertThat(r).containsEntry(DatasetVersionService.HELD_KEY, "true"));
    }

    @Test
    @DisplayName("a second new version while one is being checked is refused before a byte is uploaded — DATASET_BUSY; the dataset is free again once the job ends")
    void oneVersionJobAtATime() {
        given(uploads(), DatasetStatus.READY);
        deferJobs = true;
        upload();
        String firstUpload = lake.completedSnapshotId;

        lake.uploadedBytes = null;
        assertThatThrownBy(this::upload).isInstanceOfSatisfying(ConflictException.class, e -> {
            assertThat(e.errorCode()).isEqualTo(DatasetVersionService.DATASET_BUSY);
            assertThat(e.getMessage()).contains("already being checked, applied or discarded");
        });
        assertThat(lake.uploadedBytes).describedAs("nothing was uploaded").isNull();

        deferJobs = false;
        runJob(deferred.remove(0));
        assertThat(stored.get(DATASET).snapshotId()).isEqualTo(firstUpload);
        upload();
        assertThat(jobFailures).isEmpty();
    }

    @Test
    @DisplayName("apply and discard are refused while a version job runs on the dataset — DATASET_BUSY")
    void applyAndDiscardWaitForARunningVersionJob() {
        given(uploads(), DatasetStatus.DRIFTED);
        pending.save(CTX, new PendingDatasetVersion(DATASET, TENANT, "snap-held", "acm_v2.csv", Instant.now(), null));
        deferJobs = true;
        DatasetVersionService service = service();
        service.applyPendingVersion(caller, PROJECT, REPOSITORY, DATASET);

        assertThatThrownBy(() -> service.applyPendingVersion(caller, PROJECT, REPOSITORY, DATASET))
                .isInstanceOfSatisfying(ConflictException.class,
                        e -> assertThat(e.errorCode()).isEqualTo(DatasetVersionService.DATASET_BUSY));
        assertThatThrownBy(() -> service.discardPendingVersion(caller, PROJECT, REPOSITORY, DATASET))
                .isInstanceOfSatisfying(ConflictException.class,
                        e -> assertThat(e.errorCode()).isEqualTo(DatasetVersionService.DATASET_BUSY));
        assertThat(pending.byDataset).describedAs("nothing was discarded").containsKey(DATASET);
        assertThatThrownBy(() -> service.uploadVersion(caller, PROJECT, REPOSITORY, DATASET,
                "a\n1\n".getBytes(), "text/csv", "v3.csv"))
                .isInstanceOfSatisfying(ConflictException.class,
                        e -> assertThat(e.errorCode()).isEqualTo(DatasetVersionService.DATASET_BUSY));
    }

    @Test
    @DisplayName("an upload that fails before its job starts releases the dataset")
    void aFailedUploadReleasesTheDataset() {
        given(uploads(), DatasetStatus.READY);
        doThrow(new IllegalStateException("executor rejected"))
                .doAnswer(inv -> {
                    runJob(inv.getArgument(5));
                    return Job.pending(UUID.randomUUID(), TENANT, PROJECT, "dataset:version", Map.of(),
                            null, Instant.now());
                })
                .when(jobService).submit(any(), any(), any(), any(), any(), any());

        assertThatThrownBy(this::upload).isInstanceOf(IllegalStateException.class)
                .hasMessage("executor rejected");
        upload();
        assertThat(jobFailures).isEmpty();
        assertThat(stored.get(DATASET).snapshotId()).isEqualTo(lake.completedSnapshotId);
    }

    @Test
    @DisplayName("the check reads the NEW bytes (candidateSnapshotId) with the uploaded file's name as the format hint")
    void theCheckReadsTheNewBytes() {
        given(uploads(), DatasetStatus.READY);

        upload();

        OperatorRequest check = bootstrapping.of("drift-check").get(0);
        assertThat(check.parameters()).containsEntry("candidateSnapshotId", lake.completedSnapshotId)
                .containsEntry("filenameHint", "acm_v2.csv")
                .containsEntry("datasetId", DATASET.toString());
    }

    @Test
    @DisplayName("a version that breaks nothing is attached and bootstrapped, and supersedes a version held earlier")
    void aCleanVersionIsApplied() {
        given(uploads(), DatasetStatus.READY);
        pending.save(CTX, new PendingDatasetVersion(DATASET, TENANT, "snap-older", "old.csv", Instant.now(), null));

        upload();

        assertThat(jobFailures).isEmpty();
        assertThat(stored.get(DATASET).snapshotId()).isEqualTo(lake.completedSnapshotId);
        assertThat(stored.get(DATASET).bootstrapStatus()).isEqualTo(DatasetStatus.READY);
        assertThat(bootstrapping.of("bootstrap")).singleElement()
                .satisfies(r -> assertThat(r.parameters()).doesNotContainKey("force"));
        assertThat(pending.byDataset).doesNotContainKey(DATASET);
    }

    @Test
    @DisplayName("a dataset read live is refused before a byte is uploaded — DATASET_READ_LIVE")
    void aLiveDatasetIsRefused() {
        given(new RelationalDatabaseRepository(REPOSITORY, PROJECT, TENANT, "pg", "", "POSTGRESQL",
                "db", 5432, "d", "u", "p", "public", true), DatasetStatus.READY);
        stored.put(DATASET, new Dataset(DATASET, REPOSITORY, "orders", "", null, List.of(), null, DatasetStatus.READY));

        assertThatThrownBy(this::upload).isInstanceOfSatisfying(ConflictException.class,
                e -> assertThat(e.errorCode()).isEqualTo(DatasetVersionService.DATASET_READ_LIVE));
        assertThat(lake.uploadedBytes).isNull();
    }

    @Test
    @DisplayName("a dataset refreshed from an upstream is refused — a file would be overwritten by the next refresh")
    void aDatasetWithAnUpstreamIsRefused() {
        given(uploads(), DatasetStatus.READY);
        refreshes.save(CTX, DatasetRefresh.manual(DATASET, TENANT, REPOSITORY, PROJECT, UUID.randomUUID(), "orders"));

        assertThatThrownBy(this::upload).isInstanceOfSatisfying(ConflictException.class,
                e -> assertThat(e.errorCode()).isEqualTo(DatasetVersionService.DATASET_HAS_UPSTREAM));
        assertThat(lake.uploadedBytes).isNull();
    }

    @Test
    @DisplayName("a dataset still bootstrapping is refused — DATASET_BUSY")
    void aBusyDatasetIsRefused() {
        given(uploads(), DatasetStatus.PENDING);

        assertThatThrownBy(this::upload).isInstanceOfSatisfying(ConflictException.class,
                e -> assertThat(e.errorCode()).isEqualTo(DatasetVersionService.DATASET_BUSY));
    }

    @Test
    @DisplayName("applying a held version attaches it, bootstraps it with the gate overridden, and releases it")
    void applyingAHeldVersion() {
        given(uploads(), DatasetStatus.DRIFTED);
        pending.save(CTX, new PendingDatasetVersion(DATASET, TENANT, "snap-held", "acm_v2.csv", Instant.now(), null));

        service().applyPendingVersion(caller, PROJECT, REPOSITORY, DATASET);

        assertThat(jobFailures).isEmpty();
        assertThat(stored.get(DATASET).snapshotId()).isEqualTo("snap-held");
        assertThat(stored.get(DATASET).bootstrapStatus()).isEqualTo(DatasetStatus.READY);
        assertThat(bootstrapping.of("bootstrap")).singleElement()
                .satisfies(r -> assertThat(r.parameters()).containsEntry("force", "true")
                        .containsEntry("filenameHint", "acm_v2.csv"));
        assertThat(pending.byDataset).doesNotContainKey(DATASET);
    }

    @Test
    @DisplayName("an apply whose bootstrap fails puts the current copy back and keeps the version held")
    void aFailedApplyRestoresTheCurrentCopy() {
        given(uploads(), DatasetStatus.DRIFTED);
        pending.save(CTX, new PendingDatasetVersion(DATASET, TENANT, "snap-held", "acm_v2.csv", Instant.now(), null));
        bootstrapping.bootstrap = OperatorResult.failure("BOOTSTRAP_FAILED", "unreadable");

        service().applyPendingVersion(caller, PROJECT, REPOSITORY, DATASET);

        assertThat(jobFailures).hasSize(1);
        assertThat(stored.get(DATASET).snapshotId()).isEqualTo(CURRENT);
        assertThat(stored.get(DATASET).bootstrapStatus()).isEqualTo(DatasetStatus.DRIFTED);
        assertThat(pending.byDataset).containsKey(DATASET);
    }

    @Test
    @DisplayName("discarding a held version releases it and the dataset reads READY again")
    void discardingAHeldVersion() {
        given(uploads(), DatasetStatus.DRIFTED);
        pending.save(CTX, new PendingDatasetVersion(DATASET, TENANT, "snap-held", null, Instant.now(), null));

        service().discardPendingVersion(caller, PROJECT, REPOSITORY, DATASET);

        assertThat(pending.byDataset).doesNotContainKey(DATASET);
        assertThat(stored.get(DATASET).bootstrapStatus()).isEqualTo(DatasetStatus.READY);
        assertThat(stored.get(DATASET).snapshotId()).isEqualTo(CURRENT);
    }

    @Test
    @DisplayName("an apply arriving while a discard deletes the held version is refused — DATASET_BUSY — so what the discard answered for is what happened (C3 review)")
    void aDiscardHoldsTheDatasetAgainstAnApply() {
        given(uploads(), DatasetStatus.DRIFTED);
        pending.save(CTX, new PendingDatasetVersion(DATASET, TENANT, "snap-held", "acm_v2.csv", Instant.now(), null));
        DatasetVersionService service = service();
        List<Throwable> racingApply = new ArrayList<>();
        pending.duringDelete = () -> {
            try {
                service.applyPendingVersion(caller, PROJECT, REPOSITORY, DATASET);
            } catch (RuntimeException e) {
                racingApply.add(e);
            }
        };

        service.discardPendingVersion(caller, PROJECT, REPOSITORY, DATASET);

        assertThat(racingApply).singleElement().isInstanceOfSatisfying(ConflictException.class,
                e -> assertThat(e.errorCode()).isEqualTo(DatasetVersionService.DATASET_BUSY));
        assertThat(bootstrapping.of("bootstrap")).describedAs("nothing was applied").isEmpty();
        assertThat(stored.get(DATASET).snapshotId()).isEqualTo(CURRENT);
        assertThat(pending.byDataset).doesNotContainKey(DATASET);

        pending.duringDelete = () -> { };
        pending.save(CTX, new PendingDatasetVersion(DATASET, TENANT, "snap-v3", "acm_v3.csv", Instant.now(), null));
        service.applyPendingVersion(caller, PROJECT, REPOSITORY, DATASET);
        assertThat(stored.get(DATASET).snapshotId()).describedAs("the discard released the dataset").isEqualTo("snap-v3");
    }

    @Test
    @DisplayName("a discard landing right after an apply read the held row is refused — DATASET_BUSY — so a version the discard answered for never goes live (C3 review 3)")
    void aDiscardRightAfterAnApplyReadTheHeldRowIsRefused() {
        given(uploads(), DatasetStatus.DRIFTED);
        pending.save(CTX, new PendingDatasetVersion(DATASET, TENANT, "snap-held", "acm_v2.csv", Instant.now(), null));
        DatasetVersionService service = service();
        List<Throwable> racingDiscard = new ArrayList<>();
        pending.afterFind = () -> {
            try {
                service.discardPendingVersion(caller, PROJECT, REPOSITORY, DATASET);
            } catch (RuntimeException e) {
                racingDiscard.add(e);
            }
        };

        service.applyPendingVersion(caller, PROJECT, REPOSITORY, DATASET);

        // Exactly one of the two happened. Read before the claim, the apply attached a version the
        // discard had already answered "discarded" for.
        assertThat(racingDiscard).singleElement().isInstanceOfSatisfying(ConflictException.class,
                e -> assertThat(e.errorCode()).isEqualTo(DatasetVersionService.DATASET_BUSY));
        assertThat(stored.get(DATASET).snapshotId()).isEqualTo("snap-held");
        assertThat(pending.byDataset).doesNotContainKey(DATASET);
    }

    @Test
    @DisplayName("an apply after a discard finished finds nothing held and attaches nothing — NO_PENDING_VERSION (C3 review 3)")
    void anApplyAfterADiscardAttachesNothing() {
        given(uploads(), DatasetStatus.DRIFTED);
        pending.save(CTX, new PendingDatasetVersion(DATASET, TENANT, "snap-held", "acm_v2.csv", Instant.now(), null));
        DatasetVersionService service = service();

        service.discardPendingVersion(caller, PROJECT, REPOSITORY, DATASET);

        assertThatThrownBy(() -> service.applyPendingVersion(caller, PROJECT, REPOSITORY, DATASET))
                .isInstanceOfSatisfying(ConflictException.class,
                        e -> assertThat(e.errorCode()).isEqualTo(DatasetVersionService.NO_PENDING_VERSION));
        assertThat(bootstrapping.of("bootstrap")).isEmpty();
        assertThat(stored.get(DATASET).snapshotId()).isEqualTo(CURRENT);
        // And the claim the refused apply took is not left behind.
        pending.save(CTX, new PendingDatasetVersion(DATASET, TENANT, "snap-v3", "acm_v3.csv", Instant.now(), null));
        service.applyPendingVersion(caller, PROJECT, REPOSITORY, DATASET);
        assertThat(stored.get(DATASET).snapshotId()).isEqualTo("snap-v3");
    }

    @Test
    @DisplayName("an apply releases the held row for the bytes it applied only: a different version held meanwhile is kept (C3 review 3)")
    void anApplyDoesNotReleaseADifferentHeldVersion() {
        given(uploads(), DatasetStatus.DRIFTED);
        pending.save(CTX, new PendingDatasetVersion(DATASET, TENANT, "snap-held", "acm_v2.csv", Instant.now(), null));
        // A different version is held while the apply's bootstrap runs, before the operator's write
        // releases the row the apply was for.
        bootstrapping.onBootstrap = () -> pending.save(CTX,
                new PendingDatasetVersion(DATASET, TENANT, "snap-other", "other.csv", Instant.now(), null));

        service().applyPendingVersion(caller, PROJECT, REPOSITORY, DATASET);

        assertThat(stored.get(DATASET).snapshotId()).isEqualTo("snap-held");
        assertThat(pending.byDataset.get(DATASET)).describedAs("the version held meanwhile is not lost with the one applied")
                .isNotNull().satisfies(v -> assertThat(v.snapshotId()).isEqualTo("snap-other"));
    }

    @Test
    @DisplayName("an imported table of a federated repository is refused for its upstream, not as having no copy (C3 review)")
    void anImportedTableOfALiveRepositoryIsRefusedForItsUpstream() {
        given(new RelationalDatabaseRepository(REPOSITORY, PROJECT, TENANT, "pg", "", "POSTGRESQL",
                "db", 5432, "d", "u", "p", "public", true), DatasetStatus.READY);
        stored.put(DATASET, new Dataset(DATASET, REPOSITORY, "orders", "", CURRENT, List.of(), null, DatasetStatus.READY));
        refreshes.save(CTX, DatasetRefresh.manual(DATASET, TENANT, REPOSITORY, PROJECT, UUID.randomUUID(), "orders"));

        assertThatThrownBy(this::upload).isInstanceOfSatisfying(ConflictException.class, e -> {
            assertThat(e.errorCode()).isEqualTo(DatasetVersionService.DATASET_HAS_UPSTREAM);
            assertThat(e.getMessage()).doesNotContain("no copy");
        });
        assertThat(lake.uploadedBytes).isNull();
    }

    @Test
    @DisplayName("a dataset read live that has a copy is refused without claiming it has none")
    void aLiveDatasetWithACopyIsRefusedTruthfully() {
        given(new RelationalDatabaseRepository(REPOSITORY, PROJECT, TENANT, "pg", "", "POSTGRESQL",
                "db", 5432, "d", "u", "p", "public", true), DatasetStatus.READY);
        stored.put(DATASET, new Dataset(DATASET, REPOSITORY, "orders", "", CURRENT, List.of(), null, DatasetStatus.READY));

        assertThatThrownBy(this::upload).isInstanceOfSatisfying(ConflictException.class, e -> {
            assertThat(e.errorCode()).isEqualTo(DatasetVersionService.DATASET_READ_LIVE);
            assertThat(e.getMessage()).doesNotContain("no copy").contains("read live");
        });
    }

    @Test
    @DisplayName("apply or discard with nothing held is refused — NO_PENDING_VERSION")
    void nothingHeldIsRefused() {
        given(uploads(), DatasetStatus.READY);

        assertThatThrownBy(() -> service().applyPendingVersion(caller, PROJECT, REPOSITORY, DATASET))
                .isInstanceOfSatisfying(ConflictException.class,
                        e -> assertThat(e.errorCode()).isEqualTo(DatasetVersionService.NO_PENDING_VERSION));
        assertThatThrownBy(() -> service().discardPendingVersion(caller, PROJECT, REPOSITORY, DATASET))
                .isInstanceOf(ConflictException.class);
    }

    @Test
    @DisplayName("a dataset of another repository is not found through this one")
    void anotherRepositorysDatasetIsNotFound() {
        given(uploads(), DatasetStatus.READY);
        stored.put(DATASET, new Dataset(DATASET, UUID.randomUUID(), "acm", "", CURRENT, List.of(), null,
                DatasetStatus.READY));

        assertThatThrownBy(this::upload).isInstanceOf(ResourceNotFoundException.class);
    }
}
