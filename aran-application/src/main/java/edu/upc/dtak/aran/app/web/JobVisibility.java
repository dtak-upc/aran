package edu.upc.dtak.aran.app.web;

import edu.upc.dtak.aran.core.domain.Job;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.identity.ProjectAccess;
import edu.upc.dtak.aran.core.service.JobService;
import edu.upc.dtak.aran.core.service.ResourceNotFoundException;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.springframework.stereotype.Component;

/**
 * Which jobs a caller may read: the read side's one project gate, shared by the job snapshot,
 * listing and event-stream routes.
 *
 * <p>A job is its project's data. Its parameters name the project's datasets, and its result
 * carries what it touched — a compile's {@code appliedMappingIds}, a materialization's product.
 * With reads gated on the tenant alone, any tenant member could list every project's jobs, and
 * those ids were then addressable through by-id routes under a project they could see. So a job
 * is visible exactly when its project is, and "not visible" is the same 404 as "no such job",
 * never one naming the project. Every job is filed under a project; a row with
 * none, written before that was so, is nobody's to read, since nothing says whose it is.
 */
@Component
@NullMarked
class JobVisibility {

    private final JobService jobs;
    private final ProjectAccess projectAccess;

    JobVisibility(JobService jobs, ProjectAccess projectAccess) {
        this.jobs = jobs;
        this.projectAccess = projectAccess;
    }

    Job requireVisible(AuthenticatedUser caller, UUID jobId) {
        Job job = jobs.find(caller.tenant(), jobId).orElseThrow(() -> notFound(jobId));
        UUID projectId = job.projectId();
        if (projectId == null) {
            throw notFound(jobId);
        }
        try {
            projectAccess.requireReadable(caller, projectId);
        } catch (ResourceNotFoundException hidden) {
            throw notFound(jobId);
        }
        return job;
    }

    /**
     * Whether a caller who could read {@code job} when their event stream opened still can: the
     * project is asked again, so leaving it ends the stream at the job's next event.
     */
    boolean mayStillRead(AuthenticatedUser caller, Job job) {
        UUID projectId = job.projectId();
        if (projectId == null) {
            return false;
        }
        try {
            projectAccess.requireReadable(caller, projectId);
            return true;
        } catch (ResourceNotFoundException hidden) {
            return false;
        }
    }

    /**
     * The newest {@code limit} jobs of the projects the caller reads, or of the one project asked
     * for, which is gated first. The projects are a filter in the query, so a page is full whenever
     * the caller has that many jobs to read.
     */
    List<Job> listRecent(AuthenticatedUser caller, @Nullable UUID projectId, int limit) {
        if (projectId != null) {
            projectAccess.requireReadable(caller, projectId);
            return jobs.listRecent(caller.tenant(), Set.of(projectId), limit);
        }
        return jobs.listRecent(caller.tenant(), projectAccess.readableProjectIds(caller), limit);
    }

    private static ResourceNotFoundException notFound(UUID jobId) {
        return new ResourceNotFoundException("job " + jobId + " not found");
    }
}
