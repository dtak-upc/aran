package edu.upc.dtak.aran.app.web;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import edu.upc.dtak.aran.app.identity.CurrentUserResolver;
import edu.upc.dtak.aran.app.web.dto.ProjectDtos.AddMemberRequest;
import edu.upc.dtak.aran.app.web.dto.ProjectDtos.CreateProjectRequest;
import edu.upc.dtak.aran.app.web.dto.ProjectDtos.ProjectMemberResponse;
import edu.upc.dtak.aran.app.web.dto.ProjectDtos.ProjectResponse;
import edu.upc.dtak.aran.app.web.dto.ProjectDtos.SetMemberRoleRequest;
import edu.upc.dtak.aran.core.domain.Project;
import edu.upc.dtak.aran.core.domain.ProjectHandles;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.identity.ProjectAccess;
import edu.upc.dtak.aran.core.service.ProjectService;
import jakarta.validation.Valid;
import java.net.URI;
import java.util.List;
import java.util.UUID;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * REST API for projects — the worked example of a full vertical slice through
 * the architecture: HTTP → {@link CurrentUserResolver} → {@link ProjectService}
 * (core) → persistence ports → JPA adapter.
 *
 * <p>The controller is deliberately thin. It does three things and no more:
 * resolve the caller, validate the request body (Jakarta Validation on the
 * DTOs), and map between DTOs and domain records. All authorization rules and
 * invariants live in {@link ProjectService}, so they hold regardless of
 * transport.
 *
 * <p>Every endpoint here sits under {@code /api/**}, so it is matched by the
 * stateless JWT resource-server filter chain in
 * {@code edu.upc.dtak.aran.app.security.SecurityConfig}.
 */
@Tag(name = "Projects")
@RestController
@RequestMapping("/api/projects")
public class ProjectController {

    private final ProjectService projectService;
    private final CurrentUserResolver currentUser;

    public ProjectController(ProjectService projectService, CurrentUserResolver currentUser) {
        this.projectService = projectService;
        this.currentUser = currentUser;
    }

    /**
     * List the projects in the caller's tenant that the caller may read: those they are a member
     * of, and for an organization owner every project.
     */
    @Operation(operationId = "listProjects")
    @GetMapping
    public List<ProjectResponse> listProjects() {
        AuthenticatedUser caller = currentUser.require();
        ProjectHandles handles = projectService.handles(caller);
        return projectService.listReadableProjects(caller).stream()
                .map(r -> ProjectResponse.from(r.project(), r.myRole(),
                        handles.handleOf(r.project().id())))
                .toList();
    }

    /**
     * Create a project in the caller's tenant. The caller becomes its creator
     * and admin, atomically (enforced in the service layer).
     */
    @Operation(operationId = "createProject")
    @ApiResponse(responseCode = "201", description = "Created.")
    @ApiResponse(responseCode = "402")
    @PostMapping
    public ResponseEntity<ProjectResponse> createProject(
            @Valid @RequestBody CreateProjectRequest body) {

        AuthenticatedUser caller = currentUser.require();
        Project created = projectService.createProject(
                caller, body.name(), body.descriptionOrEmpty(), body.colorOrDefault(), body.privacyOrDefault());

        return ResponseEntity
                .created(URI.create("/api/projects/" + created.id()))
                .body(ProjectResponse.from(created, ProjectAccess.EffectiveRole.ADMIN,
                        projectService.handles(caller).handleOf(created.id())));
    }

    /**
     * Fetch a single project the caller may read. Returns 404 both when the
     * project does not exist and when it exists and the caller may not read
     * it — the two are deliberately indistinguishable.
     */
    @Operation(operationId = "getProject")
    @GetMapping("/{projectId}")
    public ProjectResponse getProject(@PathVariable UUID projectId) {
        AuthenticatedUser caller = currentUser.require();
        Project project = projectService.requireReadable(caller, projectId);
        return ProjectResponse.from(project, projectService.roleOf(caller, projectId),
                projectService.handles(caller).handleOf(projectId));
    }

    @Operation(operationId = "listProjectMembers")
    @GetMapping("/{projectId}/members")
    public List<ProjectMemberResponse> listMembers(@PathVariable UUID projectId) {
        AuthenticatedUser caller = currentUser.require();
        return projectService.listMembers(caller, projectId).stream()
                .map(ProjectMemberResponse::from)
                .toList();
    }

    @Operation(operationId = "addProjectMember")
    @ApiResponse(responseCode = "201", description = "Created.")
    @ApiResponse(responseCode = "402")
    @PostMapping("/{projectId}/members")
    public ResponseEntity<ProjectMemberResponse> addMember(
            @PathVariable UUID projectId,
            @Valid @RequestBody AddMemberRequest body) {

        AuthenticatedUser caller = currentUser.require();
        var member = projectService.addMember(caller, projectId, body.userId(), body.roleOrDefault());
        return ResponseEntity
                .created(URI.create("/api/projects/" + projectId + "/members/" + member.userId()))
                .body(ProjectMemberResponse.from(member));
    }

    /**
     * Change a member's role — for an admin of the project or an organization owner, audited, and
     * refused (409 {@code LAST_PROJECT_ADMIN}) when it would demote the project's last admin.
     */
    @Operation(operationId = "setProjectMemberRole")
    @ApiResponse(responseCode = "402")
    @ApiResponse(responseCode = "409", description = "LAST_PROJECT_ADMIN: the change would leave the project without an admin.")
    @PatchMapping("/{projectId}/members/{userId}")
    public ProjectMemberResponse setMemberRole(@PathVariable UUID projectId,
                                               @PathVariable UUID userId,
                                               @Valid @RequestBody SetMemberRoleRequest body) {
        return ProjectMemberResponse.from(
                projectService.setMemberRole(currentUser.require(), projectId, userId, body.role()));
    }

    /**
     * Remove a member from the project — for an admin of the project or an organization owner,
     * audited, and refused (409 {@code LAST_PROJECT_ADMIN}) for the project's last admin.
     */
    @Operation(operationId = "removeProjectMember")
    @ApiResponse(responseCode = "402")
    @ApiResponse(responseCode = "409", description = "LAST_PROJECT_ADMIN: the change would leave the project without an admin.")
    @DeleteMapping("/{projectId}/members/{userId}")
    public ResponseEntity<Void> removeMember(@PathVariable UUID projectId,
                                             @PathVariable UUID userId) {
        projectService.removeMember(currentUser.require(), projectId, userId);
        return ResponseEntity.noContent().build();
    }
}
