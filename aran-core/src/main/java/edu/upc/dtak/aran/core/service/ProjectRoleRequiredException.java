package edu.upc.dtak.aran.core.service;

import org.jspecify.annotations.NullMarked;

/**
 * The caller may read the project but lacks the role the action needs: a viewer asking to change
 * it, an editor asking to manage its members, an organization owner outside it asking to change
 * it. A 403 with {@code PROJECT_ROLE_REQUIRED}: the caller already sees the project, so saying
 * which role is missing confirms nothing, and the message tells them what to ask for.
 *
 * <p>An {@link AccessDeniedException}, so a catch of that keeps catching this.
 */
@NullMarked
public class ProjectRoleRequiredException extends AccessDeniedException {

    @java.io.Serial
    private static final long serialVersionUID = 1L;

    public static final String ERROR_CODE = "PROJECT_ROLE_REQUIRED";

    public ProjectRoleRequiredException(String message) {
        super(message);
    }
}
