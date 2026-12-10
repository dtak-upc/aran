package edu.upc.dtak.aran.app.persistence;

import edu.upc.dtak.aran.app.BaseIntegrationTest;
import edu.upc.dtak.aran.core.domain.Job;
import edu.upc.dtak.aran.core.domain.JobStatus;
import edu.upc.dtak.aran.core.domain.JobRepository;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import edu.upc.dtak.aran.core.tenant.TenantContextHolder;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * Jobs stay inside their tenant through the adapter's own tenant predicates — the calling
 * code contains no {@code WHERE tenant_id} of its own.
 */
@DisplayName("Job persistence — tenant isolation")
class JobTenantIsolationIT extends BaseIntegrationTest {

    private static final UUID PROJECT = UUID.randomUUID();

    @Autowired JobRepository jobs;

    @jakarta.persistence.PersistenceContext
    jakarta.persistence.EntityManager entityManager;

    @Test
    @Transactional
    @DisplayName("tenant A cannot read, list, or overwrite tenant B's job")
    void jobs_are_isolated_by_tenant() {
        UUID tenantAId = UUID.randomUUID();
        UUID tenantBId = UUID.randomUUID();
        var ctxA = new TenantContext(tenantAId.toString());
        var ctxB = new TenantContext(tenantBId.toString());

        Job jobA = jobs.save(ctxA, Job.pending(UUID.randomUUID(), tenantAId, PROJECT,
                "test:a", Map.of("p", "1"), null, Instant.now()));
        Job jobB = jobs.save(ctxB, Job.pending(UUID.randomUUID(), tenantBId, PROJECT,
                "test:b", Map.of("p", "2"), null, Instant.now()));

        // findById is tenant-scoped: B's id under A's context is simply not found.
        assertThat(jobs.findById(ctxA, jobA.id())).isPresent();
        assertThat(jobs.findById(ctxA, jobB.id()))
                .as("tenant A must not be able to read tenant B's job")
                .isEmpty();

        // Listing never crosses the boundary either.
        assertThat(jobs.findRecent(ctxA, List.of(PROJECT), 50))
                .extracting(Job::id)
                .containsExactly(jobA.id())
                .doesNotContain(jobB.id());

        // Round-trip: the JSONB parameters survive.
        assertThat(jobs.findById(ctxA, jobA.id()).orElseThrow().parameters())
                .containsExactly(Map.entry("p", "1"));
    }

    @Test
    @Transactional
    @DisplayName("saving a job whose tenant differs from the active context is rejected")
    void save_rejects_tenant_mismatch() {
        UUID tenantAId = UUID.randomUUID();
        UUID tenantBId = UUID.randomUUID();
        var ctxA = new TenantContext(tenantAId.toString());

        Job foreign = Job.pending(UUID.randomUUID(), tenantBId, PROJECT,
                "test:foreign", Map.of(), null, Instant.now());

        assertThat(org.assertj.core.api.Assertions
                .catchThrowable(() -> jobs.save(ctxA, foreign)))
                .isInstanceOf(IllegalArgumentException.class);
    }

    /**
     * The port call itself is consistent — tenant B's context, tenant B's job — so only the bound
     * tenant disagrees. That is the case the predicates cannot see and the tripwire exists for, and
     * it fires at the flush, through the listener registration against the real session factory.
     */
    @Test
    @Transactional
    @DisplayName("while tenant A is bound, writing tenant B's job trips the tenant tripwire")
    void write_under_another_bound_tenant_trips() {
        UUID tenantAId = UUID.randomUUID();
        UUID tenantBId = UUID.randomUUID();
        var ctxB = new TenantContext(tenantBId.toString());
        Job foreign = Job.pending(UUID.randomUUID(), tenantBId, PROJECT,
                "test:tripwire", Map.of(), null, Instant.now());

        TenantContextHolder.runWith(TenantContext.of(tenantAId), () ->
                assertThatThrownBy(() -> {
                    jobs.save(ctxB, foreign);
                    entityManager.flush();
                })
                        .isInstanceOf(SecurityException.class)
                        .hasMessageContaining("Active Tenant Context (" + tenantAId + ")")
                        .hasMessageContaining("resource owner (" + tenantBId + ") during INSERT of JobEntity"));
    }

    @Test
    @Transactional
    @DisplayName("a job's status, progress and result are updated in place")
    void save_updates_in_place() {
        UUID tenantId = UUID.randomUUID();
        var ctx = new TenantContext(tenantId.toString());

        Job pending = jobs.save(ctx, Job.pending(UUID.randomUUID(), tenantId, PROJECT,
                "test:update", Map.of(), null, Instant.now()));

        jobs.save(ctx, new Job(pending.id(), tenantId, PROJECT, "test:update", JobStatus.SUCCEEDED,
                Map.of(), "done", 100, "{\"rows\":\"7\"}", null, null,
                null, pending.createdAt(), Instant.now(), Instant.now()));

        Job reloaded = jobs.findById(ctx, pending.id()).orElseThrow();
        assertThat(reloaded.status()).isEqualTo(JobStatus.SUCCEEDED);
        assertThat(reloaded.progressStage()).isEqualTo("done");
        assertThat(reloaded.progressPercent()).isEqualTo(100);
        assertThat(reloaded.resultJson()).contains("\"rows\"");
        assertThat(jobs.findRecent(ctx, List.of(PROJECT), 50))
                .as("an update must not insert a second row")
                .hasSize(1);
    }
}
