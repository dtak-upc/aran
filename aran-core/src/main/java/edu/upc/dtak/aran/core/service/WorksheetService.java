package edu.upc.dtak.aran.core.service;

import edu.upc.dtak.aran.core.domain.UserRepository;
import edu.upc.dtak.aran.core.domain.worksheet.Worksheet;
import edu.upc.dtak.aran.core.domain.worksheet.WorksheetRepository;
import edu.upc.dtak.aran.core.domain.worksheet.WorksheetSummary;
import edu.upc.dtak.aran.core.domain.worksheet.WorksheetTab;
import edu.upc.dtak.aran.core.domain.worksheet.WorksheetTitles;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import java.time.Instant;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Saved worksheets (UI audit W-B9, owner ruling UI-OD5): a project's workbench tabs, kept on the
 * server so they outlive one browser and can be read by the project's other members.
 *
 * <p>Project visibility is the caller's job, through {@code ProjectAccess}, as on every other
 * project-scoped surface; this service then requires the worksheet to be that project's (a project
 * the caller can see must not be a door to every worksheet in the tenant by id). Reading is open to
 * the project; changing is the owner's alone — another member duplicates it to edit (Snowsight's
 * shared worksheets work the same way: viewers run and copy, the owner edits).
 *
 * <p>Every save names the version it edited ({@code If-Match}) and is a compare-and-set on it, so
 * the same worksheet open in two browsers cannot silently lose one browser's work: the second save
 * is a 409 the client answers with "Load theirs / Save mine as a copy".
 */
@Service
@NullMarked
public class WorksheetService {

    private final WorksheetRepository repository;
    private final UserRepository users;
    private final AuditService audit;

    public WorksheetService(WorksheetRepository repository, UserRepository users, AuditService audit) {
        this.repository = repository;
        this.users = users;
        this.audit = audit;
    }

    /** The project's worksheets, most recently saved first, without their tabs. */
    public List<WorksheetSummary> list(AuthenticatedUser caller, UUID projectId) {
        return repository.findByProject(caller.tenant(), projectId);
    }

    /**
     * The names of the project's worksheets among {@code ids}, by id — a products listing's
     * "From worksheet X, tab Y" (W-B10). One read for all of them, each tabs document parsed once;
     * an id that is gone, or another project's, is simply absent.
     */
    public Map<UUID, WorksheetTitles> titles(AuthenticatedUser caller, UUID projectId, Collection<UUID> ids) {
        Map<UUID, WorksheetTitles> out = new LinkedHashMap<>();
        if (ids.isEmpty()) {
            return out;
        }
        for (Worksheet w : repository.findAllById(caller.tenant(), ids)) {
            if (w.projectId().equals(projectId)) {
                out.put(w.id(), WorksheetTitles.of(w));
            }
        }
        return out;
    }

    /**
     * @throws ResourceNotFoundException when it does not exist in the caller's tenant, or belongs
     *         to another project — the two are indistinguishable on purpose
     */
    public Worksheet get(AuthenticatedUser caller, UUID projectId, UUID worksheetId) {
        return repository.findById(caller.tenant(), worksheetId)
                .filter(w -> w.projectId().equals(projectId))
                .orElseThrow(() -> new ResourceNotFoundException("Worksheet not found: " + worksheetId));
    }

    /** Save a new worksheet, owned by the caller, at version 1. */
    @Transactional
    public Worksheet create(AuthenticatedUser caller, UUID projectId, String title, List<WorksheetTab> tabs) {
        Worksheet created = repository.create(caller.tenant(), Worksheet.create(UUID.randomUUID(),
                caller.tenantId(), projectId, caller.userId(), title, tabs, Instant.now()));
        audit.worksheetCreated(caller, created.id(), projectId, created.title(), tabs.size());
        return created;
    }

    /**
     * Save over an existing worksheet.
     *
     * @param expectedVersion the version the caller opened and edited ({@code If-Match})
     * @throws AccessDeniedException when the caller is not its owner
     * @throws ConflictException     ({@link ConflictException#VERSION_CONFLICT}) when it was saved
     *                               elsewhere since that version
     */
    @Transactional
    public Worksheet save(AuthenticatedUser caller, UUID projectId, UUID worksheetId, long expectedVersion,
                          String title, List<WorksheetTab> tabs) {
        Worksheet current = get(caller, projectId, worksheetId);
        requireOwner(caller, current);
        Worksheet saved = current.saved(title, tabs, caller.userId(), Instant.now());
        if (current.version() != expectedVersion
                || !repository.update(caller.tenant(), saved, expectedVersion)) {
            throw versionConflict(caller, worksheetId, expectedVersion);
        }
        audit.worksheetSaved(caller, worksheetId, projectId, saved.title(), saved.version(), tabs.size());
        return saved;
    }

    /**
     * Delete a worksheet. Products created from it keep their definition and lose only the link
     * back to it ({@code data_product.origin_worksheet_id} is set to null by the database, V48).
     *
     * @param expectedVersion the version the caller last saw, when it sent one: a delete of a
     *                        worksheet saved elsewhere since is refused like a save would be
     */
    @Transactional
    public void delete(AuthenticatedUser caller, UUID projectId, UUID worksheetId, @Nullable Long expectedVersion) {
        Worksheet current = get(caller, projectId, worksheetId);
        requireOwner(caller, current);
        if (expectedVersion != null && current.version() != expectedVersion) {
            throw versionConflict(caller, worksheetId, expectedVersion);
        }
        repository.delete(caller.tenant(), worksheetId);
        audit.worksheetDeleted(caller, worksheetId, projectId, current.title());
    }

    /** Display names for owners, by id; an id whose user row is gone is simply absent. */
    public Map<UUID, String> ownerNames(Collection<UUID> ownerIds) {
        Map<UUID, String> names = new LinkedHashMap<>();
        for (UUID id : ownerIds) {
            if (!names.containsKey(id)) {
                users.findById(id).ifPresent(u -> names.put(id, u.displayName()));
            }
        }
        return names;
    }

    private static void requireOwner(AuthenticatedUser caller, Worksheet worksheet) {
        if (!worksheet.ownedBy(caller.userId())) {
            throw new AccessDeniedException("Only the owner of '" + worksheet.title()
                    + "' can change it. Duplicate it to edit a copy of your own.");
        }
    }

    private ConflictException versionConflict(AuthenticatedUser caller, UUID worksheetId, long expected) {
        long now = repository.findById(caller.tenant(), worksheetId).map(Worksheet::version).orElse(expected);
        return new ConflictException(ConflictException.VERSION_CONFLICT,
                "This worksheet was saved elsewhere after the version you opened (v" + expected
                        + "; it is now v" + now + "). Load theirs to see it, or save yours as a copy.");
    }
}
