package edu.upc.dtak.aran.core.service;

import edu.upc.dtak.aran.core.domain.*;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.identity.ProjectAccess;
import edu.upc.dtak.aran.core.licensing.LicenseService;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

import edu.upc.dtak.aran.core.licensing.LicenseExpiredException;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Application service for {@link Project}s, and the implementation of {@link ProjectAccess}: the
 * one place that decides who reads, changes and manages a project.
 *
 * <p>The rules hold no matter which transport calls in:
 * <ul>
 *   <li><b>creator is server-set</b> — {@code createdBy} comes from the
 *       {@link AuthenticatedUser}, never from the request;</li>
 *   <li><b>the creator is the project's admin</b> — creating a project also inserts the creator's
 *       {@link ProjectMember} row as {@link ProjectRole#ADMIN}, in the <em>same transaction</em>;</li>
 *   <li><b>a project keeps an admin</b> — removing or demoting its last one is refused;</li>
 *   <li><b>cross-tenant isolation on writes</b> — any user id taken from a
 *       request body (e.g. when adding a project member) is verified to have
 *       a {@link Membership} in the caller's tenant
 *       before being persisted. Without this check, the caller could grant
 *       project access to arbitrary user ids — including users from other
 *       tenants or non-existent ones.</li>
 *   <li><b>license gates on mutations</b> — every mutating method passes
 *       through {@link LicenseService}: a read-only-mode check first, then
 *       the relevant quota gate (project limit on create, no quota on
 *       member changes since the user already counted against {@code maxUsers}
 *       when their membership was inserted).</li>
 * </ul>
 */
@Service
@NullMarked
public class ProjectService implements ProjectAccess {

    private final ProjectRepository projects;
    private final TenantRepository tenants;
    private final AuditService audit;
    private final LicenseService licensing;

    public ProjectService(ProjectRepository projects, TenantRepository tenants,
                          AuditService audit, LicenseService licensing) {
        this.projects = projects;
        this.tenants = tenants;
        this.audit = audit;
        this.licensing = licensing;
    }

    /** A readable project with the caller's effective role in it — the project list's rows. */
    public record ReadableProject(Project project, EffectiveRole myRole) {
    }

    /**
     * Create a project within the caller's current tenant and add the caller
     * as its admin — atomically.
     *
     * @param caller      the resolved, tenant-scoped caller
     * @param name        project name (must be non-blank)
     * @param description project description (may be empty, not null)
     * @return the created project
     */
    @Transactional
    public Project createProject(AuthenticatedUser caller, String name, String description) {
        return createProject(caller, name, description, "#4945FF", "PRIVATE");
    }

    @Transactional
    public Project createProject(AuthenticatedUser caller, String name, String description, String color, String privacy) {
        // License gates run first — cheap, and fail fast before any work.
        licensing.requireMutationsAllowed(caller);
        licensing.requireWithinProjectLimit(caller);

        TenantContext tenant = caller.tenant();

        Project project = projects.save(tenant, new Project(
                UUID.randomUUID(),
                caller.tenantId(),
                name,
                description,
                caller.userId(),       // creator is server-set, never trusted from input
                Instant.now(),
                color,
                privacy,
                "ACTIVE",
                0
        ));

        // Same transaction as the save above: a project without its admin is one only an owner
        // could ever manage again.
        projects.addMember(tenant, new ProjectMember(
                UUID.randomUUID(),
                project.id(),
                caller.userId(),
                Instant.now(),
                ProjectRole.ADMIN
        ));

        // Audit — also same transaction. An audit row without the action it
        // audits, or vice versa, would defeat the point of the trail.
        audit.projectCreated(caller, project.id(), project.name());

        return project;
    }

    /**
     * Every project the caller may read, with their role in each: their own projects, and for an
     * organization owner every project of the organization. Two reads, not one per project.
     */
    @Transactional(readOnly = true)
    public List<ReadableProject> listReadableProjects(AuthenticatedUser caller) {
        TenantContext tenant = caller.tenant();
        Map<UUID, ProjectRole> roles = projects.findMembershipsOf(tenant, caller.userId()).stream()
                .collect(Collectors.toMap(ProjectMember::projectId, ProjectMember::role));
        List<Project> readable = caller.canAdministerTenant()
                ? projects.findAll(tenant)
                : projects.findAllVisibleToUser(tenant, caller.userId());
        return readable.stream()
                .map(p -> new ReadableProject(p, effective(roles.get(p.id()))))
                .toList();
    }

    /**
     * Every project of the caller's organization under its handle. Built over all of them, not
     * the caller's readable ones, so the handle a member sees is the one an owner sees.
     */
    @Transactional(readOnly = true)
    public ProjectHandles handles(AuthenticatedUser caller) {
        return ProjectHandles.of(projects.findAll(caller.tenant()));
    }

    @Override
    @Transactional(readOnly = true)
    public Set<UUID> readableProjectIds(AuthenticatedUser caller) {
        TenantContext tenant = caller.tenant();
        List<Project> readable = caller.canAdministerTenant()
                ? projects.findAll(tenant)
                : projects.findAllVisibleToUser(tenant, caller.userId());
        return readable.stream().map(Project::id).collect(Collectors.toUnmodifiableSet());
    }

    @Override
    @Transactional(readOnly = true)
    public Project requireReadable(AuthenticatedUser caller, UUID projectId) {
        return resolve(caller, projectId).project();
    }

    @Override
    @Transactional(readOnly = true)
    public Project requireEditable(AuthenticatedUser caller, UUID projectId) {
        Resolved resolved = resolve(caller, projectId);
        ProjectRole role = resolved.role();
        if (role != null && role.canChange()) {
            return resolved.project();
        }
        throw new ProjectRoleRequiredException(role == null
                ? "This needs the editor role in the project. As an organization owner you can read "
                        + "it and manage its members: add yourself as an editor first."
                : "This needs the editor role in the project. You are a viewer.");
    }

    @Override
    @Transactional(readOnly = true)
    public Project requireAdmin(AuthenticatedUser caller, UUID projectId) {
        Resolved resolved = resolve(caller, projectId);
        ProjectRole role = resolved.role();
        if (role == ProjectRole.ADMIN || caller.canAdministerTenant()) {
            return resolved.project();
        }
        throw new ProjectRoleRequiredException("This needs the admin role in the project. You are "
                + (role == ProjectRole.EDITOR ? "an editor." : "a viewer."));
    }

    @Override
    @Transactional(readOnly = true)
    public EffectiveRole roleOf(AuthenticatedUser caller, UUID projectId) {
        return effective(resolve(caller, projectId).role());
    }

    /** The project and the caller's member role in it (null for an owner who is not a member). */
    private record Resolved(Project project, @Nullable ProjectRole role) {
    }

    /**
     * The project when the caller may read it: as a member, or as an organization owner.
     *
     * @throws ResourceNotFoundException otherwise — in the same words whether the project does not
     *         exist or exists and is not the caller's to read
     */
    private Resolved resolve(AuthenticatedUser caller, UUID projectId) {
        TenantContext tenant = caller.tenant();
        Project project = projects.findById(tenant, projectId).orElse(null);
        ProjectRole role = project == null ? null
                : projects.findMember(tenant, projectId, caller.userId()).map(ProjectMember::role).orElse(null);
        if (project == null || (role == null && !caller.canAdministerTenant())) {
            throw new ResourceNotFoundException("project not found: " + projectId);
        }
        return new Resolved(project, role);
    }

    /** A member role as the caller's effective role; no role is how an owner outside reads. */
    private static EffectiveRole effective(@Nullable ProjectRole role) {
        return role == null ? EffectiveRole.OWNER_NOT_MEMBER : EffectiveRole.valueOf(role.name());
    }

    /**
     * Add a member to a project with a role.
     *
     * <p>Authorization (in order of cheapness, each failing fast):
     * <ol>
     *   <li>License must allow mutations (not expired / suspended).</li>
     *   <li>The caller must be an admin of the project or an organization owner
     *       ({@link #requireAdmin}).</li>
     *   <li>The target user must hold a {@link Membership}
     *       in the caller's tenant — prevents granting access to users from
     *       other tenants or to fabricated ids. Reported as 404 (not 403) so
     *       the caller cannot probe which user ids exist in the tenant.</li>
     * </ol>
     *
     * <p>Adding someone who is already a member changes nothing and answers their stored row, role
     * included: a role is changed with {@link #setMemberRole}, never as a side effect of an add.
     *
     * <p>Note there is <em>no</em> {@code requireWithinUserLimit} call here:
     * adding a project member does not add a tenant user. The quota fires
     * when a tenant {@code Membership} is inserted (see
     * {@code TenantAdminService}), not when project membership is granted.
     *
     * @throws LicenseExpiredException      if the tenant is in read-only mode
     * @throws ProjectRoleRequiredException if the caller reads the project and may not manage it
     * @throws ResourceNotFoundException    if the caller may not read the project, or the target
     *                                      user has no membership in the tenant
     */
    @Transactional
    public ProjectMember addMember(AuthenticatedUser caller, UUID projectId, UUID newMemberUserId,
                                   ProjectRole role) {
        licensing.requireMutationsAllowed(caller);
        TenantContext tenant = caller.tenant();
        requireAdmin(caller, projectId);

        tenants.findMembership(newMemberUserId, caller.tenantId())
                .orElseThrow(() -> new ResourceNotFoundException(
                        "user is not a member of this organization: " + newMemberUserId));

        ProjectMember existing = projects.findMember(tenant, projectId, newMemberUserId).orElse(null);
        if (existing != null) {
            return existing;
        }
        ProjectMember added = projects.addMember(tenant, new ProjectMember(
                UUID.randomUUID(),
                projectId,
                newMemberUserId,
                Instant.now(),
                role
        ));

        audit.projectMemberAdded(caller, projectId, newMemberUserId, role);
        return added;
    }

    /**
     * Change a member's role, under {@link #addMember}'s gates.
     *
     * @throws ResourceNotFoundException if the user is not a member of the project
     * @throws ConflictException         {@code LAST_PROJECT_ADMIN} when it would demote the
     *                                   project's last admin
     */
    @Transactional
    public ProjectMember setMemberRole(AuthenticatedUser caller, UUID projectId, UUID memberUserId,
                                       ProjectRole role) {
        licensing.requireMutationsAllowed(caller);
        TenantContext tenant = caller.tenant();
        // Locked before any member row is read: a row read first stays in this transaction as it
        // was, so a concurrent demotion (of the caller or of the other admin) would go unseen.
        projects.lockForMemberChange(tenant, projectId);
        requireAdmin(caller, projectId);

        List<ProjectMember> members = projects.findMembers(tenant, projectId);
        ProjectMember member = members.stream().filter(m -> m.userId().equals(memberUserId))
                .findFirst()
                .orElseThrow(() -> new ResourceNotFoundException(
                        "user is not a member of this project: " + memberUserId));
        if (member.role() == role) {
            return member;
        }
        if (member.role() == ProjectRole.ADMIN) {
            requireAnotherAdmin(members, memberUserId);
        }
        projects.setRole(tenant, projectId, memberUserId, role);
        audit.projectMemberRoleChanged(caller, projectId, memberUserId, member.role(), role);
        return new ProjectMember(member.id(), member.projectId(), member.userId(), member.addedAt(), role);
    }

    /**
     * Remove a member from a project, under {@link #addMember}'s gates.
     *
     * @throws ResourceNotFoundException if the user is not a member of the project
     * @throws ConflictException         {@code LAST_PROJECT_ADMIN} when it would remove the
     *                                   project's last admin
     */
    @Transactional
    public void removeMember(AuthenticatedUser caller, UUID projectId, UUID memberUserId) {
        licensing.requireMutationsAllowed(caller);
        TenantContext tenant = caller.tenant();
        // Locked before any member row is read: a row read first stays in this transaction as it
        // was, so a concurrent demotion (of the caller or of the other admin) would go unseen.
        projects.lockForMemberChange(tenant, projectId);
        requireAdmin(caller, projectId);

        List<ProjectMember> members = projects.findMembers(tenant, projectId);
        ProjectMember member = members.stream().filter(m -> m.userId().equals(memberUserId))
                .findFirst()
                .orElseThrow(() -> new ResourceNotFoundException(
                        "user is not a member of this project: " + memberUserId));
        if (member.role() == ProjectRole.ADMIN) {
            requireAnotherAdmin(members, memberUserId);
        }

        projects.removeMember(tenant, projectId, memberUserId);
        audit.projectMemberRemoved(caller, projectId, memberUserId);
    }

    /**
     * A project keeps an admin: without one only an owner could manage it, and a member asking
     * who to turn to would have nobody in the project to ask.
     */
    private static void requireAnotherAdmin(List<ProjectMember> members, UUID leavingAdmin) {
        boolean another = members.stream()
                .anyMatch(m -> m.role() == ProjectRole.ADMIN && !m.userId().equals(leavingAdmin));
        if (!another) {
            throw new ConflictException(ConflictException.LAST_PROJECT_ADMIN,
                    "This is the project's last admin. Make another member an admin first. "
                            + "Nothing was changed.");
        }
    }

    /**
     * List the members of a project the caller may read, each with their role.
     *
     * @throws ResourceNotFoundException if the caller may not read the project
     */
    @Transactional(readOnly = true)
    public List<ProjectMember> listMembers(AuthenticatedUser caller, UUID projectId) {
        TenantContext tenant = caller.tenant();
        requireReadable(caller, projectId);
        return projects.findMembers(tenant, projectId);
    }
}
