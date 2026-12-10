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
import edu.upc.dtak.aran.core.identity.ProjectAccess.EffectiveRole;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * The project policy for the five kinds of caller: not a member, viewer, editor, admin, and an
 * organization owner who is not a member. Each row of the roles table is one test.
 */
@DisplayName("ProjectAccess — who reads, changes and manages a project")
class ProjectAccessPolicyTest {

    private static final UUID TENANT = UUID.fromString("aaaaaaaa-0000-0000-0000-00000000000b");
    private static final TenantContext CTX = new TenantContext(TENANT.toString());

    private InMemoryProjectRepository projects;
    private InMemoryTenantRepository tenants;
    private ProjectService access;
    private Project project;
    private Project other;

    @BeforeEach
    void setUp() {
        projects = new InMemoryProjectRepository();
        tenants = new InMemoryTenantRepository();
        access = new ProjectService(projects, tenants, new AuditService(new RecordingAuditPort()),
                UncappedLicenses.create());
        AuthenticatedUser creator = join(TenantRole.MEMBER);
        project = access.createProject(creator, "papers", "");
        other = access.createProject(creator, "grants", "");
    }

    private AuthenticatedUser join(TenantRole role) {
        UUID userId = UUID.randomUUID();
        tenants.saveMembership(new Membership(UUID.randomUUID(), userId, TENANT, role, Instant.EPOCH));
        return new AuthenticatedUser(userId, "sub-" + userId, TENANT, role);
    }

    private AuthenticatedUser memberWith(ProjectRole role) {
        AuthenticatedUser user = join(TenantRole.MEMBER);
        projects.addMember(CTX, new ProjectMember(UUID.randomUUID(), project.id(), user.userId(),
                Instant.now(), role));
        return user;
    }

    @Test
    @DisplayName("not a member: every question is the 404 of a project that does not exist")
    void nonMember() {
        AuthenticatedUser stranger = join(TenantRole.MEMBER);
        String missing = "project not found: " + project.id();

        assertThatThrownBy(() -> access.requireReadable(stranger, project.id()))
                .isInstanceOf(ResourceNotFoundException.class).hasMessage(missing);
        assertThatThrownBy(() -> access.requireEditable(stranger, project.id()))
                .isInstanceOf(ResourceNotFoundException.class).hasMessage(missing);
        assertThatThrownBy(() -> access.requireAdmin(stranger, project.id()))
                .isInstanceOf(ResourceNotFoundException.class).hasMessage(missing);
        assertThatThrownBy(() -> access.roleOf(stranger, project.id()))
                .isInstanceOf(ResourceNotFoundException.class).hasMessage(missing);
        assertThat(access.readableProjectIds(stranger)).isEmpty();
        // The same words as an id that names nothing at all.
        UUID nothing = UUID.randomUUID();
        assertThatThrownBy(() -> access.requireReadable(stranger, nothing))
                .hasMessage("project not found: " + nothing);
    }

    @Test
    @DisplayName("viewer: reads; a change is 403 naming the editor role; managing members is 403")
    void viewer() {
        AuthenticatedUser viewer = memberWith(ProjectRole.VIEWER);

        assertThat(access.requireReadable(viewer, project.id()).id()).isEqualTo(project.id());
        assertThatThrownBy(() -> access.requireEditable(viewer, project.id()))
                .isInstanceOf(ProjectRoleRequiredException.class)
                .hasMessage("This needs the editor role in the project. You are a viewer.");
        assertThatThrownBy(() -> access.requireAdmin(viewer, project.id()))
                .isInstanceOf(ProjectRoleRequiredException.class)
                .hasMessage("This needs the admin role in the project. You are a viewer.");
        assertThat(access.roleOf(viewer, project.id())).isEqualTo(EffectiveRole.VIEWER);
        assertThat(access.readableProjectIds(viewer)).containsExactly(project.id());
    }

    @Test
    @DisplayName("editor: reads and changes; managing members is 403 naming the admin role")
    void editor() {
        AuthenticatedUser editor = memberWith(ProjectRole.EDITOR);

        access.requireReadable(editor, project.id());
        access.requireEditable(editor, project.id());
        assertThatThrownBy(() -> access.requireAdmin(editor, project.id()))
                .isInstanceOf(ProjectRoleRequiredException.class)
                .hasMessage("This needs the admin role in the project. You are an editor.");
        assertThat(access.roleOf(editor, project.id())).isEqualTo(EffectiveRole.EDITOR);
    }

    @Test
    @DisplayName("admin: reads, changes and manages members")
    void admin() {
        AuthenticatedUser admin = memberWith(ProjectRole.ADMIN);

        access.requireReadable(admin, project.id());
        access.requireEditable(admin, project.id());
        access.requireAdmin(admin, project.id());
        assertThat(access.roleOf(admin, project.id())).isEqualTo(EffectiveRole.ADMIN);
        assertThatThrownBy(() -> access.requireReadable(admin, other.id()))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    @DisplayName("owner, not a member: reads every project and manages its members; a change is 403 telling them to add themselves as an editor")
    void ownerOutside() {
        AuthenticatedUser owner = join(TenantRole.OWNER);

        access.requireReadable(owner, project.id());
        access.requireAdmin(owner, project.id());
        assertThatThrownBy(() -> access.requireEditable(owner, project.id()))
                .isInstanceOf(ProjectRoleRequiredException.class)
                .hasMessage("This needs the editor role in the project. As an organization owner you "
                        + "can read it and manage its members: add yourself as an editor first.");
        assertThat(access.roleOf(owner, project.id())).isEqualTo(EffectiveRole.OWNER_NOT_MEMBER);
        assertThat(access.readableProjectIds(owner)).containsExactlyInAnyOrder(project.id(), other.id());
        assertThat(access.listReadableProjects(owner))
                .extracting(ProjectService.ReadableProject::myRole)
                .containsOnly(EffectiveRole.OWNER_NOT_MEMBER);
    }

    @Test
    @DisplayName("owner who is a viewer member: their member role decides a change, the owner role still manages members")
    void ownerAsViewer() {
        AuthenticatedUser owner = join(TenantRole.OWNER);
        projects.addMember(CTX, new ProjectMember(UUID.randomUUID(), project.id(), owner.userId(),
                Instant.now(), ProjectRole.VIEWER));

        assertThatThrownBy(() -> access.requireEditable(owner, project.id()))
                .isInstanceOf(ProjectRoleRequiredException.class)
                .hasMessage("This needs the editor role in the project. You are a viewer.");
        access.requireAdmin(owner, project.id());
        assertThat(access.roleOf(owner, project.id())).isEqualTo(EffectiveRole.VIEWER);
    }

    @Test
    @DisplayName("another organization's owner reads nothing here")
    void otherTenantsOwner() {
        AuthenticatedUser foreign = new AuthenticatedUser(UUID.randomUUID(), "sub-x",
                UUID.randomUUID(), TenantRole.OWNER);

        assertThatThrownBy(() -> access.requireReadable(foreign, project.id()))
                .isInstanceOf(ResourceNotFoundException.class);
        assertThat(access.readableProjectIds(foreign)).isEmpty();
    }
}
