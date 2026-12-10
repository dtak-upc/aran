package edu.upc.dtak.aran.core.domain;

import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

/**
 * What one profiling run observed about the thing it profiled, beyond the {@link ColumnProfile}
 * rows it stored (UI audit J3-F10): how many rows it read, how long it took, and which columns it
 * left out and why.
 *
 * <p>One row per generation — {@code (datasetId, subject, classIri)}, the same key the profiles
 * are replaced under — so a re-profile replaces its own summary and never another generation's.
 * It is not part of the {@link Dataset} aggregate: a profile read needs the summary beside the
 * columns, but no job that saves a dataset row should have to carry (and risk reverting) it.
 *
 * <p>Without it the Profile tab could not say that a column is missing because it is entirely
 * NULL (freyja emits no profile for one), or that a column's distribution query failed, or that
 * the snapshot has no rows at all — every one of which read as "the column is just not there".
 *
 * @param rowCount      rows the run read; zero for an empty snapshot, which has no column profiles
 * @param elapsedMillis how long the sidecar took, as it reported it
 * @param excluded      columns with nothing to measure (every value NULL)
 * @param errors        columns whose measurement failed; nothing is stored for them
 */
@NullMarked
public record ProfileRun(
        UUID datasetId,
        String subject,
        @Nullable String classIri,
        long rowCount,
        long elapsedMillis,
        Instant profiledAt,
        List<ColumnNote> excluded,
        List<ColumnNote> errors) {

    /** A column and what the run said about it. */
    public record ColumnNote(String column, String reason) {}

    public ProfileRun {
        excluded = List.copyOf(excluded);
        errors = List.copyOf(errors);
    }
}
