package edu.upc.dtak.aran.core.service;

import edu.upc.dtak.aran.core.domain.Job;
import edu.upc.dtak.aran.core.domain.JobStatus;
import edu.upc.dtak.aran.core.fake.InMemoryJobRepository;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import edu.upc.dtak.aran.core.tenant.TenantContextHolder;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Executor;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * {@link JobService} against an in-memory repository and a direct executor, so
 * the task runs inline and every assertion is about state that was actually
 * persisted rather than about timing.
 */
@DisplayName("JobService")
class JobServiceTest {

    /** Runs the task on the calling thread — no scheduling, no sleeps in tests. */
    private static final Executor DIRECT = Runnable::run;

    private static final UUID TENANT_ID = UUID.randomUUID();
    private static final TenantContext TENANT = new TenantContext(TENANT_ID.toString());
    private static final UUID PROJECT = UUID.randomUUID();

    private InMemoryJobRepository jobs;
    private List<Job> published;
    private JobService service;

    @BeforeEach
    void setUp() {
        jobs = new InMemoryJobRepository();
        published = new ArrayList<>();
        service = new JobService(jobs, DIRECT, (jobId, snapshot) -> published.add(snapshot));
    }

    @Test
    @DisplayName("a successful task moves PENDING → RUNNING → SUCCEEDED and stores its result")
    void success_path() {
        Job submitted = service.submit(TENANT, PROJECT, "test:ok", Map.of("k", "v"), null,
                progress -> Map.of("rows", "42"));

        assertThat(jobs.statusHistory(submitted.id()))
                .containsExactly(JobStatus.PENDING, JobStatus.RUNNING, JobStatus.SUCCEEDED);

        Job finished = jobs.findById(TENANT, submitted.id()).orElseThrow();
        assertThat(finished.status()).isEqualTo(JobStatus.SUCCEEDED);
        assertThat(finished.resultJson()).isEqualTo("{\"rows\":\"42\"}");
        assertThat(finished.parameters()).containsEntry("k", "v");
        assertThat(finished.startedAt()).isNotNull();
        assertThat(finished.finishedAt()).isNotNull();
        assertThat(finished.errorCode()).isNull();
    }

    @Test
    @DisplayName("every state transition is published")
    void publishes_every_transition() {
        Job submitted = service.submit(TENANT, PROJECT, "test:ok", Map.of(), null,
                progress -> Map.of());

        assertThat(published)
                .allMatch(j -> j.id().equals(submitted.id()))
                .extracting(Job::status)
                .containsExactly(JobStatus.PENDING, JobStatus.RUNNING, JobStatus.SUCCEEDED);
    }

    @Test
    @DisplayName("progress stages persist as the task reports them")
    void progress_persists() {
        Job submitted = service.submit(TENANT, PROJECT, "test:staged", Map.of(), null, progress -> {
            progress.stage("downloading snapshot");
            progress.percent(50);
            progress.stage("done");
            return Map.of();
        });

        assertThat(jobs.stageHistory(submitted.id()))
                .containsSubsequence("downloading snapshot", "done");

        Job finished = jobs.findById(TENANT, submitted.id()).orElseThrow();
        assertThat(finished.progressStage()).isEqualTo("done");
        assertThat(finished.progressPercent()).isEqualTo(50);
    }

    @Test
    @DisplayName("an unanticipated exception FAILS the job with the generic code and sentence, never its own text")
    void failure_path() {
        Job submitted = service.submit(TENANT, PROJECT, "test:boom", Map.of(), null, progress -> {
            progress.stage("about to fail");
            throw new IllegalStateException("/var/lib/aran/tmp/q-7.parquet is unreadable");
        });

        Job finished = jobs.findById(TENANT, submitted.id()).orElseThrow();
        assertThat(finished.status()).isEqualTo(JobStatus.FAILED);
        assertThat(finished.errorCode()).isEqualTo(UserFacingError.GENERIC_CODE);
        assertThat(finished.errorMessage())
                .startsWith("The operation failed on the server.")
                .doesNotContain("/var/lib", "IllegalStateException");
        assertThat(finished.progressStage()).isEqualTo("about to fail");
        assertThat(finished.finishedAt()).isNotNull();
        assertThat(finished.resultJson()).isNull();
    }

    @Test
    @DisplayName("a job with no request behind it gives its own id as the reference, and leaves no id behind")
    void reference_without_a_request() {
        org.slf4j.MDC.remove(edu.upc.dtak.aran.core.util.RequestTrace.CORRELATION_ID_KEY);
        List<String> during = new ArrayList<>();
        Job submitted = service.submit(TENANT, PROJECT, "dataset:refresh", Map.of(), null, progress -> {
            during.add(edu.upc.dtak.aran.core.util.RequestTrace.correlationId());
            throw new IllegalStateException("unplanned");
        });

        Job finished = jobs.findById(TENANT, submitted.id()).orElseThrow();
        assertThat(finished.errorMessage()).endsWith("give your administrator this reference: " + submitted.id() + ".");
        assertThat(during).as("the lake and the sidecar log the same reference").containsExactly(submitted.id().toString());
        assertThat(edu.upc.dtak.aran.core.util.RequestTrace.correlationId()).isNull();
    }

    @Test
    @DisplayName("a job submitted from a request keeps that request's reference")
    void reference_of_the_request() {
        org.slf4j.MDC.put(edu.upc.dtak.aran.core.util.RequestTrace.CORRELATION_ID_KEY, "corr-7");
        try {
            Job submitted = service.submit(TENANT, PROJECT, "test:boom", Map.of(), null, progress -> {
                throw new IllegalStateException("unplanned");
            });

            assertThat(jobs.findById(TENANT, submitted.id()).orElseThrow().errorMessage()).endsWith("corr-7.");
            assertThat(edu.upc.dtak.aran.core.util.RequestTrace.correlationId()).isEqualTo("corr-7");
        } finally {
            org.slf4j.MDC.remove(edu.upc.dtak.aran.core.util.RequestTrace.CORRELATION_ID_KEY);
        }
    }

    @Test
    @DisplayName("a JobFailureException keeps its own error code on the row")
    void failure_keeps_coded_error() {
        Job submitted = service.submit(TENANT, PROJECT, "test:coded", Map.of(), null, progress -> {
            throw new JobFailureException("UNSUPPORTED_OPERATION", "no such operation 'frobnicate'");
        });

        Job finished = jobs.findById(TENANT, submitted.id()).orElseThrow();
        assertThat(finished.status()).isEqualTo(JobStatus.FAILED);
        assertThat(finished.errorCode()).isEqualTo("UNSUPPORTED_OPERATION");
        assertThat(finished.errorMessage()).isEqualTo("no such operation 'frobnicate'");
        assertThat(finished.resultJson()).as("no detail, nothing stored").isNull();
    }

    @Test
    @DisplayName("a JobFailureException's detail is stored beside its sentence, ids only, and the sentence is unchanged")
    void failure_keeps_its_detail() {
        String dataset = UUID.randomUUID().toString();
        Job submitted = service.submit(TENANT, PROJECT, "model:compile", Map.of(), null, progress -> {
            throw new JobFailureException("WRAPPER_STALE", "The wrapper reads a column that is gone.",
                    Map.of("datasetId", dataset, "classIri", "urn:x:Venue", "component", "LAKE"));
        });

        Job finished = jobs.findById(TENANT, submitted.id()).orElseThrow();
        assertThat(finished.errorCode()).isEqualTo("WRAPPER_STALE");
        assertThat(finished.errorMessage()).isEqualTo("The wrapper reads a column that is gone.");
        assertThat(finished.resultJson())
                .as("a key outside the detail's vocabulary is not stored")
                .contains("\"datasetId\":\"" + dataset + "\"", "\"classIri\":\"urn:x:Venue\"")
                .doesNotContain("component");
    }

    @Test
    @DisplayName("an IllegalArgumentException keeps its sentence as a refused parameter")
    void refusal_keeps_its_sentence() {
        Job submitted = service.submit(TENANT, PROJECT, "test:refused", Map.of(), null, progress -> {
            throw new IllegalArgumentException("A VIRTUAL product has no materialize step.");
        });

        Job finished = jobs.findById(TENANT, submitted.id()).orElseThrow();
        assertThat(finished.errorCode()).isEqualTo("INVALID_PARAMETER");
        assertThat(finished.errorMessage()).isEqualTo("A VIRTUAL product has no materialize step.");
    }

    @Test
    @DisplayName("a non-fatal Error FAILS the job instead of stranding it RUNNING, and does not propagate")
    void error_fails_the_job() {
        Job submitted = service.submit(TENANT, PROJECT, "test:error", Map.of(), null, progress -> {
            progress.stage("planning");
            throw new ExceptionInInitializerError("static init blew up");
        });

        Job finished = jobs.findById(TENANT, submitted.id()).orElseThrow();
        assertThat(finished.status()).isEqualTo(JobStatus.FAILED);
        assertThat(finished.errorCode()).isEqualTo(UserFacingError.GENERIC_CODE);
        assertThat(finished.errorMessage()).doesNotContain("static init blew up");
        assertThat(finished.progressStage()).isEqualTo("planning");
        assertThat(finished.finishedAt()).isNotNull();
    }

    @Test
    @DisplayName("an OutOfMemoryError FAILS the job and then propagates — a dying JVM is not swallowed")
    void oom_fails_the_job_and_propagates() {
        Throwable thrown = org.assertj.core.api.Assertions.catchThrowable(() ->
                service.submit(TENANT, PROJECT, "test:oom", Map.of(), null, progress -> {
                    throw new OutOfMemoryError("Java heap space");
                }));

        assertThat(thrown)
                .as("a VirtualMachineError is written to the row and then rethrown, never swallowed")
                .isInstanceOf(OutOfMemoryError.class);

        Job finished = jobs.findRecent(TENANT, List.of(PROJECT), 1).getFirst();
        assertThat(finished.status()).isEqualTo(JobStatus.FAILED);
        assertThat(finished.errorCode()).isEqualTo(UserFacingError.GENERIC_CODE);
        assertThat(finished.finishedAt()).isNotNull();
    }

    @Test
    @DisplayName("the task runs with the submitting tenant bound, not the ambient one")
    void rebinds_tenant_on_the_worker() {
        List<String> seen = new ArrayList<>();
        service.submit(TENANT, PROJECT, "test:tenant", Map.of(), null, progress -> {
            seen.add(TenantContextHolder.require().value());
            return Map.of();
        });

        assertThat(seen).containsExactly(TENANT_ID.toString());
    }

    @Test
    @DisplayName("inside a transaction the task waits for the commit, so the worker sees the row")
    void defers_dispatch_until_commit() {
        List<String> ran = new ArrayList<>();

        TransactionSynchronizationManager.initSynchronization();
        try {
            Job submitted = service.submit(TENANT, PROJECT, "test:tx", Map.of(), null, progress -> {
                ran.add("task");
                return Map.of();
            });

            // Mid-transaction the PENDING insert is not yet visible to another
            // connection. A worker started now would not find the row, would insert it
            // again, and would die on the primary key — so it must not have started.
            assertThat(ran).isEmpty();
            assertThat(jobs.findById(TENANT, submitted.id()).orElseThrow().status())
                    .isEqualTo(JobStatus.PENDING);

            TransactionSynchronizationManager.getSynchronizations()
                    .forEach(TransactionSynchronization::afterCommit);

            assertThat(ran).containsExactly("task");
            assertThat(jobs.findById(TENANT, submitted.id()).orElseThrow().status())
                    .isEqualTo(JobStatus.SUCCEEDED);
        } finally {
            TransactionSynchronizationManager.clearSynchronization();
        }
    }

    @Test
    @DisplayName("listRecent lists only the projects asked for and stays inside the tenant")
    void find_recent_scopes() {
        UUID projectId = UUID.randomUUID();
        service.submit(TENANT, projectId, "test:a", Map.of(), null, progress -> Map.of());
        service.submit(TENANT, PROJECT, "test:b", Map.of(), null, progress -> Map.of());

        assertThat(service.listRecent(TENANT, List.of(projectId), 10))
                .extracting(Job::jobType)
                .containsExactly("test:a");
        assertThat(service.listRecent(TENANT, List.of(projectId, PROJECT), 10)).hasSize(2);
        assertThat(service.listRecent(TENANT, List.of(), 10)).isEmpty();

        TenantContext other = new TenantContext(UUID.randomUUID().toString());
        assertThat(service.listRecent(other, List.of(projectId, PROJECT), 10)).isEmpty();
    }

    @Test
    @DisplayName("a job with no project is refused before anything is written")
    void a_job_needs_a_project() {
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> service.submit(TENANT, null, "test:none",
                        Map.of(), null, progress -> Map.of()))
                .isInstanceOf(NullPointerException.class);
        assertThat(published).isEmpty();
    }

    // ── the deadline ────────────────────────────────────────────────────────

    /** A clock the test moves by hand, so "two hours later" takes no time. */
    private static final class ManualClock extends Clock {
        private Instant now = Instant.parse("2026-12-09T10:00:00Z");

        void advance(Duration by) {
            now = now.plus(by);
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    }

    /** Holds what it is given until the test runs it: a job that stays PENDING, then runs on cue. */
    private static final class HeldExecutor implements Executor {
        private final List<Runnable> held = new ArrayList<>();

        @Override
        public void execute(Runnable command) {
            held.add(command);
        }

        void runAll() {
            List<Runnable> now = new ArrayList<>(held);
            held.clear();
            now.forEach(Runnable::run);
        }
    }

    private JobService withDeadline(InMemoryJobRepository repository, Executor executor, ManualClock clock) {
        return new JobService(repository, executor, (jobId, snapshot) -> published.add(snapshot),
                clock, Duration.ofHours(2));
    }

    @Test
    @DisplayName("a job past the deadline becomes FAILED with JOB_TIMEOUT, its owner's cleanup runs, and it never starts")
    void overdue_pending_job_is_ended() {
        ManualClock clock = new ManualClock();
        HeldExecutor held = new HeldExecutor();
        JobService timed = withDeadline(jobs, held, clock);
        List<String> cleanedUp = new ArrayList<>();
        List<String> ran = new ArrayList<>();
        Job submitted = timed.submit(TENANT, PROJECT, "test:slow", Map.of(), null,
                progress -> {
                    ran.add("body");
                    return Map.of();
                },
                () -> cleanedUp.add(TenantContextHolder.require().value()));

        clock.advance(Duration.ofHours(2).minusSeconds(1));
        assertThat(timed.endOverdue()).as("not yet past the limit").isZero();

        clock.advance(Duration.ofSeconds(2));
        assertThat(timed.endOverdue()).isEqualTo(1);

        Job ended = jobs.findById(TENANT, submitted.id()).orElseThrow();
        assertThat(ended.status()).isEqualTo(JobStatus.FAILED);
        assertThat(ended.errorCode()).isEqualTo(JobService.TIMEOUT_CODE);
        assertThat(ended.errorMessage())
                .startsWith("The job ran longer than the limit of 2 hours and was stopped.")
                .contains("Run it again");
        assertThat(ended.finishedAt()).isEqualTo(clock.instant());
        assertThat(cleanedUp).as("the owner's cleanup runs under the job's tenant").containsExactly(TENANT_ID.toString());
        assertThat(published).extracting(Job::status).endsWith(JobStatus.FAILED);

        held.runAll();
        assertThat(ran).as("a job ended while PENDING never starts").isEmpty();
        assertThat(jobs.statusHistory(submitted.id())).containsExactly(JobStatus.PENDING, JobStatus.FAILED);
        assertThat(timed.endOverdue()).as("a FAILED row is final").isZero();
    }

    @Test
    @DisplayName("a body that finishes after its deadline cannot turn the timed-out job back to SUCCEEDED")
    void late_body_cannot_succeed() {
        ManualClock clock = new ManualClock();
        JobService timed = withDeadline(jobs, DIRECT, clock);
        List<Boolean> interrupted = new ArrayList<>();
        List<String> afterTimeout = new ArrayList<>();
        Job submitted = timed.submit(TENANT, PROJECT, "test:hung", Map.of(), null, progress -> {
            clock.advance(Duration.ofHours(3));
            // The sweep runs while the body is still inside its work.
            assertThat(timed.endOverdue()).isEqualTo(1);
            interrupted.add(Thread.interrupted());
            progress.stage("still working");
            try {
                progress.requireLive();
                afterTimeout.add("passed");
            } catch (JobFailureException e) {
                afterTimeout.add(e.errorCode());
            }
            return Map.of("rows", "1");
        }, () -> { });

        assertThat(interrupted).as("the thread running the job is interrupted").containsExactly(true);
        assertThat(afterTimeout).containsExactly(JobService.TIMEOUT_CODE);
        Job ended = jobs.findById(TENANT, submitted.id()).orElseThrow();
        assertThat(ended.status()).isEqualTo(JobStatus.FAILED);
        assertThat(ended.errorCode()).isEqualTo(JobService.TIMEOUT_CODE);
        assertThat(ended.resultJson()).isNull();
        assertThat(jobs.statusHistory(submitted.id()))
                .containsExactly(JobStatus.PENDING, JobStatus.RUNNING, JobStatus.FAILED);
        assertThat(jobs.stageHistory(submitted.id())).doesNotContain("still working");
    }

    @Test
    @DisplayName("a body told its job has ended is no longer interrupted, so its own failure handling can still write")
    void requireLive_clears_the_interrupt() {
        // Jobs run on virtual threads, where a socket read or write with the interrupt flag set
        // fails "Closed by interrupt": left set, the body's own cleanup could not reach the store.
        ManualClock clock = new ManualClock();
        JobService timed = withDeadline(jobs, DIRECT, clock);
        List<Boolean> interruptedAfter = new ArrayList<>();
        timed.submit(TENANT, PROJECT, "test:hung", Map.of(), null, progress -> {
            clock.advance(Duration.ofHours(3));
            assertThat(timed.endOverdue()).isEqualTo(1);
            try {
                progress.requireLive();
            } catch (JobFailureException e) {
                interruptedAfter.add(Thread.currentThread().isInterrupted());
            }
            return Map.of();
        }, () -> { });

        assertThat(interruptedAfter).containsExactly(false);
    }

    @Test
    @DisplayName("the sweep cannot overwrite a job that completed after the sweep read it")
    void sweep_cannot_overwrite_a_completed_job() {
        ManualClock clock = new ManualClock();
        HeldExecutor held = new HeldExecutor();
        // The race, made deterministic: the sweep reads the row as PENDING, and the job then runs
        // to SUCCEEDED before the sweep's write.
        InMemoryJobRepository racing = new InMemoryJobRepository() {
            @Override
            public synchronized List<Job> findLiveCreatedBefore(Instant cutoff) {
                List<Job> overdue = super.findLiveCreatedBefore(cutoff);
                held.runAll();
                return overdue;
            }
        };
        JobService timed = withDeadline(racing, held, clock);
        List<String> cleanedUp = new ArrayList<>();
        Job submitted = timed.submit(TENANT, PROJECT, "test:just-in-time", Map.of(), null,
                progress -> Map.of("rows", "1"), () -> cleanedUp.add("cleanup"));

        clock.advance(Duration.ofHours(3));
        assertThat(timed.endOverdue()).isZero();

        Job done = racing.findById(TENANT, submitted.id()).orElseThrow();
        assertThat(done.status()).isEqualTo(JobStatus.SUCCEEDED);
        assertThat(done.errorCode()).isNull();
        assertThat(cleanedUp).isEmpty();
    }

    @Test
    @DisplayName("the timeout sentence names the limit as it was set")
    void timeout_sentence_names_the_limit() {
        assertThat(JobService.timeoutMessage(Duration.ofHours(2)))
                .startsWith("The job ran longer than the limit of 2 hours and was stopped.");
        assertThat(JobService.timeoutMessage(Duration.ofMinutes(90)))
                .startsWith("The job ran longer than the limit of 1 hour 30 minutes and was stopped.");
        assertThat(JobService.timeoutMessage(Duration.ofSeconds(45)))
                .startsWith("The job ran longer than the limit of 45 seconds and was stopped.");
    }
}
