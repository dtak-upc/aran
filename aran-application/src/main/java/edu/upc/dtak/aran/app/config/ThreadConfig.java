package edu.upc.dtak.aran.app.config;

import edu.upc.dtak.aran.core.tenant.TenantContext;
import edu.upc.dtak.aran.core.tenant.TenantContextHolder;
import java.util.Map;
import org.jspecify.annotations.Nullable;
import org.slf4j.MDC;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.task.AsyncTaskExecutor;
import org.springframework.core.task.SimpleAsyncTaskExecutor;
import org.springframework.core.task.TaskDecorator;
import org.springframework.core.task.support.ContextPropagatingTaskDecorator;
import org.springframework.scheduling.annotation.EnableAsync;

/**
 * Spring thread pool configuration ensuring Java 25 ScopedValues (TenantContext)
 * are propagated seamlessly and securely to background execution threads.
 */
@Configuration
@EnableAsync
public class ThreadConfig {

    /**
     * Carries the tenant, the SLF4J MDC <em>and</em> everything else the request thread was
     * holding. {@code SimpleAsyncTaskExecutor} calls {@code decorate()} on the submitting
     * thread, so each is captured while still live.
     *
     * <p>The tenant is a {@code ScopedValue} and needs the explicit capture below.
     *
     * <p>The MDC needs one too: {@link ContextPropagatingTaskDecorator} carries only what is
     * registered with Micrometer's {@code ContextRegistry} — the security and observation
     * contexts — and nothing registers the MDC. Without {@link #withSubmitterMdc} a job's lake
     * and freyja calls and its log lines carried neither the correlation id nor the actor of the
     * request that started it, for exactly the long-running work most worth correlating.
     */
    @Bean
    public TaskDecorator tenantContextTaskDecorator() {
        TaskDecorator contextPropagating = new ContextPropagatingTaskDecorator();
        return runnable -> {
            Runnable withContext = withSubmitterMdc(contextPropagating.decorate(runnable));
            if (TenantContextHolder.isBound()) {
                TenantContext tenant = TenantContextHolder.require();
                return () -> TenantContextHolder.runWith(tenant, withContext);
            }
            return withContext;
        };
    }

    /**
     * {@code task} run under the MDC of the thread calling this, and the running thread's own MDC
     * put back after it. A task submitted from a thread with none — a scheduler tick, startup —
     * runs with none, so a pooled thread never hands one job's correlation id or actor to the
     * next.
     */
    static Runnable withSubmitterMdc(Runnable task) {
        Map<String, String> submitter = MDC.getCopyOfContextMap();
        return () -> {
            Map<String, String> own = MDC.getCopyOfContextMap();
            replaceMdc(submitter);
            try {
                task.run();
            } finally {
                replaceMdc(own);
            }
        };
    }

    private static void replaceMdc(@Nullable Map<String, String> context) {
        if (context == null || context.isEmpty()) {
            MDC.clear();
        } else {
            MDC.setContextMap(context);
        }
    }

    /**
     * The executor behind {@code @Async} and the job substrate.
     *
     * <p>{@code spring.threads.virtual.enabled=true} makes Boot serve requests on virtual
     * threads, but declaring any {@code Executor} bean makes
     * {@code TaskExecutionAutoConfiguration} back off, so this bean previously replaced
     * Boot's virtual-thread executor with a 32-thread pool — for exactly the workload that
     * benefits most. Jobs here block for minutes on the freyja and lake sidecars
     * (ProfilingOperator waits up to 15 minutes), so 33 concurrent profiling jobs saturated
     * the pool and the 34th queued behind a quarter-hour call.
     *
     * <p>Virtual threads remove that ceiling: a blocked virtual thread parks without holding
     * an OS thread.
     *
     * <p><b>The decorator is load-bearing, not incidental.</b> {@code TenantContextHolder} is
     * a {@code ScopedValue}, which does not cross a thread boundary on its own. Dropping the
     * decorator would let a background task run with no tenant bound — which, combined with
     * any repository query that lacks an explicit tenant predicate, is precisely the
     * cross-tenant read recorded as finding F17. Keep it
     * attached to whatever executor is used here.
     */
    @Bean(name = "taskExecutor")
    public AsyncTaskExecutor taskExecutor(TaskDecorator tenantContextTaskDecorator) {
        SimpleAsyncTaskExecutor executor = new SimpleAsyncTaskExecutor("aran-task-");
        executor.setVirtualThreads(true);
        executor.setTaskDecorator(tenantContextTaskDecorator);
        // Unbounded virtual threads would make the JDBC pool the only backpressure, and
        // spring.datasource.hikari.connection-timeout is 1500 ms — contention would surface
        // as user-visible 500s rather than queuing. Cap concurrency well above the pool size
        // so slow sidecar calls still overlap freely, while a runaway fan-out cannot exhaust
        // the database connections.
        executor.setConcurrencyLimit(256);
        return executor;
    }
}
