package edu.upc.dtak.aran.core.service;

import edu.upc.dtak.aran.core.domain.AuditEvent;
import edu.upc.dtak.aran.core.domain.AuditPort;
import edu.upc.dtak.aran.core.domain.AuditSearch;
import edu.upc.dtak.aran.core.domain.LicenseFeature;
import edu.upc.dtak.aran.core.domain.Project;
import edu.upc.dtak.aran.core.domain.ProjectRepository;
import edu.upc.dtak.aran.core.domain.User;
import edu.upc.dtak.aran.core.domain.UserRepository;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.identity.ProjectAccess;
import edu.upc.dtak.aran.core.licensing.LicenseService;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import edu.upc.dtak.aran.core.util.Ids;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The read side of the audit log for people — the Activity page and the dashboard's recent feed
 * (UI audit J7-F9, J7-F10, J1-F11) — as one implementation of who sees what and how a line reads.
 *
 * <p><b>Scope is decided here, once (UI-OD11).</b> An owner reads the tenant's whole log, which is
 * what administration shows them anyway. A member reads only the lines of projects they belong
 * to: tenant governance (members, roles, tokens) and a tenant-wide promote from Schema versions
 * are owner lines, and the dashboard used to show them to everyone while {@code /admin} gated the
 * same rows to owners. A member who asks for a project they cannot see gets an empty page, never
 * a refusal that would tell them the project exists.
 *
 * <p><b>A line is readable without a second request.</b> The log stores ids; a reader needs "Alice
 * Owner added Bo Member to papers". Names are resolved here, on the page being returned (a few
 * dozen distinct users and projects at most), and the stored metadata is passed through for the
 * facts only it holds (the role before and after, the version, the token's name). A user or
 * project that no longer exists comes back with a null name, which the page says in words instead
 * of printing a UUID.
 */
@Service
@NullMarked
public class ActivityService {

    /** A page asks for this many lines unless told otherwise. */
    public static final int DEFAULT_LIMIT = 50;

    /** The most one page returns — the audit's "Load older (≤ 500)". */
    public static final int MAX_LIMIT = 500;

    /** The most one export holds: the newest lines under the filter, the page says when it cut. */
    public static final int EXPORT_LIMIT = 10_000;

    /**
     * The metadata keys that name the person a line is about, in the order they are looked for.
     * Which key a line carries is a property of the action ({@link AuditService} writes them).
     */
    private static final List<String> SUBJECT_USER_KEYS =
            List.of("addedUserId", "removedUserId", "userId", "ownerUserId");

    /** Where a page's lines come from: the whole tenant, or the caller's own projects. */
    public enum Scope { TENANT, PROJECTS }

    /** Where the next page starts: strictly before this line. */
    public record Cursor(Instant occurredAt, UUID id) {}

    /**
     * What a page is narrowed to. Every field is optional.
     *
     * @param projectId only lines of this project
     * @param actions   exact action identifiers; empty means any
     * @param actorId   only lines this user performed
     * @param from      inclusive lower bound
     * @param to        exclusive upper bound
     * @param before    the cursor a previous page ended with
     */
    public record Filter(
            @Nullable UUID projectId,
            List<String> actions,
            @Nullable UUID actorId,
            @Nullable Instant from,
            @Nullable Instant to,
            @Nullable Cursor before
    ) {
        public static Filter none() {
            return new Filter(null, List.of(), null, null, null, null);
        }
    }

    /**
     * One readable line.
     *
     * @param subjectName who a member or token line is about; null when the line names no one, or
     *                    names someone who no longer exists
     * @param targetLabel what the target is called — a project's or worksheet's name, a token's
     *                    name, a schema version as {@code v3}; null when it has no name (the
     *                    organization) or is gone
     * @param detail      the stored metadata
     */
    public record Entry(
            UUID id,
            Instant occurredAt,
            @Nullable UUID actorId,
            @Nullable String actorName,
            String action,
            String targetType,
            @Nullable UUID targetId,
            @Nullable String targetLabel,
            @Nullable UUID subjectUserId,
            @Nullable String subjectName,
            @Nullable UUID projectId,
            @Nullable String projectName,
            Map<String, String> detail
    ) {}

    /**
     * @param next   where the page after this one starts; null on the last page
     * @param hasMore whether older lines exist under the same filter
     */
    public record Page(List<Entry> entries, boolean hasMore, @Nullable Cursor next, Scope scope) {}

    /**
     * The lines an export holds.
     *
     * @param truncated whether older lines under the same filter were left out at
     *                  {@link #EXPORT_LIMIT}
     */
    public record Export(List<Entry> entries, boolean truncated) {}

    private final AuditPort audit;
    private final ProjectAccess projectAccess;
    private final ProjectRepository projects;
    private final UserRepository users;
    private final LicenseService licenses;

    public ActivityService(AuditPort audit, ProjectAccess projectAccess, ProjectRepository projects,
                           UserRepository users, LicenseService licenses) {
        this.audit = audit;
        this.projectAccess = projectAccess;
        this.projects = projects;
        this.users = users;
        this.licenses = licenses;
    }

    /** The newest {@code limit} lines the caller may see — the dashboard's feed. */
    @Transactional(readOnly = true)
    public List<Entry> recent(AuthenticatedUser caller, int limit) {
        return page(caller, Filter.none(), limit).entries();
    }

    @Transactional(readOnly = true)
    public Page page(AuthenticatedUser caller, Filter filter, int requestedLimit) {
        TenantContext tenant = caller.tenant();
        int limit = Math.clamp(requestedLimit, 1, MAX_LIMIT);

        boolean owner = caller.canAdministerTenant();
        Scope scope = owner ? Scope.TENANT : Scope.PROJECTS;
        Set<UUID> visible = owner ? null : projectAccess.readableProjectIds(caller);

        Set<UUID> projectIds;
        if (filter.projectId() != null) {
            if (visible != null && !visible.contains(filter.projectId())) {
                return new Page(List.of(), false, null, scope);
            }
            projectIds = Set.of(filter.projectId());
        } else {
            projectIds = visible;
        }

        // One more than asked for: whether it exists is all "Load older" needs to know.
        List<AuditEvent> found = audit.search(tenant, new AuditSearch(
                projectIds, filter.actions(), filter.actorId(), filter.from(), filter.to(),
                filter.before() == null ? null : filter.before().occurredAt(),
                filter.before() == null ? null : filter.before().id(),
                limit + 1));
        boolean hasMore = found.size() > limit;
        List<AuditEvent> events = hasMore ? found.subList(0, limit) : found;

        Names names = new Names(tenant);
        List<Entry> entries = events.stream().map(e -> entryOf(e, names)).toList();
        Cursor next = hasMore
                ? new Cursor(events.get(events.size() - 1).occurredAt(), events.get(events.size() - 1).id())
                : null;
        return new Page(entries, hasMore, next, scope);
    }

    /**
     * The newest {@link #EXPORT_LIMIT} lines under {@code filter}, for a file (UI audit J7-F9: the
     * licence listed "audit log export" and nothing implemented it).
     *
     * <p>An owner's act — the file leaves the page and the tenant's whole log is what an owner
     * administers — and the paid capability {@link LicenseFeature#AUDIT_LOG_EXPORT} names, so a
     * tenant whose plan lacks it is told so (402) rather than handed a half-working button. The
     * licence-free OSS install runs {@code unlimited}, which holds every feature.
     *
     * @throws AccessDeniedException for a member
     */
    @Transactional(readOnly = true)
    public Export export(AuthenticatedUser caller, Filter filter) {
        if (!caller.canAdministerTenant()) {
            throw new AccessDeniedException("only an organization owner can export the audit log");
        }
        licenses.requireFeature(caller, LicenseFeature.AUDIT_LOG_EXPORT);
        List<Entry> all = new ArrayList<>();
        Filter next = new Filter(filter.projectId(), filter.actions(), filter.actorId(), filter.from(),
                filter.to(), null);
        boolean more = true;
        while (more && all.size() < EXPORT_LIMIT) {
            Page page = page(caller, next, Math.min(MAX_LIMIT, EXPORT_LIMIT - all.size()));
            all.addAll(page.entries());
            more = page.hasMore();
            next = new Filter(next.projectId(), next.actions(), next.actorId(), next.from(), next.to(), page.next());
        }
        return new Export(List.copyOf(all), more);
    }

    private Entry entryOf(AuditEvent e, Names names) {
        Map<String, String> meta = e.metadata();
        UUID subjectId = SUBJECT_USER_KEYS.stream()
                .map(meta::get).filter(v -> v != null).map(Ids::parseOrNull)
                .filter(v -> v != null).findFirst().orElse(null);
        UUID projectId = "project".equals(e.targetType())
                ? e.targetId()
                : Ids.parseOrNull(meta.get(AuditService.PROJECT_ID_KEY));
        String projectName = projectId == null ? null : names.project(projectId, meta.get("name"));
        return new Entry(
                e.id(), e.occurredAt(),
                e.actorId(), e.actorId() == null ? null : names.user(e.actorId()),
                e.action(), e.targetType(), e.targetId(),
                targetLabel(e, projectName),
                subjectId, subjectId == null ? null : names.user(subjectId),
                projectId, projectName,
                meta);
    }

    /** What a line's target is called, from what the line itself recorded or the target's own row. */
    private static @Nullable String targetLabel(AuditEvent e, @Nullable String projectName) {
        Map<String, String> meta = e.metadata();
        return switch (e.targetType()) {
            case "project" -> projectName;
            case "schema_version" -> meta.containsKey("version") ? "v" + meta.get("version") : null;
            case "worksheet" -> meta.get("title");
            case "token" -> meta.get("name");
            default -> null;
        };
    }

    /** Each user and project looked up once per page, however many lines name it. */
    private final class Names {
        private final TenantContext tenant;
        private final Map<UUID, Optional<String>> userNames = new HashMap<>();
        private final Map<UUID, Optional<String>> projectNames = new HashMap<>();

        Names(TenantContext tenant) {
            this.tenant = tenant;
        }

        @Nullable String user(UUID id) {
            return userNames.computeIfAbsent(id,
                    key -> users.findById(key).map(User::displayName)).orElse(null);
        }

        /** The project's name, else what the line recorded when it was created (deleted since). */
        @Nullable String project(UUID id, @Nullable String recordedName) {
            Optional<String> live = projectNames.computeIfAbsent(id,
                    key -> projects.findById(tenant, key).map(Project::name));
            return live.orElse(recordedName);
        }
    }
}
