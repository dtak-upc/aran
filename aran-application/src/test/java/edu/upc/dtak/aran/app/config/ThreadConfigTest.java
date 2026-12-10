package edu.upc.dtak.aran.app.config;

import edu.upc.dtak.aran.core.domain.JobRepository;
import edu.upc.dtak.aran.core.service.JobService;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import edu.upc.dtak.aran.core.util.RequestTrace;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.slf4j.MDC;
import org.springframework.core.task.TaskDecorator;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * A background job keeps the trace of the request that started it: the correlation id and the
 * actor reach the job body (and so its lake and freyja calls and its log lines), a job nothing
 * traced carries none, and a pooled thread hands nothing on to the next task.
 */
class ThreadConfigTest {

    private static final UUID ACTOR = UUID.fromString("22222222-2222-2222-2222-222222222222");

    private final ThreadConfig config = new ThreadConfig();
    private final TaskDecorator decorator = config.tenantContextTaskDecorator();

    @AfterEach
    void clear() {
        MDC.clear();
    }

    private static void bindRequestTrace() {
        MDC.put(RequestTrace.CORRELATION_ID_KEY, "corr-1");
        MDC.put(RequestTrace.ACTOR_ID_KEY, ACTOR.toString());
    }

    private static Map<String, String> mdcOf(Runnable submit, CompletableFuture<Map<String, String>> seen)
            throws Exception {
        submit.run();
        return seen.get(10, TimeUnit.SECONDS);
    }

    @Test
    @DisplayName("a job submitted from a traced request runs with its correlation id and actor")
    void jobInheritsTheRequestTrace() throws Exception {
        JobRepository jobs = mock(JobRepository.class);
        when(jobs.save(any(), any())).thenAnswer(inv -> inv.getArgument(1));
        when(jobs.updateIfLive(any(), any())).thenReturn(true);
        JobService service = new JobService(jobs, config.taskExecutor(decorator), (id, job) -> { });
        TenantContext tenant = TenantContext.of(UUID.randomUUID());

        bindRequestTrace();
        CompletableFuture<Map<String, String>> traced = new CompletableFuture<>();
        Map<String, String> inJob = mdcOf(() -> service.submit(tenant, UUID.randomUUID(), "test:trace", Map.of(), ACTOR,
                progress -> {
                    traced.complete(Map.of(
                            "correlationId", String.valueOf(RequestTrace.correlationId()),
                            "actorId", String.valueOf(RequestTrace.actorId())));
                    return Map.of();
                }), traced);

        assertThat(inJob).containsEntry("correlationId", "corr-1").containsEntry("actorId", ACTOR.toString());

        MDC.clear();
        CompletableFuture<Map<String, String>> untraced = new CompletableFuture<>();
        java.util.concurrent.atomic.AtomicReference<UUID> systemJob = new java.util.concurrent.atomic.AtomicReference<>();
        Map<String, String> inSystemJob = mdcOf(() -> systemJob.set(service.submit(tenant, UUID.randomUUID(),
                "test:system", Map.of(), null, progress -> {
                    untraced.complete(Map.of(
                            "correlationId", String.valueOf(RequestTrace.correlationId()),
                            "actorId", String.valueOf(RequestTrace.actorId())));
                    return Map.of();
                }).id()), untraced);

        // A job no request started is its own reference, so its log lines and failure can be found.
        assertThat(inSystemJob).containsEntry("correlationId", String.valueOf(systemJob.get()))
                .containsEntry("actorId", "null");
    }

    @Test
    @DisplayName("a pooled thread runs the next task with the next submitter's MDC and keeps none after")
    void noLeakOnAPooledThread() throws Exception {
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            bindRequestTrace();
            CompletableFuture<Map<String, String>> first = new CompletableFuture<>();
            Runnable firstTask = decorator.decorate(() -> first.complete(MDC.getCopyOfContextMap()));
            assertThat(mdcOf(() -> pool.execute(firstTask), first))
                    .containsEntry(RequestTrace.CORRELATION_ID_KEY, "corr-1")
                    .containsEntry(RequestTrace.ACTOR_ID_KEY, ACTOR.toString());

            MDC.clear();
            CompletableFuture<Map<String, String>> second = new CompletableFuture<>();
            Runnable secondTask = decorator.decorate(() -> second.complete(MDC.getCopyOfContextMap()));
            Map<String, String> inSecond = mdcOf(() -> pool.execute(secondTask), second);
            assertThat(inSecond == null ? Map.of() : inSecond).isEmpty();

            CompletableFuture<Map<String, String>> after = new CompletableFuture<>();
            pool.execute(() -> after.complete(MDC.getCopyOfContextMap()));
            Map<String, String> left = after.get(10, TimeUnit.SECONDS);
            assertThat(left == null ? Map.of() : left).isEmpty();
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    @DisplayName("a task run on the submitting thread gives that thread its own MDC back")
    void callerRunsKeepsItsOwnMdc() {
        MDC.put(RequestTrace.CORRELATION_ID_KEY, "outer");
        Runnable task = ThreadConfig.withSubmitterMdc(() -> MDC.put("inner", "x"));

        task.run();

        assertThat(MDC.getCopyOfContextMap()).containsExactly(Map.entry(RequestTrace.CORRELATION_ID_KEY, "outer"));
    }
}
