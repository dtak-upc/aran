package edu.upc.dtak.aran.app.web;

import edu.upc.dtak.aran.app.identity.CurrentUserResolver;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.identity.ProjectAccess;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.springframework.stereotype.Component;

/**
 * The caller of a project-scoped endpoint, admitted only once they have what the route needs of
 * the URL's project: {@link #requireRead} for a read, {@link #requireWrite} for a change.
 *
 * <p>Identity first, then the project gate: a caller with no membership is refused (403) before
 * any project is read, a project they cannot read answers the same 404 as one that does not
 * exist, and one they read but may not change answers 403 {@code PROJECT_ROLE_REQUIRED}.
 */
@Component
@NullMarked
class ProjectCaller {

    private final CurrentUserResolver currentUser;
    private final ProjectAccess projectAccess;

    ProjectCaller(CurrentUserResolver currentUser, ProjectAccess projectAccess) {
        this.currentUser = currentUser;
        this.projectAccess = projectAccess;
    }

    AuthenticatedUser requireRead(UUID projectId) {
        AuthenticatedUser caller = currentUser.require();
        projectAccess.requireReadable(caller, projectId);
        return caller;
    }

    AuthenticatedUser requireWrite(UUID projectId) {
        AuthenticatedUser caller = currentUser.require();
        projectAccess.requireEditable(caller, projectId);
        return caller;
    }
}
