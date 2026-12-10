package edu.upc.dtak.aran.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.IntegrationModel;
import edu.upc.dtak.aran.core.domain.MappingKinds;
import edu.upc.dtak.aran.core.domain.ModelSource;
import edu.upc.dtak.aran.core.fake.InMemoryIntegrationModelRepository;
import edu.upc.dtak.aran.core.fake.StubOperator;
import edu.upc.dtak.aran.core.operator.Operator;
import edu.upc.dtak.aran.core.operator.OperatorOrchestrator;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.operator.ProgressReporter;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.apache.jena.rdf.model.ModelFactory;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * UI audit J4-F16: a rebuild with seven sources ran for minutes as "model:compile — waiting for
 * the first stage…", because the job body never reported one. The compile paths now report their
 * real phase boundaries through the job's {@link ProgressReporter}, in order.
 */
@DisplayName("Rebuild and incremental add report their stages (J4-F16)")
class IntegrationJobStagesTest {

    private final TenantContext tenant = new TenantContext(UUID.randomUUID().toString());
    private final UUID projectId = UUID.randomUUID();
    private final UUID actor = UUID.randomUUID();

    private final InMemoryIntegrationModelRepository repo = new InMemoryIntegrationModelRepository();
    private final SchemaVersionServiceRollbackTest.InMemoryGraphVersionPort port =
            new SchemaVersionServiceRollbackTest.InMemoryGraphVersionPort(tenant);
    private final SchemaVersionServiceRollbackTest.InMemoryNamedGraphStore store =
            new SchemaVersionServiceRollbackTest.InMemoryNamedGraphStore(port);

    /** Records each stage, in order. */
    private static class RecordingProgress implements ProgressReporter {
        final List<String> stages = new ArrayList<>();

        @Override public void stage(String stage) { stages.add(stage); }

        @Override public void percent(int percent) { }
    }

    /** Writes a draft (rebuild or incremental) and applies nothing — only the stages matter here. */
    private Operator stubOperator() {
        return StubOperator.of("schema-integration",
                req -> StubOperator.draftWritten(store, tenant, req, ModelFactory.createDefaultModel()));
    }

    private IntegrationModelService service() {
        return new IntegrationModelService(repo, store,
                new OperatorOrchestrator(List.of(stubOperator())), new ObjectMapper(),
                mock(DatasetRepository.class), mock(DataProductService.class));
    }

    private void enrol(IntegrationModel model, UUID datasetId, String classIri) {
        repo.addSource(tenant, new ModelSource(UUID.randomUUID(), UUID.fromString(tenant.value()),
                model.id(), datasetId, classIri, null, null, null, false));
    }

    @Test
    @DisplayName("a rebuild reports re-verify, integrate and profile, in that order")
    void rebuildReportsItsStages() {
        IntegrationModel model = repo.getOrCreate(tenant, projectId);
        enrol(model, UUID.randomUUID(), "http://a/Person");
        enrol(model, UUID.randomUUID(), "http://b/Worker");
        RecordingProgress progress = new RecordingProgress();

        service().rebuildToDraft(tenant, projectId, actor, progress);

        assertThat(progress.stages).containsExactly(
                "re-verifying wrappers of 2 source class(es)",
                "integrating 2 dataset(s) into a draft schema",
                "profiling wrapper output of the draft");
    }

    @Test
    @DisplayName("an incremental add reports integrate and profile")
    void incrementalReportsItsStages() {
        IntegrationModelService service = service();
        IntegrationModel model = repo.getOrCreate(tenant, projectId);
        enrol(model, UUID.randomUUID(), "http://a/Person");
        service.addMapping(tenant, projectId, MappingKinds.CLASS,
                "http://a/Person", "http://a/Person", "Person", actor, null);
        Map<String, String> rebuild = service.rebuildToDraft(tenant, projectId, actor);
        service.promoteRun(tenant, projectId, UUID.fromString(rebuild.get("integrationRunId")), actor);

        UUID datasetB = UUID.randomUUID();
        enrol(model, datasetB, "http://b/Worker");
        RecordingProgress progress = new RecordingProgress();

        service.incrementalIntegrateToDraft(tenant, projectId, datasetB, actor, progress);

        assertThat(progress.stages).containsExactly(
                "integrating the new source onto the promoted baseline",
                "profiling wrapper output of the draft");
    }

    @Test
    @DisplayName("a rebuild whose job was ended past its deadline does not offer its draft")
    void rebuildEndedPastTheDeadlineOffersNoDraft() {
        IntegrationModel model = repo.getOrCreate(tenant, projectId);
        enrol(model, UUID.randomUUID(), "http://a/Person");
        RecordingProgress ended = new RecordingProgress() {
            @Override public void requireLive() {
                throw new JobFailureException(JobService.TIMEOUT_CODE, "The job ran longer than the limit.");
            }
        };

        org.assertj.core.api.Assertions.assertThatThrownBy(
                        () -> service().rebuildToDraft(tenant, projectId, actor, ended))
                .isInstanceOf(JobFailureException.class);

        assertThat(repo.latestDraftRun(tenant, model.id())).as("no draft is recorded for promotion").isEmpty();
        assertThat(ended.stages).doesNotContain("profiling wrapper output of the draft");
    }

    /** A store that, like a socket on an interrupted virtual thread, refuses to write while the interrupt is set. */
    private static final class InterruptSensitiveRepository extends InMemoryIntegrationModelRepository {
        final List<UUID> started = new ArrayList<>();

        @Override
        public synchronized edu.upc.dtak.aran.core.domain.IntegrationRun startRun(TenantContext tenant, UUID modelId,
                edu.upc.dtak.aran.core.domain.IntegrationRunMode mode, UUID baseVersionId, UUID datasetId,
                Long modelRebuildSeq) {
            edu.upc.dtak.aran.core.domain.IntegrationRun run =
                    super.startRun(tenant, modelId, mode, baseVersionId, datasetId, modelRebuildSeq);
            started.add(run.id());
            return run;
        }

        @Override
        public synchronized void markRunFailed(TenantContext tenant, UUID runId, String code, String message) {
            if (Thread.currentThread().isInterrupted()) {
                throw new IllegalStateException("Closed by interrupt");
            }
            super.markRunFailed(tenant, runId, code, message);
        }
    }

    /**
     * Runs a rebuild as a job whose operator comes back only after the deadline sweep has ended
     * the job and interrupted its thread, as a native call that ignores the interrupt does.
     */
    private edu.upc.dtak.aran.core.domain.IntegrationRun rebuildEndedWhileTheOperatorRan(
            java.util.function.Function<OperatorRequest, OperatorResult> operatorReturns) {
        InterruptSensitiveRepository runs = new InterruptSensitiveRepository();
        java.util.concurrent.atomic.AtomicReference<java.time.Instant> now =
                new java.util.concurrent.atomic.AtomicReference<>(java.time.Instant.parse("2026-12-09T10:00:00Z"));
        java.time.Clock clock = new java.time.Clock() {
            @Override public java.time.ZoneId getZone() { return java.time.ZoneOffset.UTC; }
            @Override public java.time.Clock withZone(java.time.ZoneId zone) { return this; }
            @Override public java.time.Instant instant() { return now.get(); }
        };
        JobService jobs = new JobService(new edu.upc.dtak.aran.core.fake.InMemoryJobRepository(), Runnable::run,
                (jobId, snapshot) -> { }, clock, java.time.Duration.ofHours(2));
        Operator hung = StubOperator.of("schema-integration", req -> {
            now.set(now.get().plus(java.time.Duration.ofHours(3)));
            assertThat(jobs.endOverdue()).isEqualTo(1);
            return operatorReturns.apply(req);
        });
        IntegrationModelService service = new IntegrationModelService(runs, store,
                new OperatorOrchestrator(List.of(hung)), new ObjectMapper(),
                mock(DatasetRepository.class), mock(DataProductService.class));
        IntegrationModel model = runs.getOrCreate(tenant, projectId);
        runs.addSource(tenant, new ModelSource(UUID.randomUUID(), UUID.fromString(tenant.value()),
                model.id(), UUID.randomUUID(), "http://a/Person", null, null, null, false));

        jobs.submit(tenant, projectId, "model:compile", Map.of(), actor,
                progress -> service.rebuildToDraft(tenant, projectId, actor, progress));

        return runs.findRun(tenant, runs.started.getFirst()).orElseThrow();
    }

    @Test
    @DisplayName("a rebuild that finishes after its job was ended fails its run, though the thread was interrupted")
    void lateRebuildFailsItsRun() {
        edu.upc.dtak.aran.core.domain.IntegrationRun run = rebuildEndedWhileTheOperatorRan(
                req -> StubOperator.draftWritten(store, tenant, req, ModelFactory.createDefaultModel()));

        assertThat(run.status()).isEqualTo(edu.upc.dtak.aran.core.domain.IntegrationRunStatus.FAILED);
        assertThat(run.errorCode()).isEqualTo(JobService.TIMEOUT_CODE);
    }

    @Test
    @DisplayName("a rebuild whose operator fails after its job was ended fails its run with the timeout")
    void lateFailedRebuildFailsItsRun() {
        edu.upc.dtak.aran.core.domain.IntegrationRun run = rebuildEndedWhileTheOperatorRan(
                req -> OperatorResult.failure("COMPILE_FAILED", "Closed by interrupt"));

        assertThat(run.status()).isEqualTo(edu.upc.dtak.aran.core.domain.IntegrationRunStatus.FAILED);
        assertThat(run.errorCode()).isEqualTo(JobService.TIMEOUT_CODE);
    }
}
