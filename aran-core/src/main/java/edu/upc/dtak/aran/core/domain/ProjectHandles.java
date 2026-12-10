package edu.upc.dtak.aran.core.domain;

import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;

/**
 * Each project of an organization under its <em>handle</em>: the SQL-safe name a JDBC catalog, an
 * Iceberg warehouse and the Python SDK call the project by.
 *
 * <p>One owner, like {@link ProductCatalog} and {@link SourceCatalog}, because three doors and the
 * project payloads must agree: a handle the web app shows that the JDBC tree does not list is a
 * name nothing can open. Not persisted, for the same reason as those two: the inputs (a project's
 * name and creation time) never change, since a project cannot be renamed or deleted, so a stored
 * copy would only be a second place to drift.
 *
 * <h2>Names</h2>
 *
 * <p>The project's name in lower case, every character outside {@code [a-z0-9_]} replaced by
 * {@code _}, prefixed {@code p_} when it would start with a digit or be one of the schema names
 * {@code graph}, {@code products} and {@code sources}, and cut to {@value #MAX_LENGTH} characters.
 * A name of only punctuation becomes {@code project}. The schema names are refused because the
 * JDBC door reads a three-part {@code <catalog>.<schema>.<table>} by its middle word: a catalog
 * called {@code graph} would make {@code graph.products.price}, the way a graph class named
 * {@code products} is written, read as a catalog instead.
 *
 * <h2>Collisions</h2>
 *
 * <p>Two projects of an organization may share a name (the name is a label, and refusing one in
 * use would tell a member the name of a project they cannot read), and two names can normalise
 * alike ({@code Sales 2024} and {@code sales_2024}). The first project created keeps the handle;
 * later ones take {@code _2}, {@code _3}, in creation order. The derivation always runs over
 * <em>every</em> project of the organization, never over the ones a caller can read, so a handle
 * does not move with who asks.
 */
@NullMarked
public final class ProjectHandles {

    /** Postgres's identifier limit, the shortest of the engines a client may hand a catalog to. */
    static final int MAX_LENGTH = 63;

    private static final Set<String> RESERVED = Set.of("graph", "products", "sources");

    private final Map<UUID, String> byProject;
    private final Map<String, UUID> byHandle;

    private ProjectHandles(Map<UUID, String> byProject) {
        this.byProject = Map.copyOf(byProject);
        Map<String, UUID> index = new HashMap<>();
        byProject.forEach((id, handle) -> index.put(handle, id));
        this.byHandle = Map.copyOf(index);
    }

    /** @param projects every project of one organization */
    public static ProjectHandles of(Collection<Project> projects) {
        List<Project> ordered = new ArrayList<>(projects);
        ordered.sort(Comparator.comparing(Project::createdAt).thenComparing(Project::id));
        Set<String> claimed = new HashSet<>();
        Map<UUID, String> handles = new LinkedHashMap<>();
        for (Project project : ordered) {
            String handle = firstFree(normalise(project.name()), claimed);
            claimed.add(handle);
            handles.put(project.id(), handle);
        }
        return new ProjectHandles(handles);
    }

    /** @throws IllegalArgumentException when the project is not one this was built over */
    public String handleOf(UUID projectId) {
        String handle = byProject.get(projectId);
        if (handle == null) {
            throw new IllegalArgumentException("no handle for project " + projectId);
        }
        return handle;
    }

    /** The project a handle names, matched without regard to case. */
    public Optional<UUID> projectOf(String handle) {
        return Optional.ofNullable(byHandle.get(handle.trim().toLowerCase(Locale.ROOT)));
    }

    /** {@code base}, or the first of {@code base_2}, {@code base_3}… nobody has claimed. */
    private static String firstFree(String base, Set<String> claimed) {
        if (!claimed.contains(base)) {
            return base;
        }
        for (int n = 2; ; n++) {
            String suffix = "_" + n;
            String candidate = cut(base, MAX_LENGTH - suffix.length()) + suffix;
            if (!claimed.contains(candidate)) {
                return candidate;
            }
        }
    }

    /** Free-text project name → handle, before any collision suffix. See the class comment. */
    static String normalise(String projectName) {
        String cleaned = projectName.trim().toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9_]", "_");
        if (cleaned.isEmpty() || cleaned.chars().allMatch(c -> c == '_')) {
            return "project";
        }
        if (Character.isDigit(cleaned.charAt(0)) || RESERVED.contains(cleaned)) {
            cleaned = "p_" + cleaned;
        }
        return cut(cleaned, MAX_LENGTH);
    }

    private static String cut(String s, int length) {
        return s.length() <= length ? s : s.substring(0, length);
    }
}
