package edu.upc.dtak.aran.core.domain.worksheet;

import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

/**
 * One tab of a worksheet: its title, the tier it is on, and one buffer per tier — an OQL query and
 * the SQL written to debug it are different texts, and switching the tier never converts one into
 * the other (UI audit J5-F5).
 *
 * <p>The id is the client's (a browser-minted UUID): it is what a data product's lineage names
 * (W-B10, {@code data_product.origin_tab_id}), so it must survive every save of the worksheet.
 *
 * @param lang    the tier the tab is on, {@code oql} or {@code sql}
 * @param lastRun what its last run was, or null when it has not run
 */
@NullMarked
public record WorksheetTab(
        String id,
        String title,
        String lang,
        String oql,
        String sql,
        @Nullable WorksheetRunMeta lastRun
) {

    /** Matches the client's tab ids (UUIDs, or its fallback) with room to spare. */
    static final int MAX_ID = 64;
    static final int MAX_TITLE = 200;

    public WorksheetTab {
        if (id == null || id.isBlank() || id.length() > MAX_ID) {
            throw new IllegalArgumentException(
                    "every tab needs an id of 1 to " + MAX_ID + " characters");
        }
        if (title == null || title.isBlank()) {
            throw new IllegalArgumentException("every tab needs a title");
        }
        if (title.length() > MAX_TITLE) {
            throw new IllegalArgumentException(
                    "a tab title holds at most " + MAX_TITLE + " characters");
        }
        requireLang(lang, "tab '" + title + "'");
        if (oql == null || sql == null) {
            throw new IllegalArgumentException("tab '" + title + "' must carry both buffers, even empty");
        }
    }

    static void requireLang(@Nullable String lang, String what) {
        if (!"oql".equals(lang) && !"sql".equals(lang)) {
            throw new IllegalArgumentException(what + " must be in the oql or sql tier, not '" + lang + "'");
        }
    }
}
