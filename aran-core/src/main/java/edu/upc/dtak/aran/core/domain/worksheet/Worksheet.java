package edu.upc.dtak.aran.core.domain.worksheet;

import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

/**
 * A saved worksheet (UI audit W-B9, owner ruling UI-OD5): a project's set of workbench tabs, owned
 * by the member who created it and readable by every member of the project.
 *
 * <p>Only the owner may change or delete it; another member reads it and duplicates it to edit
 * ("read-only for non-owners, Duplicate to edit", §4.3 S9). {@code version} counts saves, and every
 * save is a compare-and-set on it, so a second browser that opened an older version is refused
 * rather than allowed to overwrite the first.
 *
 * @param tabsJson the tabs, as {@link WorksheetTabs} writes them — opaque to the adapter
 * @param version  1 at creation, one more at every save
 * @param updatedBy who saved it last; the owner, while only the owner may save
 */
@NullMarked
public record Worksheet(
        UUID id,
        UUID tenantId,
        UUID projectId,
        UUID ownerId,
        String title,
        String tabsJson,
        long version,
        Instant createdAt,
        Instant updatedAt,
        @Nullable UUID updatedBy
) {

    public static final int MAX_TITLE = 200;

    public Worksheet {
        title = requireTitle(title);
        if (version < 1) {
            throw new IllegalArgumentException("a worksheet's version starts at 1");
        }
    }

    /** A new worksheet, version 1, with {@code tabs} validated against the store's caps. */
    public static Worksheet create(UUID id, UUID tenantId, UUID projectId, UUID ownerId, String title,
                                   List<WorksheetTab> tabs, Instant at) {
        return new Worksheet(id, tenantId, projectId, ownerId, title,
                WorksheetTabs.toJson(WorksheetTabs.validate(tabs)), 1, at, at, ownerId);
    }

    /** This worksheet saved again by {@code by}: new title and tabs, the next version. */
    public Worksheet saved(String newTitle, List<WorksheetTab> tabs, UUID by, Instant at) {
        return new Worksheet(id, tenantId, projectId, ownerId, newTitle,
                WorksheetTabs.toJson(WorksheetTabs.validate(tabs)), version + 1, createdAt, at, by);
    }

    public List<WorksheetTab> tabs() {
        return WorksheetTabs.fromJson(tabsJson);
    }

    public boolean ownedBy(UUID userId) {
        return ownerId.equals(userId);
    }

    /** Whether one of its stored tabs has this id — what a product's lineage may name. */
    public boolean hasTab(String tabId) {
        return tabs().stream().anyMatch(t -> t.id().equals(tabId));
    }

    /**
     * @throws IllegalArgumentException with a sentence for the person naming it
     */
    static String requireTitle(@Nullable String title) {
        if (title == null || title.isBlank()) {
            throw new IllegalArgumentException("A worksheet needs a name.");
        }
        String trimmed = title.trim();
        if (trimmed.length() > MAX_TITLE) {
            throw new IllegalArgumentException("A worksheet name holds at most " + MAX_TITLE + " characters.");
        }
        return trimmed;
    }
}
