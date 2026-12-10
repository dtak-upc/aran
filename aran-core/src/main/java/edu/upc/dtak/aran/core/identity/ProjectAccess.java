package edu.upc.dtak.aran.core.identity;

import edu.upc.dtak.aran.core.domain.Project;
import edu.upc.dtak.aran.core.service.ProjectRoleRequiredException;
import edu.upc.dtak.aran.core.service.ResourceNotFoundException;
import java.util.Set;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;

/**
 * The one policy point for a project: may this caller read it, change it, manage its members?
 * Controllers and services ask it; nobody re-derives membership.
 *
 * <table>
 *   <caption>Who may do what</caption>
 *   <tr><th>Caller</th><th>Read</th><th>Change content</th><th>Manage members</th></tr>
 *   <tr><td>not a member</td><td>no (404)</td><td>no</td><td>no</td></tr>
 *   <tr><td>viewer</td><td>yes</td><td>no (403)</td><td>no</td></tr>
 *   <tr><td>editor</td><td>yes</td><td>yes</td><td>no</td></tr>
 *   <tr><td>admin</td><td>yes</td><td>yes</td><td>yes</td></tr>
 *   <tr><td>organization owner, not a member</td><td>yes</td><td>no (403)</td><td>yes</td></tr>
 * </table>
 *
 * <p>A project the caller may not read is a {@link ResourceNotFoundException}, in the words of a
 * project that does not exist: a 403 would confirm it exists. A project the caller may read but
 * not change is a {@link ProjectRoleRequiredException} (403), which says the role needed.
 */
@NullMarked
public interface ProjectAccess {

    /**
     * What a call site needs of the project it names, where one service method serves both reads
     * and changes. Each caller says which; there is no default.
     */
    enum Need {
        READ,
        CHANGE
    }

    /**
     * The caller's effective role in a project they may read: their member role, or
     * {@link #OWNER_NOT_MEMBER} for an organization owner who reads it through that role.
     */
    enum EffectiveRole {
        VIEWER,
        EDITOR,
        ADMIN,
        OWNER_NOT_MEMBER
    }

    /** @throws ResourceNotFoundException when the caller may not read the project */
    Project requireReadable(AuthenticatedUser caller, UUID projectId);

    /**
     * @throws ResourceNotFoundException    when the caller may not read the project
     * @throws ProjectRoleRequiredException when they may read it and are not an editor or admin
     */
    Project requireEditable(AuthenticatedUser caller, UUID projectId);

    /**
     * Passes for an admin of the project and for an organization owner.
     *
     * @throws ResourceNotFoundException    when the caller may not read the project
     * @throws ProjectRoleRequiredException when they may read it and are neither
     */
    Project requireAdmin(AuthenticatedUser caller, UUID projectId);

    /**
     * The ids of every project of the caller's organization the caller may read — for a listing
     * that must drop other projects' rows without a query per row. For an owner, every project.
     */
    Set<UUID> readableProjectIds(AuthenticatedUser caller);

    /** @throws ResourceNotFoundException when the caller may not read the project */
    EffectiveRole roleOf(AuthenticatedUser caller, UUID projectId);
}
