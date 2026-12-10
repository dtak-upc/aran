package edu.upc.dtak.aran.core.service;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.domain.Job;
import edu.upc.dtak.aran.core.domain.JobStatus;
import edu.upc.dtak.aran.core.domain.JobRepository;
import edu.upc.dtak.aran.core.operator.ProgressReporter;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import edu.upc.dtak.aran.core.tenant.TenantContextHolder;
import edu.upc.dtak.aran.core.util.RequestTrace;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executor;
import java.util.concurrent.atomic.AtomicReference;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * Runs work that outlives the request that asked for it.
 *
 * <p>The contract callers depend on: by the time {@link #submit} returns, the
 * job is <em>persisted</em> as PENDING. Everything after that — RUNNING, each
 * stage, the terminal state — is written to the same row before it is
 * published, so a client that reconnects after missing every event can still
 * recover the whole truth with a single {@code GET /api/jobs/{id}}.
 *
 * <p><b>Tenant propagation.</b> {@link TenantContextHolder} is a
 * {@link ScopedValue}, which does <em>not</em> follow a task onto an executor
 * thread. The tenant is therefore captured at submit time (it is an explicit
 * parameter, not a read of the ambient scope) and re-bound around the task body
 * on the worker thread. Persistence inside the task then sees the right tenant,
 * as it does on a request thread.
 *
 * <p>This service is deliberately not a {@code @Service}: it needs an
 * {@link Executor} and a {@link JobEventPublisher}, both of which are chosen by
 * the application layer. aran-application declares it as a bean.
 */
@NullMarked
public class JobService {

    private static final Logger log = LoggerFactory.getLogger(JobService.class);

    /**
     * The body of a job. Returns the result payload; anything it throws fails the job.
     */
    @FunctionalInterface
    public interface JobTask {
        Map<String, String> run(ProgressReporter progress) throws Exception;
    }

    /** The code of a job ended by {@link #endOverdue}. */
    public static final String TIMEOUT_CODE = "JOB_TIMEOUT";

    public static final Duration DEFAULT_DEADLINE = Duration.ofHours(2);

    private final JobRepository jobs;
    private final Executor executor;
    private final JobEventPublisher publisher;
    private final Clock clock;
    private final Duration deadline;
    private final ObjectMapper objectMapper = new ObjectMapper();

    /**
     * The jobs this JVM has dispatched and not yet finished: the thread to interrupt and the
     * cleanup to run when {@link #endOverdue} ends one. One backend runs at a time, so every live
     * row is here unless its own final write failed, and then its body has already returned.
     */
    private final Map<UUID, Live> live = new ConcurrentHashMap<>();

    private static final class Live {
        private final Runnable onTimeout;
        private @Nullable Thread thread;
        private volatile boolean ended;

        Live(Runnable onTimeout) {
            this.onTimeout = onTimeout;
        }

        synchronized void attach(Thread running) {
            thread = running;
        }

        /** Detaches the thread, clearing an interrupt meant for this job so the next task on it never sees one. */
        synchronized void detach() {
            thread = null;
            if (ended) {
                Thread.interrupted();
            }
        }

        synchronized void end() {
            ended = true;
            if (thread != null) {
                thread.interrupt();
            }
        }
    }

    public JobService(JobRepository jobs, Executor executor, JobEventPublisher publisher) {
        this(jobs, executor, publisher, Clock.systemUTC(), DEFAULT_DEADLINE);
    }

    /**
     * @param deadline how old a PENDING or RUNNING job may get before {@link #endOverdue} ends it
     */
    public JobService(JobRepository jobs, Executor executor, JobEventPublisher publisher,
                      Clock clock, Duration deadline) {
        if (deadline.isNegative() || deadline.isZero()) {
            throw new IllegalArgumentException("aran.jobs.deadline must be a positive duration, not " + deadline);
        }
        this.jobs = jobs;
        this.executor = executor;
        this.publisher = publisher;
        this.clock = clock;
        this.deadline = deadline;
    }

    /**
     * Persist a PENDING job and hand the task to the executor.
     *
     * @param projectId the project the job is filed under, required: a job is readable only by
     *                  those who read its project, so a job with none would be nobody's or, as
     *                  it once was, everybody's in the organization
     * @return the persisted PENDING job — its id is valid immediately, before
     *         the task has run
     */
    public Job submit(TenantContext tenant,
                      UUID projectId,
                      String jobType,
                      Map<String, String> parameters,
                      @Nullable UUID actor,
                      JobTask task) {
        return submit(tenant, projectId, jobType, parameters, actor, task, () -> { });
    }

    /**
     * As above, with what to do to the objects the job owns if {@link #endOverdue} ends it: a
     * body stuck in a native call never reaches its own failure handling, so without this a
     * product it marked MATERIALIZING, say, would stay so until the next restart. Runs under the
     * job's tenant, after the row is FAILED.
     */
    public Job submit(TenantContext tenant,
                      UUID projectId,
                      String jobType,
                      Map<String, String> parameters,
                      @Nullable UUID actor,
                      JobTask task,
                      Runnable onTimeout) {
        java.util.Objects.requireNonNull(projectId, "a job is filed under a project");

        Job pending = Job.pending(
                UUID.randomUUID(),
                tenant.uuid(),
                projectId,
                jobType,
                parameters,
                actor,
                clock.instant());

        Job saved = jobs.save(tenant, pending);
        publisher.publish(saved.id(), saved);

        dispatch(() -> {
            live.put(saved.id(), new Live(onTimeout));
            try {
                executor.execute(() -> TenantContextHolder.runWith(tenant, () -> run(tenant, saved, task)));
            } catch (RuntimeException rejected) {
                live.remove(saved.id());
                throw rejected;
            }
        });
        return saved;
    }

    /**
     * Hand the task to the executor — but never before the PENDING row is committed.
     *
     * <p>When {@code submit} is called inside a transaction (a {@code @Transactional}
     * service method, say), the insert above is not yet visible to any other
     * connection. A worker that starts immediately would fail to find the row, insert
     * it again, and die on the primary key. Waiting for the commit also means a caller
     * whose transaction rolls back never gets a job running for work that did not
     * happen.
     *
     * <p>With no transaction in progress the row is already durable, so the task goes
     * out at once.
     */
    private void dispatch(Runnable submitToExecutor) {
        if (!TransactionSynchronizationManager.isSynchronizationActive()) {
            submitToExecutor.run();
            return;
        }
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                submitToExecutor.run();
            }
        });
    }

    /** @return the job, or empty if it does not exist in this tenant. */
    public java.util.Optional<Job> find(TenantContext tenant, UUID jobId) {
        return jobs.findById(tenant, jobId);
    }

    /** @return the newest {@code limit} jobs of these projects, newest first. */
    public java.util.List<Job> listRecent(TenantContext tenant, java.util.Collection<UUID> projectIds, int limit) {
        return jobs.findRecent(tenant, projectIds, limit);
    }

    /** @return the project's PENDING or RUNNING jobs of these types, newest first. */
    public java.util.List<Job> findInFlight(TenantContext tenant, UUID projectId,
                                            java.util.Collection<String> jobTypes) {
        return jobs.findInFlight(tenant, projectId, jobTypes);
    }

    /**
     * Ends every PENDING or RUNNING job older than the deadline: its row becomes FAILED with
     * {@link #TIMEOUT_CODE}, the thread running it is interrupted and its owner's cleanup runs.
     * Driven by the stored rows, so a row whose own final write failed is closed too. The write is
     * conditional, so a job that finished between the read and the write keeps its outcome.
     *
     * @return how many jobs were ended
     */
    public int endOverdue() {
        Instant now = clock.instant();
        String message = timeoutMessage(deadline);
        int ended = 0;
        for (Job overdue : jobs.findLiveCreatedBefore(now.minus(deadline))) {
            TenantContext tenant = TenantContext.of(overdue.tenantId());
            Job failed = terminal(overdue, JobStatus.FAILED, null, TIMEOUT_CODE, message, now);
            if (!jobs.updateIfLive(tenant, failed)) {
                continue;
            }
            ended++;
            log.warn("Job {} ({}) ran past the deadline of {} and was failed with {}",
                    overdue.id(), overdue.jobType(), deadline, TIMEOUT_CODE);
            publish(failed);
            Live running = live.get(overdue.id());
            if (running == null) {
                continue;
            }
            running.end();
            try {
                TenantContextHolder.runWith(tenant, running.onTimeout);
            } catch (RuntimeException e) {
                log.warn("Cleaning up after timed-out job {} failed", overdue.id(), e);
            }
        }
        return ended;
    }

    /** What a timed-out job's row says: the limit as configured, and what the person can do. */
    static String timeoutMessage(Duration limit) {
        return "The job ran longer than the limit of " + inWords(limit) + " and was stopped. Run it again;"
                + " if it reads a slow source, make it read less or ask your administrator to raise the limit.";
    }

    private static String inWords(Duration limit) {
        StringBuilder words = new StringBuilder();
        appendUnit(words, limit.toHours(), "hour");
        appendUnit(words, limit.toMinutesPart(), "minute");
        appendUnit(words, limit.toSecondsPart(), "second");
        return words.isEmpty() ? limit.toMillis() + " milliseconds" : words.toString();
    }

    private static void appendUnit(StringBuilder words, long amount, String unit) {
        if (amount == 0) {
            return;
        }
        if (!words.isEmpty()) {
            words.append(' ');
        }
        words.append(amount).append(' ').append(unit).append(amount == 1 ? "" : "s");
    }

    private void run(TenantContext tenant, Job pending, JobTask task) {
        Live self = live.computeIfAbsent(pending.id(), id -> new Live(() -> { }));
        self.attach(Thread.currentThread());
        // A job no request started (a scheduled refresh) has no correlation id: without one its
        // failure's sentence has no reference to quote and its log lines none to search by. The
        // job's id is unique and on the person's screen, so it stands in, here and in the lake's
        // and the sidecar's logs.
        boolean ownReference = RequestTrace.correlationId() == null;
        if (ownReference) {
            org.slf4j.MDC.put(RequestTrace.CORRELATION_ID_KEY, pending.id().toString());
        }
        try {
            Job running = new Job(
                    pending.id(), pending.tenantId(), pending.projectId(), pending.jobType(),
                    JobStatus.RUNNING, pending.parameters(), null, null, null, null, null,
                    pending.createdBy(), pending.createdAt(), clock.instant(), null);
            if (!writeIfLive(tenant, running)) {
                // Ended while it waited for a thread: the deadline is over, so it never starts.
                return;
            }
            runTask(tenant, running, task, self);
        } finally {
            live.remove(pending.id());
            self.detach();
            if (ownReference) {
                org.slf4j.MDC.remove(RequestTrace.CORRELATION_ID_KEY);
            }
        }
    }

    private void runTask(TenantContext tenant, Job running, JobTask task, Live self) {
        // The task's view of the row, kept current so each progress write and the
        // terminal write build on the latest state rather than on the stale insert.
        AtomicReference<Job> current = new AtomicReference<>(running);

        ProgressReporter progress = new ProgressReporter() {
            @Override
            public void stage(String stage) {
                report(withProgress(current.get(), stage, current.get().progressPercent()));
            }

            @Override
            public void percent(int percent) {
                report(withProgress(current.get(), current.get().progressStage(), percent));
            }

            private void report(Job next) {
                if (writeIfLive(tenant, next)) {
                    current.set(next);
                }
            }

            @Override
            public void requireLive() {
                if (self.ended) {
                    // Jobs run on virtual threads, where a socket read or write with the interrupt
                    // set fails "Closed by interrupt": left set, the body's own failure handling
                    // (closing an integration run, say) could not reach the store. The interrupt
                    // has done its work once the body is here.
                    Thread.interrupted();
                    throw new JobFailureException(TIMEOUT_CODE, timeoutMessage(deadline));
                }
            }
        };

        try {
            Map<String, String> result = task.run(progress);
            Job j = current.get();
            if (!writeIfLive(tenant, terminal(j, JobStatus.SUCCEEDED, toJson(result), null, null, clock.instant()))) {
                log.info("Job {} ({}) finished after it had been ended; its outcome stays FAILED",
                        j.id(), j.jobType());
            }
        } catch (Throwable ex) {
            // Throwable, not Exception: an Error (the planner's OOM from PERF-P1, a
            // StackOverflowError on a deep plan, an ExceptionInInitializerError) would otherwise
            // escape, kill the virtual thread, and leave the row RUNNING forever — indistinguishable
            // from a live job to the UI's spinner and to the refresh scheduler.
            // The row is read by anyone who reads the project, so it carries a failure's own code
            // and sentence only when it was thrown on purpose for them; anything else is the
            // generic sentence with the reference, and the exception is here in the log.
            UserFacingError error = UserFacingError.of(ex);
            if (error.isServerFault()) {
                log.error("Job {} ({}) failed unexpectedly (reference {})",
                        running.id(), running.jobType(), RequestTrace.correlationId(), ex);
            } else {
                log.warn("Job {} ({}) failed: {} {}", running.id(), running.jobType(), error.code(), error.message());
            }
            // The failure's ids, when it names what to fix, go in the row's result document: a
            // FAILED job has no result, so the column is free and no migration is needed. Only a
            // JobFailureException's detail, which the screen above kept beside its sentence: an
            // outage's data names a component, not something the person can open.
            Map<String, String> detail = ex instanceof JobFailureException ? error.data() : Map.of();
            writeIfLive(tenant, terminal(current.get(), JobStatus.FAILED, detail.isEmpty() ? null : toJson(detail),
                    error.code(), error.message(), clock.instant()));
            // Catching a VirtualMachineError is for the row's sake only. The JVM is in an
            // unrecoverable state and every other thread needs to see that, so the row is written
            // first and the Error then continues on its way.
            if (ex instanceof VirtualMachineError fatal) {
                throw fatal;
            }
        }
    }

    private static Job terminal(Job j, JobStatus status, @Nullable String resultJson,
                                @Nullable String errorCode, @Nullable String errorMessage, Instant finishedAt) {
        return new Job(j.id(), j.tenantId(), j.projectId(), j.jobType(), status, j.parameters(),
                j.progressStage(), j.progressPercent(), resultJson, errorCode, errorMessage,
                j.createdBy(), j.createdAt(), j.startedAt(), finishedAt);
    }

    private static Job withProgress(Job j, @Nullable String stage, @Nullable Integer percent) {
        return new Job(j.id(), j.tenantId(), j.projectId(), j.jobType(), j.status(), j.parameters(),
                stage, percent, j.resultJson(), j.errorCode(), j.errorMessage(),
                j.createdBy(), j.createdAt(), j.startedAt(), j.finishedAt());
    }

    /** Writes and publishes {@code job} unless its row is already terminal. */
    private boolean writeIfLive(TenantContext tenant, Job job) {
        if (!jobs.updateIfLive(tenant, job)) {
            return false;
        }
        publish(job);
        return true;
    }

    private void publish(Job job) {
        try {
            publisher.publish(job.id(), job);
        } catch (RuntimeException ex) {
            // A listener that has gone away must not fail the job it was watching.
            log.debug("Publishing job {} to listeners failed", job.id(), ex);
        }
    }

    private String toJson(Map<String, String> result) {
        try {
            return objectMapper.writeValueAsString(result);
        } catch (JsonProcessingException ex) {
            throw new IllegalStateException("failed to serialise job result", ex);
        }
    }
}
