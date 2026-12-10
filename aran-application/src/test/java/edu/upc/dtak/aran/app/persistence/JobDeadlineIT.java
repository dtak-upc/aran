package edu.upc.dtak.aran.app.persistence;

import edu.upc.dtak.aran.app.BaseIntegrationTest;
import edu.upc.dtak.aran.core.domain.Job;
import edu.upc.dtak.aran.core.domain.JobRepository;
import edu.upc.dtak.aran.core.domain.JobStatus;
import edu.upc.dtak.aran.core.service.JobService;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The job row's compare-and-set and the deadline sweep's read, against a real Postgres. Not
 * {@code @Transactional}, for the reason {@link OrphanedJobSweepIT} gives: both writes are JPQL
 * bulk updates, which a test holding one transaction would not see.
 */
@DisplayName("Job persistence — a terminal row is final, and the deadline sweep ends overdue jobs")
class JobDeadlineIT extends BaseIntegrationTest {

    // Postgres keeps microseconds; a nanosecond Instant would not compare equal after a read.
    private static final Instant T0 = Instant.now().truncatedTo(ChronoUnit.MICROS);

    @Autowired JobRepository jobs;

    @Test
    @DisplayName("updateIfLive writes a live row and refuses a terminal one")
    void compare_and_set() {
        UUID tenantId = UUID.randomUUID();
        TenantContext tenant = TenantContext.of(tenantId);
        Job pending = seed(tenant, tenantId, JobStatus.PENDING, T0);

        Job running = with(pending, JobStatus.RUNNING, null, null, null);
        assertThat(jobs.updateIfLive(tenant, running)).isTrue();
        Job succeeded = with(running, JobStatus.SUCCEEDED, "{\"rows\":\"1\"}", null, null);
        assertThat(jobs.updateIfLive(tenant, succeeded)).isTrue();

        Job lateFailure = with(running, JobStatus.FAILED, null, JobService.TIMEOUT_CODE, "too late");
        assertThat(jobs.updateIfLive(tenant, lateFailure))
                .as("a terminal row is not written again")
                .isFalse();
        Job stored = jobs.findById(tenant, pending.id()).orElseThrow();
        assertThat(stored.status()).isEqualTo(JobStatus.SUCCEEDED);
        assertThat(stored.errorCode()).isNull();
        assertThat(stored.resultJson()).contains("\"rows\"", "\"1\"");
    }

    @Test
    @DisplayName("updateIfLive does not reach another tenant's row")
    void compare_and_set_is_tenant_scoped() {
        UUID tenantId = UUID.randomUUID();
        TenantContext tenant = TenantContext.of(tenantId);
        Job pending = seed(tenant, tenantId, JobStatus.PENDING, T0);

        TenantContext other = TenantContext.of(UUID.randomUUID());
        assertThat(jobs.updateIfLive(other, with(pending, JobStatus.FAILED, null, "X", "x"))).isFalse();
        assertThat(jobs.findById(tenant, pending.id()).orElseThrow().status()).isEqualTo(JobStatus.PENDING);
    }

    @Test
    @DisplayName("the sweep fails live jobs past the deadline in every tenant and leaves the rest")
    void sweep_ends_overdue_jobs() {
        UUID tenantA = UUID.randomUUID();
        UUID tenantB = UUID.randomUUID();
        Instant old = T0.minus(Duration.ofHours(3));
        Job overdueRunning = seed(TenantContext.of(tenantA), tenantA, JobStatus.RUNNING, old);
        Job overduePending = seed(TenantContext.of(tenantB), tenantB, JobStatus.PENDING, old);
        Job recent = seed(TenantContext.of(tenantA), tenantA, JobStatus.RUNNING, T0.minus(Duration.ofMinutes(5)));
        Job finished = seed(TenantContext.of(tenantA), tenantA, JobStatus.SUCCEEDED, old);

        JobService service = new JobService(jobs, Runnable::run, (id, job) -> { },
                Clock.fixed(T0, ZoneOffset.UTC), Duration.ofHours(2));
        assertThat(service.endOverdue()).isGreaterThanOrEqualTo(2);

        for (Job ended : new Job[] {overdueRunning, overduePending}) {
            Job stored = jobs.findById(TenantContext.of(ended.tenantId()), ended.id()).orElseThrow();
            assertThat(stored.status()).isEqualTo(JobStatus.FAILED);
            assertThat(stored.errorCode()).isEqualTo(JobService.TIMEOUT_CODE);
            assertThat(stored.errorMessage()).contains("limit of 2 hours");
            assertThat(stored.finishedAt()).isEqualTo(T0);
        }
        assertThat(jobs.findById(TenantContext.of(tenantA), recent.id()).orElseThrow().status())
                .isEqualTo(JobStatus.RUNNING);
        assertThat(jobs.findById(TenantContext.of(tenantA), finished.id()).orElseThrow().status())
                .isEqualTo(JobStatus.SUCCEEDED);
    }

    private Job seed(TenantContext tenant, UUID tenantId, JobStatus status, Instant createdAt) {
        return jobs.save(tenant, new Job(UUID.randomUUID(), tenantId, null, "test:deadline", status, Map.of(),
                null, null, status == JobStatus.SUCCEEDED ? "{\"rows\":\"1\"}" : null, null, null,
                null, createdAt, status == JobStatus.PENDING ? null : createdAt,
                status == JobStatus.SUCCEEDED ? createdAt : null));
    }

    private static Job with(Job j, JobStatus status, String resultJson, String errorCode, String errorMessage) {
        return new Job(j.id(), j.tenantId(), j.projectId(), j.jobType(), status, j.parameters(),
                "stage", 50, resultJson, errorCode, errorMessage, j.createdBy(), j.createdAt(),
                T0, status == JobStatus.PENDING || status == JobStatus.RUNNING ? null : T0);
    }
}
