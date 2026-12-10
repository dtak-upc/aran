package edu.upc.dtak.aran.app.persistence;

import edu.upc.dtak.aran.app.BaseIntegrationTest;
import edu.upc.dtak.aran.core.domain.Job;
import edu.upc.dtak.aran.core.domain.JobRepository;
import edu.upc.dtak.aran.core.domain.JobStatus;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The compile gate asks for a project's compile still in flight. It used to look only at the
 * project's newest fifty jobs, so a compile with more newer jobs than that went unseen and a
 * second compile was accepted.
 */
@DisplayName("Job persistence — in-flight jobs of a project")
class JobInFlightIT extends BaseIntegrationTest {

    private static final Set<String> COMPILES = Set.of("model:compile", "model:incremental-integrate");

    @Autowired JobRepository jobs;

    @Test
    @Transactional
    @DisplayName("a pending compile under sixty newer jobs is found; finished, other-type, other-project and other-tenant jobs are not")
    void findsTheCompileWhateverItsAge() {
        UUID tenantId = UUID.randomUUID();
        UUID project = UUID.randomUUID();
        TenantContext tenant = new TenantContext(tenantId.toString());
        Instant start = Instant.parse("2026-12-01T10:00:00Z");

        Job compile = jobs.save(tenant, Job.pending(UUID.randomUUID(), tenantId, project,
                "model:compile", Map.of(), null, start));
        for (int i = 1; i <= 60; i++) {
            jobs.save(tenant, Job.pending(UUID.randomUUID(), tenantId, project,
                    "bootstrap", Map.of(), null, start.plusSeconds(i)));
        }
        Job finished = Job.pending(UUID.randomUUID(), tenantId, project, "model:compile", Map.of(), null,
                start.plusSeconds(61));
        jobs.save(tenant, new Job(finished.id(), tenantId, project, finished.jobType(), JobStatus.SUCCEEDED,
                Map.of(), null, null, null, null, null, null, finished.createdAt(), null, null));
        jobs.save(tenant, Job.pending(UUID.randomUUID(), tenantId, UUID.randomUUID(),
                "model:compile", Map.of(), null, start.plusSeconds(62)));
        UUID otherTenantId = UUID.randomUUID();
        jobs.save(new TenantContext(otherTenantId.toString()), Job.pending(UUID.randomUUID(), otherTenantId,
                project, "model:compile", Map.of(), null, start.plusSeconds(63)));

        assertThat(jobs.findRecent(tenant, List.of(project), 50)).extracting(Job::id)
                .as("the old fifty-job window does not reach it").doesNotContain(compile.id());
        assertThat(jobs.findInFlight(tenant, project, COMPILES)).extracting(Job::id)
                .containsExactly(compile.id());
    }
}
