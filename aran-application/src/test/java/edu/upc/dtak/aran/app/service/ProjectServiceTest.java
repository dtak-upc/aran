package edu.upc.dtak.aran.app.service;

import edu.upc.dtak.aran.core.domain.*;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.licensing.LicenseService;
import edu.upc.dtak.aran.core.service.AccessDeniedException;
import edu.upc.dtak.aran.core.service.AuditService;
import edu.upc.dtak.aran.core.service.ProjectService;
import java.util.Optional;
import java.util.UUID;

import edu.upc.dtak.aran.core.service.ResourceNotFoundException;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doNothing;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Unit tests for {@link ProjectService} authorization invariants.
 *
 * <p>These tests focus on the rules that are hard to exercise through the HTTP
 * layer: the role check on {@code addMember}, the cross-tenant
 * isolation check, and the licensing gates.
 */
@ExtendWith(MockitoExtension.class)
@DisplayName("ProjectService")
class ProjectServiceTest {

    @Mock
    ProjectRepository projectRepository;
    @Mock
    TenantRepository tenantRepository;
    @Mock AuditService auditService;
    @Mock LicenseService licenseService;

    ProjectService projectService;

    private static final UUID TENANT_ID  = UUID.randomUUID();
    private static final UUID USER_ID    = UUID.randomUUID();
    private static final UUID PROJECT_ID = UUID.randomUUID();
    private static final UUID TARGET_ID  = UUID.randomUUID();

    private AuthenticatedUser owner() {
        return new AuthenticatedUser(USER_ID, "subject", TENANT_ID, TenantRole.OWNER);
    }

    private AuthenticatedUser member() {
        return new AuthenticatedUser(USER_ID, "subject", TENANT_ID, TenantRole.MEMBER);
    }

    @BeforeEach
    void setUp() {
        projectService = new ProjectService(projectRepository, tenantRepository,
                auditService, licenseService);
    }

    @Nested
    @DisplayName("addMember")
    class AddMember {

        private Project project() {
            return new Project(PROJECT_ID, TENANT_ID, "Test", "", USER_ID, java.time.Instant.now());
        }

        @Test
        @DisplayName("a tenant member who is not in the project is told the project does not exist, and nothing is read about the target")
        void throws_for_member_caller() {
            doNothing().when(licenseService).requireMutationsAllowed(any());
            when(projectRepository.findById(any(), any())).thenReturn(Optional.of(project()));
            when(projectRepository.findMember(any(), any(), any())).thenReturn(Optional.empty());

            assertThatThrownBy(() ->
                    projectService.addMember(member(), PROJECT_ID, TARGET_ID, ProjectRole.VIEWER))
                    .isInstanceOf(ResourceNotFoundException.class);

            verify(tenantRepository, never()).findMembership(any(), any());
            verify(projectRepository, never()).addMember(any(), any());
        }

        @Test
        @DisplayName("an editor of the project is refused with the admin role named")
        void throws_for_editor_caller() {
            doNothing().when(licenseService).requireMutationsAllowed(any());
            when(projectRepository.findById(any(), any())).thenReturn(Optional.of(project()));
            when(projectRepository.findMember(any(), any(), any())).thenReturn(Optional.of(
                    new ProjectMember(UUID.randomUUID(), PROJECT_ID, USER_ID, java.time.Instant.now(),
                            ProjectRole.EDITOR)));

            assertThatThrownBy(() ->
                    projectService.addMember(member(), PROJECT_ID, TARGET_ID, ProjectRole.VIEWER))
                    .isInstanceOf(AccessDeniedException.class)
                    .hasMessageContaining("admin role");

            verify(projectRepository, never()).addMember(any(), any());
        }

        @Test
        @DisplayName("throws ResourceNotFoundException when target has no tenant membership")
        void throws_when_target_not_tenant_member() {
            doNothing().when(licenseService).requireMutationsAllowed(any());
            when(projectRepository.findById(any(), any())).thenReturn(Optional.of(project()));
            when(projectRepository.findMember(any(), any(), any())).thenReturn(Optional.empty());
            when(tenantRepository.findMembership(TARGET_ID, TENANT_ID)).thenReturn(Optional.empty());

            assertThatThrownBy(() ->
                    projectService.addMember(owner(), PROJECT_ID, TARGET_ID, ProjectRole.VIEWER))
                    .isInstanceOf(ResourceNotFoundException.class);

            verify(projectRepository, never()).addMember(any(), any());
        }

        @Test
        @DisplayName("succeeds when caller is OWNER and target is a tenant member")
        void succeeds_for_valid_addition() {
            doNothing().when(licenseService).requireMutationsAllowed(any());
            when(projectRepository.findById(any(), any())).thenReturn(Optional.of(project()));
            when(projectRepository.findMember(any(), any(), any())).thenReturn(Optional.empty());
            var membership = new Membership(
                    UUID.randomUUID(), TARGET_ID, TENANT_ID,
                    TenantRole.MEMBER, java.time.Instant.now());
            when(tenantRepository.findMembership(TARGET_ID, TENANT_ID))
                    .thenReturn(Optional.of(membership));
            var addedMember = new ProjectMember(
                    UUID.randomUUID(), PROJECT_ID, TARGET_ID, java.time.Instant.now(), ProjectRole.VIEWER);
            when(projectRepository.addMember(any(), any())).thenReturn(addedMember);

            var result = projectService.addMember(owner(), PROJECT_ID, TARGET_ID, ProjectRole.VIEWER);

            org.assertj.core.api.Assertions.assertThat(result.userId()).isEqualTo(TARGET_ID);
            verify(auditService).projectMemberAdded(any(), any(), any(), any());
        }
    }
}
