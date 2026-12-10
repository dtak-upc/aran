package edu.upc.dtak.aran.app.web;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import edu.upc.dtak.aran.app.web.dto.WorksheetDtos.SaveWorksheetRequest;
import edu.upc.dtak.aran.app.web.dto.WorksheetDtos.WorksheetDto;
import edu.upc.dtak.aran.app.web.dto.WorksheetDtos.WorksheetSummaryDto;
import edu.upc.dtak.aran.core.domain.worksheet.Worksheet;
import edu.upc.dtak.aran.core.domain.worksheet.WorksheetSummary;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.identity.ProjectAccess;
import edu.upc.dtak.aran.core.service.WorksheetService;
import jakarta.validation.Valid;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.jspecify.annotations.Nullable;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/**
 * A project's saved worksheets (UI audit W-B9, owner ruling UI-OD5).
 *
 * <p>Every endpoint asks {@link ProjectAccess} first, and the service then requires the worksheet
 * to be that project's (S2-1's by-id rule). Any member of the project lists and reads them; only a
 * worksheet's owner saves over it or deletes it (403 with the way out named: duplicate it).
 *
 * <p>Concurrency is HTTP's own: a read answers {@code ETag: "<version>"}, and a {@code PUT} must
 * send {@code If-Match} with the version it edited. A missing one is a 428 — a save that does not
 * say what it edited is exactly the lost update this guards against. A stale one is a <b>409</b>
 * ({@code VERSION_CONFLICT}) rather than the 412 a cache would expect, because what the client does
 * next is a user's decision about two edits ("Load theirs / Save mine as a copy"), and 409 is the
 * family the rest of the API answers state conflicts in.
 */
@Tag(name = "Worksheets")
@RestController
@RequestMapping("/api/projects/{projectId}/worksheets")
public class WorksheetController {

    private final WorksheetService worksheets;
    private final ProjectCaller projectCaller;

    public WorksheetController(WorksheetService worksheets, ProjectCaller projectCaller) {
        this.worksheets = worksheets;
        this.projectCaller = projectCaller;
    }

    /** The project's worksheets, most recently saved first, without their tabs. */
    @Operation(operationId = "listWorksheets")
    @GetMapping
    public List<WorksheetSummaryDto> list(@PathVariable UUID projectId) {
        AuthenticatedUser caller = projectCaller.requireRead(projectId);
        List<WorksheetSummary> rows = worksheets.list(caller, projectId);
        Map<UUID, String> names = worksheets.ownerNames(rows.stream().map(WorksheetSummary::ownerId).toList());
        return rows.stream().map(s -> WorksheetSummaryDto.from(s, names.get(s.ownerId()), caller.userId())).toList();
    }

    /** Save a new worksheet, owned by the caller: 201 with it, at version 1. */
    @Operation(operationId = "createWorksheet")
    @ApiResponse(responseCode = "201", description = "Created.")
    @PostMapping
    public ResponseEntity<WorksheetDto> create(@PathVariable UUID projectId, @Valid @RequestBody SaveWorksheetRequest body) {
        AuthenticatedUser caller = projectCaller.requireRead(projectId);
        Worksheet created = worksheets.create(caller, projectId, body.title(), body.domainTabs());
        return withEtag(ResponseEntity.status(HttpStatus.CREATED), created, caller);
    }

    @Operation(operationId = "getWorksheet")
    @GetMapping("/{worksheetId}")
    public ResponseEntity<WorksheetDto> get(@PathVariable UUID projectId, @PathVariable UUID worksheetId) {
        AuthenticatedUser caller = projectCaller.requireRead(projectId);
        return withEtag(ResponseEntity.ok(), worksheets.get(caller, projectId, worksheetId), caller);
    }

    /** Save over a worksheet the caller owns; {@code If-Match} names the version they edited. */
    @Operation(operationId = "saveWorksheet")
    @ApiResponse(responseCode = "409", description = "VERSION_CONFLICT: the worksheet was saved elsewhere after the version If-Match "
            + "names.")
    @ApiResponse(responseCode = "428", description = "No If-Match header: send the ETag of the version the edit started from.")
    @PutMapping("/{worksheetId}")
    public ResponseEntity<WorksheetDto> save(@PathVariable UUID projectId, @PathVariable UUID worksheetId,
                                             // Optional to Spring so that its absence is the 428 below,
                                             // not a generic 400; required to every client.
                                             @Parameter(required = true, description = "The ETag of the version the edit started from.")
                                             @RequestHeader(value = HttpHeaders.IF_MATCH, required = false) @Nullable String ifMatch,
                                             @Valid @RequestBody SaveWorksheetRequest body) {
        AuthenticatedUser caller = projectCaller.requireRead(projectId);
        if (ifMatch == null || ifMatch.isBlank()) {
            throw new ResponseStatusException(HttpStatus.PRECONDITION_REQUIRED,
                    "Send If-Match with the version of the worksheet you edited, so a save made "
                            + "elsewhere since is not overwritten.");
        }
        Worksheet saved = worksheets.save(caller, projectId, worksheetId, version(ifMatch),
                body.title(), body.domainTabs());
        return withEtag(ResponseEntity.ok(), saved, caller);
    }

    /** Delete a worksheet the caller owns; an {@code If-Match}, when sent, must still match. */
    @Operation(operationId = "deleteWorksheet")
    @ApiResponse(responseCode = "409", description = "VERSION_CONFLICT: an If-Match was sent and the worksheet was saved elsewhere "
            + "after that version.")
    @DeleteMapping("/{worksheetId}")
    public ResponseEntity<Void> delete(@PathVariable UUID projectId, @PathVariable UUID worksheetId,
                                       @RequestHeader(value = HttpHeaders.IF_MATCH, required = false) @Nullable String ifMatch) {
        AuthenticatedUser caller = projectCaller.requireRead(projectId);
        worksheets.delete(caller, projectId, worksheetId,
                ifMatch == null || ifMatch.isBlank() ? null : version(ifMatch));
        return ResponseEntity.noContent().build();
    }

    private ResponseEntity<WorksheetDto> withEtag(ResponseEntity.BodyBuilder builder, Worksheet w,
                                                  AuthenticatedUser caller) {
        String ownerName = worksheets.ownerNames(List.of(w.ownerId())).get(w.ownerId());
        return builder.eTag(etag(w.version())).body(WorksheetDto.from(w, ownerName, caller.userId()));
    }

    static String etag(long version) {
        return "\"" + version + "\"";
    }

    /**
     * The version an {@code If-Match} names: {@code "3"}, also tolerating a weak {@code W/"3"} and
     * a bare {@code 3} — a client that sent one meant the same thing.
     *
     * @throws IllegalArgumentException (a 400) for anything else, including {@code *}: a save must
     *         say which version it edited, and "any" is not one
     */
    static long version(String ifMatch) {
        String value = ifMatch.trim();
        if (value.startsWith("W/")) {
            value = value.substring(2);
        }
        if (value.length() >= 2 && value.startsWith("\"") && value.endsWith("\"")) {
            value = value.substring(1, value.length() - 1);
        }
        try {
            long version = Long.parseLong(value);
            if (version >= 1) {
                return version;
            }
        } catch (NumberFormatException e) {
            // fall through to the sentence below
        }
        throw new IllegalArgumentException("If-Match must name the worksheet version you edited, "
                + "as its ETag gave it (for example \"3\"), not " + ifMatch + ".");
    }
}
