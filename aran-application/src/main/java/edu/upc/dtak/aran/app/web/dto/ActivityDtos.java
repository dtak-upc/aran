package edu.upc.dtak.aran.app.web.dto;

import edu.upc.dtak.aran.core.service.ActivityService;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.jspecify.annotations.Nullable;

/**
 * Data-transfer objects for the Activity page and the dashboard's recent feed (UI audit J7-F9,
 * J7-F10, J1-F11): audit lines a person can read without a second request.
 */
public final class ActivityDtos {

    private ActivityDtos() {
    }

    /**
     * One audit line with the names the log only stores as ids. Every name is null when what it
     * names no longer exists, and the page says so in words; none is ever an id dressed as a name.
     *
     * @param actorId      who did it; null for system work
     * @param actorName    their display name
     * @param action       the stable action identifier, e.g. {@code tenant.member.added}
     * @param targetType   what kind of object the line is about
     * @param targetLabel  what that object is called: a project or worksheet name, a token's
     *                     name, a schema version as {@code v3}
     * @param subjectName  the person a member or token line is about
     * @param projectId    the project the line belongs to, when it belongs to one
     * @param detail       the facts only the stored metadata holds (role before and after, tokens
     *                     revoked, the version)
     */
    public record ActivityLine(
            UUID id,
            Instant ts,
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
    ) {
        public static ActivityLine from(ActivityService.Entry e) {
            return new ActivityLine(e.id(), e.occurredAt(), e.actorId(), e.actorName(), e.action(),
                    e.targetType(), e.targetId(), e.targetLabel(), e.subjectUserId(), e.subjectName(),
                    e.projectId(), e.projectName(), e.detail());
        }
    }

    /**
     * One page of the log, newest first.
     *
     * @param next  opaque; send it back as {@code before} for the next older page, absent on the
     *              last one
     * @param scope {@code TENANT} for an owner, who reads the whole log, or {@code PROJECTS} for a
     *              member, who reads the lines of the projects they belong to (UI-OD11) — the
     *              page says which, so a short log is not read as a quiet organization
     */
    public record ActivityPage(
            List<ActivityLine> events,
            boolean hasMore,
            @Nullable String next,
            ActivityService.Scope scope
    ) {
    }
}
