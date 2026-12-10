package edu.upc.dtak.aran.core.domain;

/**
 * A member's role in one project, on {@link ProjectMember}. Each role includes the one before it.
 *
 * <ul>
 *   <li>{@link #VIEWER} reads the project: its sources, model, products and cubes, its queries
 *       and exports, and keeps worksheets of their own.</li>
 *   <li>{@link #EDITOR} also changes its content.</li>
 *   <li>{@link #ADMIN} also manages its members. A project keeps at least one.</li>
 * </ul>
 *
 * <p>An organization owner who is not a member reads every project and manages its members, but
 * changes its content only as one of its editors or admins ({@code ProjectAccess}).
 */
public enum ProjectRole {
    VIEWER,
    EDITOR,
    ADMIN;

    /** Whether this role may change the project's content. */
    public boolean canChange() {
        return this != VIEWER;
    }
}
