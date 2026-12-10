package edu.upc.dtak.aran.core.domain.worksheet;

import java.time.Instant;
import java.util.Set;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

/**
 * What a worksheet tab remembers about its last run — enough for "ran 3 min ago · 1,000+ rows ·
 * v3", and never a row of the result (UI audit §4.3 S9). A worksheet is a record of questions:
 * result rows at rest here would be a second, ungoverned copy of the data, readable by every
 * member of the project.
 *
 * @param lang         the tier that ran, {@code oql} or {@code sql}
 * @param rowCount     rows on the first page of the answer
 * @param hasMore      the answer had more rows than that page
 * @param plannedMs    planning time, as the engine reported it; null for a SQL-tier run
 * @param ranMs        execution time, as the engine reported it
 * @param schemaVersion the ACTIVE schema version number the run executed against, when known
 * @param access       how the run read its sources, summarised: {@code MATERIALIZED} (every read
 *                     from a lake copy), {@code FEDERATED} (every read live), {@code MIXED}; null
 *                     when the run did not say
 */
@NullMarked
public record WorksheetRunMeta(
        Instant ranAt,
        String lang,
        long rowCount,
        boolean hasMore,
        @Nullable Long plannedMs,
        @Nullable Long ranMs,
        @Nullable Integer schemaVersion,
        @Nullable String access
) {

    /** The engine's access words a run summary may carry (query-engine `AccessMode`). */
    static final Set<String> ACCESS_WORDS = Set.of("MATERIALIZED", "FEDERATED", "MIXED", "UNKNOWN");

    public WorksheetRunMeta {
        if (ranAt == null) {
            throw new IllegalArgumentException("a tab's last run needs the time it ran");
        }
        WorksheetTab.requireLang(lang, "a tab's last run");
        if (rowCount < 0) {
            throw new IllegalArgumentException("a tab's last run cannot have a negative row count");
        }
        if ((plannedMs != null && plannedMs < 0) || (ranMs != null && ranMs < 0)) {
            throw new IllegalArgumentException("a tab's last run cannot have a negative duration");
        }
        if (access != null && !ACCESS_WORDS.contains(access)) {
            throw new IllegalArgumentException(
                    "a tab's last run read its sources as one of " + ACCESS_WORDS + ", not '" + access + "'");
        }
    }
}
