package edu.upc.dtak.aran.core.service;

import edu.upc.dtak.aran.core.domain.Membership;
import edu.upc.dtak.aran.core.domain.Project;
import edu.upc.dtak.aran.core.domain.ProjectMember;
import edu.upc.dtak.aran.core.domain.ProjectRole;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.fake.InMemoryProjectRepository;
import edu.upc.dtak.aran.core.fake.InMemoryTenantRepository;
import edu.upc.dtak.aran.core.fake.RecordingAuditPort;
import edu.upc.dtak.aran.core.fake.UncappedLicenses;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * Managing a project's members: an admin of the project or an organization owner adds, re-roles
 * and removes them, each recorded, and a project always keeps an admin.
 */
@DisplayName("ProjectService — project members and their roles")
class ProjectServiceMembersTest {

    private static final UUID TENANT = UUID.fromString("aaaaaaaa-0000-0000-0000-00000000000a");
    private static final TenantContext CTX = new TenantContext(TENANT.toString());

    private InMemoryProjectRepository projects;
    private InMemoryTenantRepository tenants;
    private RecordingAuditPort auditTrail;
    private ProjectService service;
    private AuthenticatedUser creator;
    private AuthenticatedUser owner;
    private UUID ana;
    private Project project;

    @BeforeEach
    void setUp() {
        projects = new InMemoryProjectRepository();
        tenants = new InMemoryTenantRepository();
        auditTrail = new RecordingAuditPort();
        service = new ProjectService(projects, tenants, new AuditService(auditTrail),
                UncappedLicenses.create());

        creator = join(TenantRole.MEMBER);
        owner = join(TenantRole.OWNER);
        ana = join(TenantRole.MEMBER).userId();
        project = service.createProject(creator, "papers", "");
    }

    private AuthenticatedUser join(TenantRole role) {
        UUID userId = UUID.randomUUID();
        tenants.saveMembership(new Membership(UUID.randomUUID(), userId, TENANT, role,
                Instant.EPOCH));
        return new AuthenticatedUser(userId, "sub-" + userId, TENANT, role);
    }

    private AuthenticatedUser as(UUID userId) {
        return new AuthenticatedUser(userId, "sub-" + userId, TENANT, TenantRole.MEMBER);
    }

    private ProjectRole roleOf(UUID userId) {
        return projects.findMember(CTX, project.id(), userId).map(ProjectMember::role).orElseThrow();
    }

    @Test
    @DisplayName("a project's handle is the same for a member who reads one project as for an owner who reads both")
    void handlesDoNotMoveWithMembership() {
        // Created after "papers" and normalising alike: its handle is papers_2 for everyone,
        // including ana, who will read only this one.
        Project second = service.createProject(owner, "PAPERS", "");
        service.addMember(owner, second.id(), ana, ProjectRole.VIEWER);

        assertThat(service.readableProjectIds(as(ana))).containsExactly(second.id());
        assertThat(service.handles(as(ana)).handleOf(second.id())).isEqualTo("papers_2");
        assertThat(service.handles(owner).handleOf(second.id())).isEqualTo("papers_2");
        assertThat(service.handles(owner).handleOf(project.id())).isEqualTo("papers");
    }

    @Test
    @DisplayName("the creator of a project is its admin")
    void creatorIsAdmin() {
        assertThat(roleOf(creator.userId())).isEqualTo(ProjectRole.ADMIN);
    }

    @Test
    @DisplayName("an admin adds a member with a role, who then reads the project, and the trail records the role")
    void addWithRole() {
        service.addMember(creator, project.id(), ana, ProjectRole.EDITOR);

        assertThat(roleOf(ana)).isEqualTo(ProjectRole.EDITOR);
        assertThat(service.readableProjectIds(as(ana))).containsExactly(project.id());
        assertThat(auditTrail.withAction("project.member.added")).singleElement()
                .satisfies(e -> assertThat(e.metadata())
                        .containsEntry("addedUserId", ana.toString())
                        .containsEntry("role", "EDITOR"));
    }

    @Test
    @DisplayName("adding someone who is already a member keeps their role: a role changes only through a role change")
    void addingAMemberAgainKeepsTheRole() {
        service.addMember(creator, project.id(), ana, ProjectRole.VIEWER);

        ProjectMember again = service.addMember(creator, project.id(), ana, ProjectRole.ADMIN);

        assertThat(again.role()).isEqualTo(ProjectRole.VIEWER);
        assertThat(roleOf(ana)).isEqualTo(ProjectRole.VIEWER);
    }

    @Test
    @DisplayName("an admin changes a member's role, and the trail records it from and to")
    void changeRole() {
        service.addMember(creator, project.id(), ana, ProjectRole.VIEWER);

        ProjectMember changed = service.setMemberRole(creator, project.id(), ana, ProjectRole.EDITOR);

        assertThat(changed.role()).isEqualTo(ProjectRole.EDITOR);
        assertThat(roleOf(ana)).isEqualTo(ProjectRole.EDITOR);
        assertThat(auditTrail.withAction("project.member.role_changed")).singleElement()
                .satisfies(e -> {
                    assertThat(e.targetId()).isEqualTo(project.id());
                    assertThat(e.metadata()).containsEntry("userId", ana.toString())
                            .containsEntry("from", "VIEWER").containsEntry("to", "EDITOR");
                });
    }

    @Test
    @DisplayName("demoting the project's last admin is a 409 LAST_PROJECT_ADMIN, and nothing changes")
    void lastAdminCannotBeDemoted() {
        assertThatThrownBy(() -> service.setMemberRole(creator, project.id(), creator.userId(),
                ProjectRole.EDITOR))
                .isInstanceOfSatisfying(ConflictException.class,
                        e -> assertThat(e.errorCode()).isEqualTo(ConflictException.LAST_PROJECT_ADMIN));
        assertThat(roleOf(creator.userId())).isEqualTo(ProjectRole.ADMIN);
        assertThat(auditTrail.withAction("project.member.role_changed")).isEmpty();
    }

    @Test
    @DisplayName("removing the project's last admin is a 409 LAST_PROJECT_ADMIN, even with other members")
    void lastAdminCannotBeRemoved() {
        service.addMember(creator, project.id(), ana, ProjectRole.EDITOR);

        assertThatThrownBy(() -> service.removeMember(owner, project.id(), creator.userId()))
                .isInstanceOfSatisfying(ConflictException.class,
                        e -> assertThat(e.errorCode()).isEqualTo(ConflictException.LAST_PROJECT_ADMIN));
        assertThat(projects.findMembers(CTX, project.id())).hasSize(2);
    }

    @Test
    @DisplayName("with a second admin, the first may be demoted and removed")
    void secondAdminLetsTheFirstGo() {
        service.addMember(creator, project.id(), ana, ProjectRole.ADMIN);

        service.setMemberRole(as(ana), project.id(), creator.userId(), ProjectRole.VIEWER);
        service.removeMember(as(ana), project.id(), creator.userId());

        assertThat(projects.findMembers(CTX, project.id())).extracting(ProjectMember::userId)
                .containsExactly(ana);
    }

    @Test
    @DisplayName("an owner outside the project adds, re-roles and removes members without joining it")
    void ownerOutsideManagesMembers() {
        service.addMember(owner, project.id(), ana, ProjectRole.VIEWER);
        service.setMemberRole(owner, project.id(), ana, ProjectRole.ADMIN);
        service.setMemberRole(owner, project.id(), creator.userId(), ProjectRole.EDITOR);
        service.removeMember(owner, project.id(), creator.userId());

        assertThat(projects.findMembers(CTX, project.id())).extracting(ProjectMember::userId)
                .containsExactly(ana);
        assertThat(projects.findMember(CTX, project.id(), owner.userId())).isEmpty();
    }

    @Test
    @DisplayName("an editor cannot manage members: 403 naming the admin role")
    void editorCannotManage() {
        service.addMember(creator, project.id(), ana, ProjectRole.EDITOR);
        UUID bo = join(TenantRole.MEMBER).userId();

        assertThatThrownBy(() -> service.addMember(as(ana), project.id(), bo, ProjectRole.VIEWER))
                .isInstanceOf(ProjectRoleRequiredException.class)
                .hasMessage("This needs the admin role in the project. You are an editor.");
        assertThatThrownBy(() -> service.removeMember(as(ana), project.id(), creator.userId()))
                .isInstanceOf(ProjectRoleRequiredException.class);
        assertThatThrownBy(() -> service.setMemberRole(as(ana), project.id(), ana, ProjectRole.ADMIN))
                .isInstanceOf(ProjectRoleRequiredException.class);
    }

    @Test
    @DisplayName("a member of the organization outside the project gets the 404 of a project that does not exist")
    void nonMemberIsNotFound() {
        assertThatThrownBy(() -> service.addMember(as(ana), project.id(), ana, ProjectRole.ADMIN))
                .isInstanceOf(ResourceNotFoundException.class)
                .hasMessage("project not found: " + project.id());
        assertThatThrownBy(() -> service.listMembers(as(ana), project.id()))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    @DisplayName("a viewer reads the member list with each role")
    void viewerReadsMembers() {
        service.addMember(creator, project.id(), ana, ProjectRole.VIEWER);

        assertThat(service.listMembers(as(ana), project.id()))
                .extracting(ProjectMember::userId, ProjectMember::role)
                .containsExactlyInAnyOrder(
                        org.assertj.core.groups.Tuple.tuple(creator.userId(), ProjectRole.ADMIN),
                        org.assertj.core.groups.Tuple.tuple(ana, ProjectRole.VIEWER));
    }

    @Test
    @DisplayName("removing someone who is not a member is a not-found, not a silent success")
    void removingANonMember() {
        UUID stranger = join(TenantRole.MEMBER).userId();

        assertThatThrownBy(() -> service.removeMember(creator, project.id(), stranger))
                .isInstanceOf(ResourceNotFoundException.class);
        assertThat(auditTrail.withAction("project.member.removed")).isEmpty();
    }

    @Test
    @DisplayName("an admin removes a member, who then no longer reads the project, and the trail says so")
    void removeTakesAccessAway() {
        service.addMember(creator, project.id(), ana, ProjectRole.EDITOR);

        service.removeMember(creator, project.id(), ana);

        assertThat(service.readableProjectIds(as(ana))).isEmpty();
        assertThat(auditTrail.withAction("project.member.removed")).singleElement()
                .satisfies(e -> assertThat(e.metadata()).containsEntry("removedUserId", ana.toString()));
    }
}
