package edu.upc.dtak.aran.operators.queryengine.plan;

import edu.upc.dtak.aran.core.domain.ColumnProfile;
import org.jspecify.annotations.Nullable;

/**
 * Per-ordinal profile evidence a {@link org.apache.calcite.schema.Table} can offer the
 * metadata layer, unwrapped from a {@link org.apache.calcite.plan.RelOptTable} via
 * {@code scan.getTable().unwrap(ProfileBackedTable.class)} — see {@link AranRelMdDistinctRowCount}
 * and {@link AranRelMdSelectivity}, the only callers.
 *
 * <p>Ordinals index the table's own {@code getRowType()} order (the class's global property
 * IRIs, sorted), exactly as {@link WrapperStatistic} indexes its key bitsets. Both {@code null}
 * for an ordinal that is out of range, unmapped in this source, or has no {@code ColumnProfile}
 * at all — evidence is opt-in, never guessed.
 *
 * <p>A table supplies only {@link #profileAt}, because which profile speaks for a column is the
 * one thing that differs per table; what a profile is evidence of is fixed here, once.
 */
interface ProfileBackedTable {

    /** The profile that speaks for the column at {@code ordinal}, or {@code null} for none. */
    @Nullable ColumnProfile profileAt(int ordinal);

    /**
     * Exact distinct-value count ({@code ColumnProfile.cardinality}), or {@code null} if unknown.
     *
     * <p>{@code cardinality <= 0} is treated the same as no profile at all: it is what an
     * all-NULL (or never-profiled) column reports, not "zero distinct rows" — handing it to
     * Calcite as a literal 0/negative NDV would fabricate a precise-looking fact ("exactly this
     * many distinct values") the profile does not actually support.
     */
    default @Nullable Double columnNdv(int ordinal) {
        ColumnProfile profile = profileAt(ordinal);
        return profile == null || profile.cardinality() <= 0 ? null : (double) profile.cardinality();
    }

    /** Null fraction ({@code ColumnProfile.incompleteness}), or {@code null} if unknown. */
    default @Nullable Double columnNullFraction(int ordinal) {
        ColumnProfile profile = profileAt(ordinal);
        return profile == null ? null : profile.incompleteness();
    }
}
