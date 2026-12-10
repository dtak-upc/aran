package edu.upc.dtak.aran.app.web;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import edu.upc.dtak.aran.app.identity.CurrentUserResolver;
import edu.upc.dtak.aran.app.web.dto.SchemaVersionDtos.VersionSummary;
import edu.upc.dtak.aran.core.domain.AuditedActor;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.identity.ProjectAccess;
import edu.upc.dtak.aran.core.service.IdentityService;
import edu.upc.dtak.aran.core.service.IntegrationModelService;
import edu.upc.dtak.aran.core.service.PromoteImpactService;
import edu.upc.dtak.aran.core.service.PromoteImpactService.PromoteImpact;
import edu.upc.dtak.aran.core.service.ProjectRoleRequiredException;
import edu.upc.dtak.aran.core.service.ResourceNotFoundException;
import edu.upc.dtak.aran.core.service.SchemaDiffService;
import edu.upc.dtak.aran.core.service.SchemaDiffService.SchemaDiff;
import edu.upc.dtak.aran.core.service.SchemaVersionService;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * REST controller exposing a project's schema {@code GraphVersion} history (M7). Each project has
 * its own versions; the list names its project, and a route by version id takes the project from
 * the version's row and checks the caller's access to it:
 * list, class/property-level diff between any two versions, what promoting a version would take
 * with it, and rollback of a {@code HISTORICAL} version to active.
 *
 * <p>Promotion itself (and promote-with-notes) stays on {@link SourceGraphController}, the
 * long-standing home of the {@code /api/graph/promote/{id}} endpoint.
 */
@Tag(name = "Schema versions")
@RestController
@RequestMapping("/api/schema/versions")
@NullMarked
public class SchemaVersionController {

    private final SchemaVersionService versionService;
    private final SchemaDiffService diffService;
    private final CurrentUserResolver currentUser;
    private final edu.upc.dtak.aran.core.service.AuditService audit;
    private final IdentityService identity;
    private final ProjectAccess projectAccess;
    private final IntegrationModelService modelService;
    private final PromoteImpactService impactService;

    public SchemaVersionController(SchemaVersionService versionService,
                                   SchemaDiffService diffService,
                                   CurrentUserResolver currentUser,
                                   edu.upc.dtak.aran.core.service.AuditService audit,
                                   IdentityService identity,
                                   ProjectAccess projectAccess,
                                   IntegrationModelService modelService,
                                   PromoteImpactService impactService) {
        this.versionService = versionService;
        this.diffService = diffService;
        this.currentUser = currentUser;
        this.audit = audit;
        this.identity = identity;
        this.projectAccess = projectAccess;
        this.modelService = modelService;
        this.impactService = impactService;
    }

    @Operation(operationId = "listSchemaVersions")
    @ApiResponse(responseCode = "404")
    @GetMapping
    public List<VersionSummary> list(@RequestParam UUID projectId) {
        AuthenticatedUser caller = currentUser.require();
        projectAccess.requireReadable(caller, projectId);
        List<GraphVersion> versions = versionService.list(caller.tenant(), projectId);
        Map<UUID, String> names = authors(versions);
        boolean mayRestore = mayRestore(caller, projectId);
        @Nullable String roleRefusal = promoteRoleRefusal(caller, projectId);
        return versions.stream()
                .map(v -> VersionSummary.from(v, v.createdBy() != null ? names.get(v.createdBy()) : null,
                        mayRestore && "HISTORICAL".equals(v.status()), promoteRefusal(caller, v, roleRefusal)))
                .toList();
    }

    /**
     * What a promote of this version would change for its project: the products that stop working
     * or read a class it changes, the materialized products that turn stale, the enforced rules on a
     * class it removes, and whether the caller's promote would be accepted. A read: a viewer may ask.
     */
    @Operation(operationId = "getPromoteImpact")
    @GetMapping("/{id}/promote-impact")
    public PromoteImpact promoteImpact(@PathVariable UUID id) {
        AuthenticatedUser caller = currentUser.require();
        GraphVersion version = readableVersion(caller, id);
        PromoteImpact impact = impactService.impact(caller.tenant(), version);
        @Nullable String roleRefusal = promoteRoleRefusal(caller, version.projectId());
        return roleRefusal != null ? impact.refusedFor(roleRefusal) : impact;
    }

    /**
     * Why the caller's promote of this version would be refused, or null when it would be
     * accepted: the role first, as the promote route checks it, then the promote's own rule.
     */
    private @Nullable String promoteRefusal(AuthenticatedUser caller, GraphVersion version,
                                            @Nullable String roleRefusal) {
        if (roleRefusal != null) {
            return roleRefusal;
        }
        return modelService.promoteRefusal(caller.tenant(), version).map(Throwable::getMessage).orElse(null);
    }

    /**
     * The promote route's role refusal, in its words. Not {@link #mayRestore}: an organization
     * owner may roll back but promotes only as an editor or admin of the project.
     */
    private @Nullable String promoteRoleRefusal(AuthenticatedUser caller, UUID projectId) {
        try {
            projectAccess.requireEditable(caller, projectId);
            return null;
        } catch (ProjectRoleRequiredException refused) {
            return refused.getMessage();
        }
    }

    /**
     * The version, when the caller may read its project; otherwise not found, in the same words
     * as a version that does not exist, so its project's existence is not confirmed.
     */
    private GraphVersion readableVersion(AuthenticatedUser caller, UUID versionId) {
        GraphVersion version = versionService.find(caller.tenant(), versionId);
        try {
            projectAccess.requireReadable(caller, version.projectId());
        } catch (ResourceNotFoundException notVisible) {
            throw new ResourceNotFoundException("Schema version not found: " + versionId);
        }
        return version;
    }

    /**
     * Rollback follows promote: restoring a version replaces its project's live schema, so an
     * owner may, and otherwise only an editor or admin of that project — a viewer reads the
     * project and changes nothing in it.
     */
    private boolean mayRestore(AuthenticatedUser caller, UUID projectId) {
        if (caller.canAdministerTenant()) {
            return true;
        }
        try {
            projectAccess.requireEditable(caller, projectId);
            return true;
        } catch (ResourceNotFoundException | ProjectRoleRequiredException refused) {
            return false;
        }
    }

    /** Each distinct author's display name, one lookup each (J4-F18). */
    private Map<UUID, String> authors(List<GraphVersion> versions) {
        return identity.displayNames(versions.stream().map(GraphVersion::createdBy).filter(Objects::nonNull).toList());
    }

    @Operation(operationId = "diffSchemaVersions")
    @ApiResponse(responseCode = "400", description = "The two versions belong to different projects.")
    @GetMapping("/{a}/diff/{b}")
    public SchemaDiff diff(@PathVariable UUID a, @PathVariable UUID b) {
        AuthenticatedUser caller = currentUser.require();
        GraphVersion from = readableVersion(caller, a);
        GraphVersion to = readableVersion(caller, b);
        if (!from.projectId().equals(to.projectId())) {
            throw new IllegalArgumentException("These two schema versions belong to different projects; "
                    + "a diff compares two versions of one project.");
        }
        return diffService.diff(caller.tenant(), a, b);
    }

    @Operation(operationId = "rollbackSchemaVersion")
    @ApiResponse(responseCode = "400", description = "Only a historical version can be restored.")
    @PostMapping("/{id}/rollback")
    public VersionSummary rollback(@PathVariable UUID id) {
        AuthenticatedUser caller = currentUser.require();
        GraphVersion target = readableVersion(caller, id);
        if (!mayRestore(caller, target.projectId())) {
            // The project's role refusal, so a client tells "ask for the editor role" from every
            // other 403 here as it does on every other change.
            throw new ProjectRoleRequiredException("This needs the editor role: only an organization owner, "
                    + "or an editor or admin of the project this version belongs to, can roll back to it. "
                    + "Nothing was changed.");
        }
        GraphVersion promoted = versionService.rollback(
                caller.tenant(), id, new AuditedActor(caller.userId()));
        // Audit J7-F1, never fatal: the rollback has happened (AfterTheFactAudit).
        AfterTheFactAudit.record("rollback to schema version " + promoted.versionNumber(),
                () -> audit.schemaRolledBack(caller, promoted.id(), promoted.versionNumber(), id));
        UUID author = promoted.createdBy();
        // The restored copy is ACTIVE, so there is nothing to roll back to on this row.
        return VersionSummary.from(promoted, author != null ? authors(List.of(promoted)).get(author) : null, false,
                promoteRefusal(caller, promoted, promoteRoleRefusal(caller, promoted.projectId())));
    }
}
