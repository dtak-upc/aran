package edu.upc.dtak.aran.core.service;

import edu.upc.dtak.aran.core.domain.Membership;
import edu.upc.dtak.aran.core.domain.Project;
import edu.upc.dtak.aran.core.domain.ProjectMember;
import edu.upc.dtak.aran.core.domain.ProjectRepository;
import edu.upc.dtak.aran.core.domain.ProjectRole;
import edu.upc.dtak.aran.core.domain.TenantRepository;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.Collection;
import java.util.Comparator;
import java.util.List;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * What ending a membership ends — one definition for an owner's removal
 * ({@link TenantMemberService#removeMember}) and a member's own leave
 * ({@link TenantOwnerService#leaveCurrentTenant}), which must not drift apart (UI-OD9).
 *
 * <p>The membership goes, every API token the person holds is revoked, and their project
 * member rows are dropped, so re-adding the same email later restores none of them.
 *
 * <p><b>No project is left without an admin.</b> {@link ProjectService#removeMember} refuses to
 * remove a project's last admin, and dropping every row at once must not do it for many. So before
 * the rows go, each project the departing person is the <em>only</em> admin of is handed to the
 * custodians the caller names, as admins: the acting owner on a removal, the organization's owners
 * on a leave. This is Google Workspace's "transfer data" step on deleting a user. An owner could
 * manage such a project without it, but its editors would be left with no admin to turn to.
 */
@Service
@NullMarked
public class MemberDepartureService {

    /** A project named in a result, so the caller can say which ones changed hands. */
    public record ProjectRef(UUID id, String name) {}

    /**
     * What a departure took away and what it handed over.
     *
     * @param projectsHandedOver projects the departing person was the only admin of, whose
     *                           custodians are now admins — sorted by name
     */
    public record Departure(int tokensRevoked, int projectAccessRemoved,
                            List<ProjectRef> projectsHandedOver) {}

    private final TenantRepository tenants;
    private final ApiTokenService tokens;
    private final ProjectRepository projects;
    private final AuditService audit;

    public MemberDepartureService(TenantRepository tenants, ApiTokenService tokens,
                                  ProjectRepository projects, AuditService audit) {
        this.tenants = tenants;
        this.tokens = tokens;
        this.projects = projects;
        this.audit = audit;
    }

    /**
     * End {@code membership}, in the caller's transaction.
     *
     * @param custodians who takes over a project only the departing person belongs to. Must not
     *                   be empty when such a project exists: that departure is refused rather
     *                   than allowed to orphan the project.
     * @throws AccessDeniedException when a project would be orphaned and nobody can take it over
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public Departure depart(AuthenticatedUser actor, Membership membership,
                            Collection<UUID> custodians) {
        TenantContext tenant = TenantContext.of(membership.tenantId());
        UUID leaving = membership.userId();

        // The lock a role change and a project-member removal take. Without it this reads a
        // project's members while a demotion of its other admin is uncommitted, hands nothing
        // over, and the two commits together leave the project with no admin. In id order, so
        // two departures cannot wait on each other.
        List<Project> theirProjects = projects.findAllVisibleToUser(tenant, leaving).stream()
                .sorted(Comparator.comparing(Project::id))
                .toList();
        theirProjects.forEach(p -> projects.lockForMemberChange(tenant, p.id()));

        List<Project> leftWithoutAdmin = theirProjects.stream()
                .filter(p -> projects.findMembers(tenant, p.id()).stream()
                        .noneMatch(m -> m.role() == ProjectRole.ADMIN && !m.userId().equals(leaving)))
                .sorted(Comparator.comparing(Project::name, String.CASE_INSENSITIVE_ORDER))
                .toList();
        List<UUID> takers = custodians.stream().filter(id -> !id.equals(leaving)).distinct()
                .toList();
        if (!leftWithoutAdmin.isEmpty() && takers.isEmpty()) {
            throw new AccessDeniedException("nobody else administers "
                    + names(leftWithoutAdmin) + " and this organization has no other owner to hand "
                    + "them to; contact platform support");
        }

        for (Project project : leftWithoutAdmin) {
            for (UUID taker : takers) {
                // A custodian who already reads the project as a viewer or editor is promoted,
                // not skipped: addMember leaves an existing row's role as it was.
                if (projects.findMember(tenant, project.id(), taker).isPresent()) {
                    projects.setRole(tenant, project.id(), taker, ProjectRole.ADMIN);
                } else {
                    projects.addMember(tenant, new ProjectMember(UUID.randomUUID(), project.id(),
                            taker, Instant.now(), ProjectRole.ADMIN));
                }
                audit.projectHandedOver(actor, project.id(), taker, leaving);
            }
        }

        tenants.deleteMembership(membership.id());
        int tokensRevoked = tokens.revokeAllFor(tenant, leaving);
        int projectAccessRemoved = projects.removeAllMembershipsOf(tenant, leaving);
        audit.tenantMemberRemoved(actor, leaving, tokensRevoked, projectAccessRemoved,
                leftWithoutAdmin.size());

        return new Departure(tokensRevoked, projectAccessRemoved,
                leftWithoutAdmin.stream().map(p -> new ProjectRef(p.id(), p.name())).toList());
    }

    private static String names(List<Project> projects) {
        return String.join(", ", projects.stream().map(p -> "'" + p.name() + "'").toList());
    }
}
