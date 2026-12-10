package edu.upc.dtak.aran.app.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import edu.upc.dtak.aran.app.identity.CurrentUserResolver;
import edu.upc.dtak.aran.app.web.dto.SchemaVersionDtos.VersionSummary;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.service.AuditService;
import edu.upc.dtak.aran.core.identity.ProjectAccess;
import edu.upc.dtak.aran.core.service.ConflictException;
import edu.upc.dtak.aran.core.service.IdentityService;
import edu.upc.dtak.aran.core.service.IntegrationModelService;
import edu.upc.dtak.aran.core.service.PromoteConflictException;
import edu.upc.dtak.aran.core.service.PromoteImpactService;
import edu.upc.dtak.aran.core.service.ProjectRoleRequiredException;
import edu.upc.dtak.aran.core.service.ResourceNotFoundException;
import edu.upc.dtak.aran.core.service.SchemaDiffService;
import edu.upc.dtak.aran.core.service.SchemaVersionService;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * UI Tier C1, audit J4-F18: the version history showed a user id where a person reads a name.
 * Each row carries its author's display name, looked up once per distinct author. The history is
 * one project's: an outsider is told the project does not exist, a viewer reads it and may restore
 * nothing, and restoring needs the editor role in the version's own project.
 */
@DisplayName("The schema version history is one project's and names each version's author")
class SchemaVersionControllerTest {

    private final UUID tenantId = UUID.randomUUID();
    private final UUID ada = UUID.randomUUID();
    private final UUID gone = UUID.randomUUID();
    private final UUID project = UUID.randomUUID();
    private final AuthenticatedUser caller = new AuthenticatedUser(ada, "sub", tenantId, TenantRole.OWNER);
    private final AuthenticatedUser member = new AuthenticatedUser(ada, "sub", tenantId, TenantRole.MEMBER);

    private GraphVersion version(UUID projectId, int number, String status, UUID createdBy) {
        return new GraphVersion(UUID.randomUUID(), tenantId, projectId, number, status, Instant.now(), createdBy,
                null, null);
    }

    private final IntegrationModelService models = mock(IntegrationModelService.class);
    private final PromoteImpactService impacts = mock(PromoteImpactService.class);

    private SchemaVersionController controller(AuthenticatedUser who, SchemaVersionService versions,
                                               IdentityService identity, ProjectAccess access) {
        CurrentUserResolver currentUser = mock(CurrentUserResolver.class);
        when(currentUser.require()).thenReturn(who);
        return new SchemaVersionController(versions, mock(SchemaDiffService.class), currentUser,
                mock(AuditService.class), identity, access, models, impacts);
    }

    @Test
    @DisplayName("a draft is offered for promote only when the server would accept it, with the refusal's sentence otherwise")
    void promoteIsOfferedWhereItIsAccepted() {
        GraphVersion replaced = version(project, 3, "DRAFT", ada);
        GraphVersion newest = version(project, 4, "DRAFT", ada);
        SchemaVersionService versions = mock(SchemaVersionService.class);
        when(versions.list(any(), eq(project))).thenReturn(List.of(newest, replaced));
        ConflictException superseded = new PromoteConflictException(PromoteConflictException.DRAFT_SUPERSEDED,
                "This draft was superseded by a newer compile.");
        when(models.promoteRefusal(any(), eq(replaced))).thenReturn(Optional.of(superseded));
        when(models.promoteRefusal(any(), eq(newest))).thenReturn(Optional.empty());

        List<VersionSummary> rows = controller(member, versions, mock(IdentityService.class),
                mock(ProjectAccess.class)).list(project);

        assertThat(rows).extracting(VersionSummary::canPromote).containsExactly(true, false);
        assertThat(rows).extracting(VersionSummary::promoteRefusal)
                .containsExactly(null, "This draft was superseded by a newer compile.");
    }

    @Test
    @DisplayName("a viewer is offered no promote, and reads the role refusal the promote itself would give")
    void aViewerIsOfferedNoPromote() {
        GraphVersion draft = version(project, 2, "DRAFT", ada);
        SchemaVersionService versions = mock(SchemaVersionService.class);
        when(versions.list(any(), eq(project))).thenReturn(List.of(draft));
        when(models.promoteRefusal(any(), any())).thenReturn(Optional.empty());
        ProjectAccess viewer = mock(ProjectAccess.class);
        doThrow(new ProjectRoleRequiredException("This needs the editor role in the project. You are a viewer."))
                .when(viewer).requireEditable(member, project);

        assertThat(controller(member, versions, mock(IdentityService.class), viewer).list(project))
                .singleElement().satisfies(row -> {
                    assertThat(row.canPromote()).isFalse();
                    assertThat(row.promoteRefusal()).isEqualTo("This needs the editor role in the project. You are a viewer.");
                });
    }

    @Test
    @DisplayName("a row carries its author's display name, and none for an author whose account is gone")
    void namesAuthors() {
        SchemaVersionService versions = mock(SchemaVersionService.class);
        when(versions.list(any(), eq(project))).thenReturn(List.of(
                version(project, 3, "ACTIVE", ada), version(project, 2, "HISTORICAL", gone),
                version(project, 1, "HISTORICAL", null)));
        IdentityService identity = mock(IdentityService.class);
        when(identity.displayNames(anyCollection())).thenReturn(Map.of(ada, "Ada Lovelace"));

        List<VersionSummary> rows = controller(caller, versions, identity, mock(ProjectAccess.class)).list(project);

        assertThat(rows).extracting(VersionSummary::createdByName)
                .containsExactly("Ada Lovelace", null, null);
        assertThat(rows.get(0).createdBy()).isEqualTo(ada.toString());
    }

    @Test
    @DisplayName("an outsider asking for a project's history is told it does not exist, and nothing is read")
    void anOutsiderIsRefusedTheList() {
        SchemaVersionService versions = mock(SchemaVersionService.class);
        ProjectAccess access = mock(ProjectAccess.class);
        doThrow(new ResourceNotFoundException("Project not found")).when(access).requireReadable(member, project);

        assertThatThrownBy(() -> controller(member, versions, mock(IdentityService.class), access).list(project))
                .isInstanceOf(ResourceNotFoundException.class);
        verify(versions, never()).list(any(), any());
    }

    @Test
    @DisplayName("a viewer reads the history and may restore nothing; an editor may restore a historical version")
    void restoreRightsFollowTheProjectRole() {
        SchemaVersionService versions = mock(SchemaVersionService.class);
        when(versions.list(any(), eq(project))).thenReturn(List.of(
                version(project, 2, "ACTIVE", ada), version(project, 1, "HISTORICAL", ada)));
        ProjectAccess viewer = mock(ProjectAccess.class);
        doThrow(new ProjectRoleRequiredException("This needs the editor role in the project. You are a viewer."))
                .when(viewer).requireEditable(member, project);

        assertThat(controller(member, versions, mock(IdentityService.class), viewer).list(project))
                .extracting(VersionSummary::canRollBack).containsExactly(false, false);
        assertThat(controller(member, versions, mock(IdentityService.class), mock(ProjectAccess.class)).list(project))
                .extracting(VersionSummary::canRollBack).containsExactly(false, true);
    }

    @Test
    @DisplayName("a viewer of the version's project is refused a rollback with the roles named, and nothing changes")
    void aViewerCannotRollBack() {
        GraphVersion target = version(project, 1, "HISTORICAL", ada);
        SchemaVersionService versions = mock(SchemaVersionService.class);
        when(versions.find(any(), eq(target.id()))).thenReturn(target);
        ProjectAccess access = mock(ProjectAccess.class);
        doThrow(new ProjectRoleRequiredException("This needs the editor role in the project. You are a viewer."))
                .when(access).requireEditable(member, project);

        assertThatThrownBy(() -> controller(member, versions, mock(IdentityService.class), access).rollback(target.id()))
                .as("the refusal a client reads as 'ask for the editor role', like every other change")
                .isInstanceOf(ProjectRoleRequiredException.class)
                .hasMessageContaining("an editor or admin of the project");
        verify(versions, never()).rollback(any(), any(), any());
    }

    @Test
    @DisplayName("an outsider is told a version of another project does not exist, in a version's words")
    void anOutsiderCannotSeeAVersion() {
        GraphVersion target = version(project, 1, "HISTORICAL", ada);
        SchemaVersionService versions = mock(SchemaVersionService.class);
        when(versions.find(any(), eq(target.id()))).thenReturn(target);
        ProjectAccess access = mock(ProjectAccess.class);
        doThrow(new ResourceNotFoundException("project not found: " + project))
                .when(access).requireReadable(member, project);

        assertThatThrownBy(() -> controller(member, versions, mock(IdentityService.class), access).rollback(target.id()))
                .isInstanceOf(ResourceNotFoundException.class)
                .hasMessageNotContaining(project.toString());
        verify(versions, never()).rollback(any(), any(), any());
    }

    @Test
    @DisplayName("a diff between versions of two projects is refused as a bad request")
    void aCrossProjectDiffIsRefused() {
        GraphVersion a = version(project, 1, "HISTORICAL", ada);
        GraphVersion b = version(UUID.randomUUID(), 1, "ACTIVE", ada);
        SchemaVersionService versions = mock(SchemaVersionService.class);
        when(versions.find(any(), eq(a.id()))).thenReturn(a);
        when(versions.find(any(), eq(b.id()))).thenReturn(b);

        assertThatThrownBy(() -> controller(caller, versions, mock(IdentityService.class), mock(ProjectAccess.class))
                .diff(a.id(), b.id()))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("different projects");
    }

    @Test
    @DisplayName("a viewer reads what a promote would take with it, told the promote is not theirs to make")
    void aViewerReadsThePromoteImpact() {
        GraphVersion draft = version(project, 2, "DRAFT", ada);
        SchemaVersionService versions = mock(SchemaVersionService.class);
        when(versions.find(any(), eq(draft.id()))).thenReturn(draft);
        when(impacts.impact(any(), eq(draft))).thenReturn(new PromoteImpactService.PromoteImpact(
                draft.id(), 2, 1, true, null, List.of(), List.of()));
        ProjectAccess viewer = mock(ProjectAccess.class);
        doThrow(new ProjectRoleRequiredException("This needs the editor role in the project. You are a viewer."))
                .when(viewer).requireEditable(member, project);

        PromoteImpactService.PromoteImpact read =
                controller(member, versions, mock(IdentityService.class), viewer).promoteImpact(draft.id());

        assertThat(read.versionNumber()).isEqualTo(2);
        assertThat(read.canPromote()).isFalse();
        assertThat(read.promoteRefusal()).contains("editor role");
    }

    @Test
    @DisplayName("an outsider asking what a promote of another project's version would change is told the version does not exist")
    void anOutsiderCannotReadThePromoteImpact() {
        GraphVersion draft = version(project, 2, "DRAFT", ada);
        SchemaVersionService versions = mock(SchemaVersionService.class);
        when(versions.find(any(), eq(draft.id()))).thenReturn(draft);
        ProjectAccess access = mock(ProjectAccess.class);
        doThrow(new ResourceNotFoundException("project not found: " + project))
                .when(access).requireReadable(member, project);

        assertThatThrownBy(() -> controller(member, versions, mock(IdentityService.class), access).promoteImpact(draft.id()))
                .isInstanceOf(ResourceNotFoundException.class)
                .hasMessage("Schema version not found: " + draft.id());
        verify(impacts, never()).impact(any(), any());
    }
}
