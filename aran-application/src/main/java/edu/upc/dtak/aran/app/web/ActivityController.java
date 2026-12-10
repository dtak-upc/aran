package edu.upc.dtak.aran.app.web;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import edu.upc.dtak.aran.app.identity.CurrentUserResolver;
import edu.upc.dtak.aran.app.web.dto.ActivityDtos.ActivityLine;
import edu.upc.dtak.aran.app.web.dto.ActivityDtos.ActivityPage;
import edu.upc.dtak.aran.core.service.ActivityService;
import edu.upc.dtak.aran.core.service.ActivityService.Cursor;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Schema;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.Base64;
import java.util.List;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * The Activity page's read (UI audit J7-F9, J1-F11): the audit log, filtered, paged backwards and
 * readable. Open to every member of the tenant — the page is for "what happened to my work" as
 * much as for governance — with {@link ActivityService} deciding what each caller sees: an owner
 * the whole log, a member the lines of their projects (UI-OD11). Not reachable by an API token
 * ({@code TokenScopePolicy.ADMIN_ROUTES}): for an owner this is the administrative log.
 */
@Tag(name = "Activity")
@RestController
@RequestMapping("/api/activity")
@NullMarked
public class ActivityController {

    private final ActivityService activity;
    private final CurrentUserResolver currentUser;

    public ActivityController(ActivityService activity, CurrentUserResolver currentUser) {
        this.activity = activity;
        this.currentUser = currentUser;
    }

    /**
     * @param action    exact action identifiers, repeated; none means any
     * @param actorId   only lines this user performed
     * @param projectId only lines of this project; a project the caller cannot see answers empty
     * @param from      inclusive lower bound, ISO-8601 instant
     * @param to        exclusive upper bound, ISO-8601 instant
     * @param before    a previous page's {@code next}
     * @param limit     lines per page: 50 unless given, at most {@value ActivityService#MAX_LIMIT}
     */
    @Operation(operationId = "listActivity")
    @ApiResponse(responseCode = "400", description = "A filter value is malformed: an id, an instant, the page size or the cursor.")
    @GetMapping
    public ActivityPage list(
            @RequestParam(name = "action", required = false) @Nullable List<String> action,
            @RequestParam(name = "actorId", required = false) @Nullable String actorId,
            @RequestParam(name = "projectId", required = false) @Nullable String projectId,
            @RequestParam(name = "from", required = false) @Nullable String from,
            @RequestParam(name = "to", required = false) @Nullable String to,
            @RequestParam(name = "before", required = false) @Nullable String before,
            @Parameter(schema = @Schema(type = "integer", format = "int32"))
            @RequestParam(name = "limit", required = false) @Nullable String limit) {
        ActivityService.Page page = activity.page(
                currentUser.require(),
                new ActivityService.Filter(id("projectId", projectId), action == null ? List.of() : action,
                        id("actorId", actorId), instant("from", from), instant("to", to), decode(before)),
                pageSize(limit));
        return new ActivityPage(
                page.entries().stream().map(ActivityLine::from).toList(),
                page.hasMore(),
                page.next() == null ? null : encode(page.next()),
                page.scope());
    }

    /**
     * The same filters as {@link #list}, as a CSV file: the newest {@value ActivityService#EXPORT_LIMIT}
     * lines under them (UI audit J7-F9). An owner's, and gated by the licence's audit-export
     * feature ({@code 402} for a plan without it). {@code X-Aran-Export-Truncated} says whether
     * older lines were left out, so a file is never mistaken for the whole log.
     */
    @Operation(operationId = "exportActivity")
    @ApiResponse(responseCode = "400", description = "A filter value is malformed: an id or an instant.")
    @ApiResponse(responseCode = "402", description = "The license does not include the audit log export.")
    @GetMapping(value = "/export", produces = "text/csv")
    public ResponseEntity<byte[]> export(
            @RequestParam(name = "action", required = false) @Nullable List<String> action,
            @RequestParam(name = "actorId", required = false) @Nullable String actorId,
            @RequestParam(name = "projectId", required = false) @Nullable String projectId,
            @RequestParam(name = "from", required = false) @Nullable String from,
            @RequestParam(name = "to", required = false) @Nullable String to) {
        ActivityService.Export export = activity.export(
                currentUser.require(),
                new ActivityService.Filter(id("projectId", projectId), action == null ? List.of() : action,
                        id("actorId", actorId), instant("from", from), instant("to", to), null));
        String day = DateTimeFormatter.ISO_LOCAL_DATE.format(Instant.now().atOffset(ZoneOffset.UTC));
        return ResponseEntity.ok()
                .contentType(new MediaType("text", "csv", StandardCharsets.UTF_8))
                .header(HttpHeaders.CONTENT_DISPOSITION,
                        ContentDisposition.attachment().filename("aran-activity-" + day + ".csv").build().toString())
                .header("X-Aran-Row-Count", Integer.toString(export.entries().size()))
                .header("X-Aran-Export-Truncated", Boolean.toString(export.truncated()))
                .body(ActivityCsv.render(export.entries()).getBytes(StandardCharsets.UTF_8));
    }

    // Parsed here rather than bound by Spring so the 400 says what a valid filter looks like.
    private static @Nullable UUID id(String name, @Nullable String text) {
        if (text == null || text.isBlank()) {
            return null;
        }
        try {
            return UUID.fromString(text);
        } catch (IllegalArgumentException malformed) {
            throw new IllegalArgumentException("'" + name + "' is not an id");
        }
    }

    /** The page size, taken as text like the ids. The OpenAPI schema still says integer. */
    private static int pageSize(@Nullable String text) {
        if (text == null || text.isBlank()) {
            return ActivityService.DEFAULT_LIMIT;
        }
        try {
            return Integer.parseInt(text.trim());
        } catch (NumberFormatException malformed) {
            throw new IllegalArgumentException("'limit' is not a number");
        }
    }

    private static @Nullable Instant instant(String name, @Nullable String text) {
        if (text == null || text.isBlank()) {
            return null;
        }
        try {
            return Instant.parse(text);
        } catch (DateTimeParseException malformed) {
            throw new IllegalArgumentException("'" + name + "' is not an ISO-8601 instant, e.g. 2026-09-30T10:00:00Z");
        }
    }

    /**
     * The cursor as a client sees it: opaque, so a client cannot build one and the server may
     * change what it holds. {@code instant|id}, URL-safe base64.
     */
    static String encode(Cursor cursor) {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(
                (cursor.occurredAt() + "|" + cursor.id()).getBytes(StandardCharsets.UTF_8));
    }

    /** @throws IllegalArgumentException (a 400) for anything this server did not issue */
    static @Nullable Cursor decode(@Nullable String token) {
        if (token == null || token.isBlank()) {
            return null;
        }
        try {
            String decoded = new String(Base64.getUrlDecoder().decode(token), StandardCharsets.UTF_8);
            int bar = decoded.indexOf('|');
            if (bar < 1) {
                throw new IllegalArgumentException("not a page cursor");
            }
            return new Cursor(Instant.parse(decoded.substring(0, bar)), UUID.fromString(decoded.substring(bar + 1)));
        } catch (IllegalArgumentException | DateTimeParseException malformed) {
            throw new IllegalArgumentException(
                    "'before' is not a cursor this server issued; start from the newest page");
        }
    }
}
