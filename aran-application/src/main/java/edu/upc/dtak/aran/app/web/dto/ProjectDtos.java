package edu.upc.dtak.aran.app.web.dto;

import edu.upc.dtak.aran.core.domain.Project;
import edu.upc.dtak.aran.core.domain.ProjectMember;
import edu.upc.dtak.aran.core.domain.ProjectRole;
import edu.upc.dtak.aran.core.identity.ProjectAccess;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.time.Instant;
import java.util.UUID;
import org.jspecify.annotations.Nullable;

/**
 * Data-transfer objects for the project API.
 *
 * <p>Kept separate from the core domain records on purpose: the wire format is
 * an API concern and should be free to evolve independently of the domain
 * model. Request DTOs carry Jakarta Validation constraints; response DTOs are
 * built from domain records by their static {@code from(...)} factories.
 */
public final class ProjectDtos {

    private ProjectDtos() {
    }

    /**
     * Request body for creating a project. Note there is deliberately no
     * {@code createdBy} or {@code tenantId} field — both are derived
     * server-side from the authenticated caller and must never be client-supplied.
     */
    public record CreateProjectRequest(
            @NotBlank(message = "project name is required")
            @Size(max = 256, message = "project name must be at most 256 characters")
            String name,

            @Size(max = 4000, message = "description must be at most 4000 characters")
            String description,

            @Size(max = 32, message = "color must be at most 32 characters")
            String color,

            @Size(max = 32, message = "privacy must be at most 32 characters")
            String privacy
    ) {
        public String descriptionOrEmpty() {
            return description == null ? "" : description;
        }

        public String colorOrDefault() {
            return color == null || color.isBlank() ? "#4945FF" : color;
        }

        public String privacyOrDefault() {
            return privacy == null || privacy.isBlank() ? "PRIVATE" : privacy;
        }
    }

    /** {@code role} is optional: a member added without one is a viewer, the least they can be. */
    public record AddMemberRequest(
            @jakarta.validation.constraints.NotNull
            UUID userId,
            @Nullable ProjectRole role
    ) {
        public ProjectRole roleOrDefault() {
            return role == null ? ProjectRole.VIEWER : role;
        }
    }

    public record SetMemberRoleRequest(
            @jakarta.validation.constraints.NotNull
            ProjectRole role
    ) {
    }

    /**
     * A project, with the caller's role in it ({@code myRole}): {@code VIEWER}, {@code EDITOR},
     * {@code ADMIN}, or {@code OWNER_NOT_MEMBER} for an organization owner who reads it through
     * that role. The client hides what the server would refuse; the server still refuses it.
     *
     * <p>{@code handle} is the name the JDBC catalog, the Iceberg warehouse and the Python SDK give
     * the project ({@code ProjectHandles}).
     */
    public record ProjectResponse(
            UUID id,
            UUID tenantId,
            String name,
            String description,
            UUID createdBy,
            Instant createdAt,
            String color,
            String privacy,
            String status,
            int progress,
            ProjectAccess.EffectiveRole myRole,
            String handle
    ) {
        public static ProjectResponse from(Project p, ProjectAccess.EffectiveRole myRole,
                                           String handle) {
            return new ProjectResponse(
                    p.id(), p.tenantId(), p.name(), p.description(),
                    p.createdBy(), p.createdAt(), p.color(), p.privacy(),
                    p.status(), p.progress(), myRole, handle);
        }
    }

    /** Response view of a project member and their role. */
    public record ProjectMemberResponse(
            UUID userId,
            Instant addedAt,
            ProjectRole role
    ) {
        public static ProjectMemberResponse from(ProjectMember m) {
            return new ProjectMemberResponse(m.userId(), m.addedAt(), m.role());
        }
    }
}
