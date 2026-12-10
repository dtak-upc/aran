package edu.upc.dtak.aran.core.domain;

import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;

/**
 * Persistence <em>port</em> for {@link Project} and its {@link ProjectMember}
 * visibility rows.
 *
 * <p>This port <strong>is</strong> tenant-scoped: every method takes an
 * explicit {@link TenantContext}, and the adapter names it in each query — there
 * is no tenant-agnostic read of a project.
 *
 * <p>The {@code *VisibleTo*} methods restrict to projects the given user has a
 * {@link ProjectMember} row for, whatever its role. They answer "is a member", not "may read":
 * an organization owner reads every project without a row, and that rule lives in
 * {@code ProjectAccess} alone.
 */
@NullMarked
public interface ProjectRepository {

    /**
     * Find a project by id within the given tenant — <em>without</em> applying
     * the project-membership visibility check.
     *
     * <p>Use this only where the caller has already established the acting
     * user's right to read it ({@code ProjectAccess}), or for tenant-administration paths.
     */
    Optional<Project> findById(TenantContext tenant, UUID projectId);

    /**
     * Find a project by id within the given tenant, but only if {@code userId}
     * has a {@link ProjectMember} row for it. Returns empty both when the
     * project does not exist and when the user is not a member — callers must
     * not distinguish the two (no information leak).
     */
    Optional<Project> findVisibleToUser(TenantContext tenant, UUID projectId, UUID userId);

    /**
     * List every project in the tenant that {@code userId} has a {@link ProjectMember} row for.
     */
    List<Project> findAllVisibleToUser(TenantContext tenant, UUID userId);

    /** Every project of the tenant, newest first — what an organization owner reads. */
    List<Project> findAll(TenantContext tenant);

    /**
     * Lock the project's row until the transaction ends. A member change that counts the
     * project's admins takes it first: without it two admins demoting each other at once both
     * see another admin and the project is left with none.
     */
    void lockForMemberChange(TenantContext tenant, UUID projectId);

    /** {@code userId}'s member row in one of the tenant's projects, when there is one. */
    Optional<ProjectMember> findMember(TenantContext tenant, UUID projectId, UUID userId);

    /** Every member row {@code userId} holds in the tenant's projects. */
    List<ProjectMember> findMembershipsOf(TenantContext tenant, UUID userId);

    /**
     * Change a member's role.
     *
     * @return whether a row was changed — false when the user is not a member of the project
     */
    boolean setRole(TenantContext tenant, UUID projectId, UUID userId, ProjectRole role);

    /**
     * Persist (insert or update) a project.
     *
     * <p>Callers are responsible for also creating the creator's
     * {@link ProjectMember} row via {@link #addMember} — the service layer does
     * both in one transaction so the "creator can always see their project"
     * invariant holds.
     */
    Project save(TenantContext tenant, Project project);

    /**
     * Add a {@link ProjectMember} row with its role. Idempotent: adding an existing member is a
     * no-op that returns the stored row, whose role is left as it was.
     *
     * @throws IllegalArgumentException if the project is not this tenant's
     */
    ProjectMember addMember(TenantContext tenant, ProjectMember member);

    /**
     * List the members (visibility rows) of a project — none for a project that is
     * not this tenant's.
     */
    List<ProjectMember> findMembers(TenantContext tenant, UUID projectId);

    /**
     * Remove {@code userId}'s visibility row for one project.
     *
     * @return whether a row was removed — false when the user was not a member
     */
    boolean removeMember(TenantContext tenant, UUID projectId, UUID userId);

    /**
     * Remove every project visibility row {@code userId} holds in this tenant — what removing
     * them from the tenant does, so re-adding the same email later restores sign-in without
     * silently restoring every project they could once see (UI-OD9).
     *
     * @return how many rows were removed
     */
    int removeAllMembershipsOf(TenantContext tenant, UUID userId);
}
