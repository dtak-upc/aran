package edu.upc.dtak.aran.operators.queryengine.plan;

import com.google.common.collect.ImmutableList;
import edu.upc.dtak.aran.core.domain.ColumnProfile;
import edu.upc.dtak.aran.operators.queryengine.MappingCatalog;
import org.apache.calcite.rel.RelCollation;
import org.apache.calcite.rel.RelReferentialConstraint;
import org.apache.calcite.schema.Statistic;
import org.apache.calcite.util.ImmutableBitSet;
import org.jspecify.annotations.Nullable;

import java.util.List;
import java.util.Set;

/**
 * Calcite {@link Statistic} for a <em>single wrapper</em>, backed by that wrapper's own
 * freyja profile.
 *
 * <p>An integrated class is a UNION ALL over its wrappers, so a statistic for the whole class
 * would have to sum row counts and refuse to declare any key at all once the class has more
 * than one source, because the union can introduce duplicates even when a column is unique
 * within each source. Key-aware join estimation would then switch off for precisely the
 * classes integration exists to produce.
 *
 * <p>A wrapper has no such problem: it is one source by construction, so
 * {@code cardinality/uniqueness} row counts and exact single-column keys are both
 * meaningful. Attaching statistics here — and planning the union over the members rather
 * than scanning the class — is what lets the planner reason about the union's members
 * individually.
 *
 * <p>Ordinals index {@link WrapperTable#getRowType}'s column order, i.e. the class's global
 * property IRIs. A column the class declares but this source does not supply is NULL-padded in
 * the view body, so it resolves to no profile and can never be reported as a key.
 */
final class WrapperStatistic implements Statistic {

    private final MappingCatalog.SourceView source;
    /** The class's global property IRIs, in row-type order. */
    private final List<String> globalColumns;
    /** This member's class and the whole catalog — for {@link #getReferentialConstraints()}. */
    private final MappingCatalog.@Nullable IntegratedClass cls;
    private final @Nullable MappingCatalog catalog;

    /**
     * The column types, as DuckDB's DESCRIBE spells them in a profile's {@code sourceType},
     * whose every value is a BIGINT: the cast to BIGINT maps each to itself.
     */
    private static final Set<String> STORED_INTEGER = Set.of(
            "TINYINT", "SMALLINT", "INTEGER", "BIGINT", "UTINYINT", "USMALLINT", "UINTEGER");

    /**
     * The member's class and its catalog let {@link #getReferentialConstraints()} expose the
     * accepted joins as below-union {@code u_A → u_B} constraints; a {@code null} class or
     * catalog yields none.
     */
    WrapperStatistic(MappingCatalog.SourceView source, List<String> globalColumns,
                     MappingCatalog.@Nullable IntegratedClass cls, @Nullable MappingCatalog catalog) {
        this.source = source;
        this.globalColumns = globalColumns;
        this.cls = cls;
        this.catalog = catalog;
    }

    /** {@code null} (Calcite's "unknown") when the wrapper has not been profiled. */
    @Override
    public @Nullable Double getRowCount() {
        return source.rowCount() > 0 ? (double) source.rowCount() : null;
    }

    @Override
    public boolean isKey(ImmutableBitSet columns) {
        if (columns.isEmpty()) {
            return false;
        }
        for (int i : columns) {
            if (!isSingleColumnKey(i)) {
                return false;
            }
        }
        return true;
    }

    @Override
    public List<ImmutableBitSet> getKeys() {
        List<ImmutableBitSet> keys = new java.util.ArrayList<>();
        for (int i = 0; i < globalColumns.size(); i++) {
            if (isSingleColumnKey(i)) {
                keys.add(ImmutableBitSet.of(i));
            }
        }
        return ImmutableList.copyOf(keys);
    }

    /**
     * Key evidence must be exact ({@link ColumnProfile#exactlyUnique()}, the domain's one
     * exactness test, so the bar cannot drift from what freyja means by unique). A
     * {@code HARVESTED}-subject profile (Phase 4B: PostgreSQL's approximate
     * {@code pg_stats.n_distinct}) never testifies to a key regardless of its value; its
     * cardinality/NDV still feed {@link ProfileBackedTable#columnNdv} unchanged — only key
     * detection is gated. The loop {@code continue}s past a HARVESTED row rather than returning,
     * because since V36 a HARVESTED and a SNAPSHOT generation can coexist for one physical column
     * and list order must not decide whether the exact evidence is seen.
     */
    private boolean isSingleColumnKey(int ordinal) {
        ColumnProfile evidence = keyEvidence(ordinal);
        return evidence != null && evidence.exactlyUnique();
    }

    /**
     * Whether the column at {@code ordinal} is a key whose evidence measured an integer column.
     *
     * <p>A profile counts distinct values as the copy stores them; a join compares them after
     * the {@code u_} view's cast. Text {@code 1} and {@code 01}, or the doubles {@code 1.0} and
     * {@code 1.4}, are two values as stored and one BIGINT, so a column unique as stored can
     * repeat a key once cast. For a column stored as one of {@link #STORED_INTEGER} the cast
     * changes nothing, and unique as stored is unique in the join.
     */
    boolean isIntegerKey(int ordinal) {
        ColumnProfile evidence = keyEvidence(ordinal);
        return evidence != null && evidence.exactlyUnique()
                && STORED_INTEGER.contains(evidence.sourceType());
    }

    /** The profile that may testify whether the column at {@code ordinal} is a key, if any. */
    private @Nullable ColumnProfile keyEvidence(int ordinal) {
        if (ordinal < 0 || ordinal >= globalColumns.size()) {
            return null;
        }
        // A global column this source does not supply is a NULL literal in the view body —
        // no profile, and certainly not a key.
        String sourceColumn = source.columnMap().get(globalColumns.get(ordinal));
        if (sourceColumn == null) {
            return null;
        }
        for (ColumnProfile cp : source.profiles()) {
            // An estimate (HARVESTED / FEDERATED_LIVE) is skipped, not final: keep scanning
            // for exact evidence.
            if (cp.columnName().equals(sourceColumn) && cp.admissibleAsKeyEvidence()) {
                return cp;
            }
        }
        return null;
    }

    /**
     * The accepted joins whose referencing side is this member's class, as below-union
     * {@code u_A → u_B} constraints — but only to a target class with a single source, the one
     * shape where a {@code u_} view is a sound referent (see {@link ReferentialConstraints}).
     * Tier-tagged as their edges are; empty when class or catalog is absent. Exposing a
     * {@code HYPOTHESIS} edge changes no estimate — no metadata handler in the chain reads
     * referential constraints — and cannot drive join elimination, which
     * {@link AranJoinRemoveRule} refuses below {@code DECLARED}.
     */
    @Override
    public List<RelReferentialConstraint> getReferentialConstraints() {
        if (cls == null || catalog == null) {
            return ImmutableList.of();
        }
        return ImmutableList.copyOf(ReferentialConstraints.forWrapperMember(catalog, cls, source));
    }

    @Override
    public List<RelCollation> getCollations() {
        return ImmutableList.of();
    }
}
