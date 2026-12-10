package edu.upc.dtak.aran.core.domain;

import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

/**
 * Persistence <em>port</em> for {@link Job}.
 *
 * <p>Tenant-scoped exactly like {@link DatasetRepository}: reads cannot cross
 * tenants, and the adapter enforces that with the shared Hibernate tenant
 * filter rather than a hand-written predicate at each call site.
 */
@NullMarked
public interface JobRepository {

    /** Insert or update a job row. */
    Job save(TenantContext tenant, Job job);

    /**
     * Write {@code job} over the stored row only if the stored row is still PENDING or RUNNING, in
     * one conditional update. A terminal row is final: without the condition a body that finished
     * after its deadline wrote SUCCEEDED over the timeout, and a deadline sweep that read the row
     * a moment earlier wrote FAILED over a job that had just succeeded.
     *
     * @return whether the row was written
     */
    boolean updateIfLive(TenantContext tenant, Job job);

    /** @return the job, or empty if it does not exist <em>in this tenant</em>. */
    Optional<Job> findById(TenantContext tenant, UUID jobId);

    /**
     * Most recently created jobs of these projects first. The projects are a filter in the query,
     * not after it, so a page holds {@code limit} jobs the caller may read whenever that many exist.
     *
     * @param projectIds only jobs filed under one of these; empty means none
     * @param limit      maximum rows to return
     */
    List<Job> findRecent(TenantContext tenant, Collection<UUID> projectIds, int limit);

    /**
     * The project's PENDING or RUNNING jobs of these types, newest first, however many newer jobs
     * the project has: a gate that only looked at the newest few let a second compile through.
     */
    List<Job> findInFlight(TenantContext tenant, UUID projectId, Collection<String> jobTypes);

    /**
     * Fail every job the JVM left non-terminal, in <em>every</em> tenant.
     *
     * <p>The one method on this port that is deliberately not tenant-scoped. After a restart no
     * PENDING row can ever be dispatched (its after-commit hook died with the process) and no
     * RUNNING row has a thread behind it, so both are orphans whatever tenant owns them — and the
     * caller is startup code, which has no tenant to scope by. Rows already terminal are left
     * alone, which is what makes calling this twice harmless.
     *
     * @return how many rows were failed
     */
    int failOrphaned(String errorCode, String errorMessage, Instant finishedAt);

    /**
     * The PENDING or RUNNING jobs created before {@code cutoff}, in every tenant: the deadline
     * sweep's input. Tenant-blind for the startup sweep's reason — it runs on a scheduler thread
     * with no tenant bound, and an overdue job is overdue in whichever tenant owns it. Each row is
     * then ended through {@link #updateIfLive} under its own tenant.
     */
    List<Job> findLiveCreatedBefore(Instant cutoff);
}
