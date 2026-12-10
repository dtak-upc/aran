package edu.upc.dtak.aran.operators.queryengine.plan;

import edu.upc.dtak.aran.core.domain.ColumnProfile;
import edu.upc.dtak.aran.operators.queryengine.MappingCatalog;
import edu.upc.dtak.aran.operators.queryengine.ViewNames;
import org.apache.calcite.DataContext;
import org.apache.calcite.linq4j.Enumerable;
import org.apache.calcite.rel.RelNode;
import org.apache.calcite.rel.type.RelDataType;
import org.apache.calcite.rel.type.RelDataTypeFactory;
import org.apache.calcite.rex.RexNode;
import org.apache.calcite.schema.ScannableTable;
import org.apache.calcite.schema.Statistic;
import org.apache.calcite.schema.impl.AbstractTable;
import org.jspecify.annotations.Nullable;

import java.util.List;
import java.util.Map;

/**
 * Calcite {@link org.apache.calcite.schema.Table} for one <em>union member</em> — a single
 * source's projected contribution to an integrated class, materialised in DuckDB as
 * {@code u_<sanitize(datasetId)>_<sanitize(classIri)>}.
 *
 * <p>Exists so the UNION ALL can live in the RelNode tree rather than only inside the
 * {@code int_} view definition. While an integrated class is one opaque
 * {@link IntegratedClassTable} scan, the planner cannot attribute cost to individual
 * sources, cannot push a predicate into one source but not another, and cannot see a key
 * that holds per source — every per-wrapper profile freyja computes is aggregated away
 * before Calcite sees it.
 *
 * <p><b>Columns are the class's full global-IRI vector</b>, identical to
 * {@link IntegratedClassTable#getRowType}, including properties this source does not
 * supply (NULL-padded in the {@code u_} view body). That makes every member of the union
 * type-aligned by construction, which is what {@code LogicalUnion} requires.
 *
 * <p>Statistics, by contrast, are emphatically <em>not</em> shared with the class: they are
 * this source's own (see {@link WrapperStatistic}).
 */
final class WrapperTable extends AbstractTable
        implements ScannableTable, ProfileBackedTable, PredicateBackedTable {

    private final MappingCatalog.SourceView source;
    private final MappingCatalog.IntegratedClass cls;
    private final List<RexNode> pulledUpPredicates;

    /**
     * The member's catalog identity, for {@code RelOptTable.unwrap(WrapperTable.class)} — the
     * same recovery pattern {@code ProfileBackedTable}/{@code PredicateBackedTable} established.
     * {@link PlacementDecider} walks the optimized plan's leaves with it; parsing the identity
     * back out of the lossy {@code u_…} view name is exactly what this avoids.
     */
    MappingCatalog.SourceView source() {
        return source;
    }

    /** The class this member belongs to — {@link PlanScans}' leaf identity, beside {@link #source()}. */
    MappingCatalog.IntegratedClass cls() {
        return cls;
    }

    /**
     * The class's global column vector and this member's statistic, computed once.
     *
     * <p>Calcite asks a table for its statistic repeatedly while planning — every
     * {@code getRowCount} and {@code areColumnsUnique} call on a scan goes through it — and both
     * {@link #getRowType} and {@link #getStatistic} were re-deriving the vector by streaming,
     * de-duplicating and sorting every source's key set on each call.
     */
    private final List<String> globalColumns;
    private final WrapperStatistic statistic;

    /** Whether the class enforces any denial constraint, counted as written, not as parsed. */
    private final boolean constrained;
    /**
     * This member's wrapper as {@link WrapperExpansion#probe} plans it, asked for once. Null
     * when it does not plan, and when it is not one SELECT straight off the snapshot: the plan
     * of anything else cannot be trusted for what the two questions below ask of it.
     */
    private @Nullable RelNode flatSelectPlan;
    private boolean wrapperProbed;

    WrapperTable(MappingCatalog.SourceView source, MappingCatalog.IntegratedClass cls) {
        this(source, cls, List.of(), null);
    }

    WrapperTable(MappingCatalog.SourceView source, MappingCatalog.IntegratedClass cls,
                 List<RexNode> pulledUpPredicates, @Nullable MappingCatalog catalog) {
        this(source, cls, pulledUpPredicates, catalog, !pulledUpPredicates.isEmpty());
    }

    /**
     * @param pulledUpPredicates the class's enforced denial constraints, parsed. Correct on a
     *        <em>member</em> and not only on {@code int_} because {@code DuckDbExecutor.buildDdl}
     *        applies the same conjunction to each member's body: selection distributes over union,
     *        σ(A ∪ B) = σ(A) ∪ σ(B), bag semantics included.
     * @param catalog the catalog {@code cls} belongs to, so {@link WrapperStatistic} can expose the
     *        accepted joins as below-union referential constraints; null builds a member with none.
     * @param constrained whether the class enforces any denial constraint <em>as written</em>.
     *        Not derivable from {@code pulledUpPredicates}: a constraint the planner could not
     *        parse yields no predicate and is still applied in the {@code u_} view body.
     */
    WrapperTable(MappingCatalog.SourceView source, MappingCatalog.IntegratedClass cls,
                 List<RexNode> pulledUpPredicates, @Nullable MappingCatalog catalog,
                 boolean constrained) {
        this.source = source;
        this.cls = cls;
        this.globalColumns = cls.globalColumns();
        this.statistic = new WrapperStatistic(source, this.globalColumns, cls, catalog);
        this.pulledUpPredicates = List.copyOf(pulledUpPredicates);
        this.constrained = constrained;
    }

    /**
     * Whether a scan of this member can yield fewer rows than its snapshot holds: the class
     * enforces a denial constraint (applied inside the {@code u_} view body, and what it rejects
     * goes to quarantine), or the wrapper is anything but a plain projection of the snapshot.
     *
     * <p>{@code AranJoinRemoveRule} asks this of the side it would remove. A foreign key says
     * every reference has a row in the referenced <em>table</em>; the join is against this
     * view, and a row the view dropped takes its referencing rows out of the join's result. A
     * plan without the join would bring them back.
     */
    boolean mayDropRows() {
        if (constrained) {
            return true;
        }
        RelNode plan = flatSelectPlan();
        return plan == null || !WrapperExpansion.keepsEveryRow(plan);
    }

    /**
     * Whether the column at {@code ordinal} holds, value for value, the snapshot column the
     * catalog records for it: the wrapper publishes that column untouched under the property's
     * name. A wrapper that does not plan, computes the column, or publishes another column
     * under this name answers false, and so does a property the catalog records two snapshot
     * columns for: the key evidence is about one of them, and nothing says which.
     *
     * <p>{@code AranJoinRemoveRule} asks this of every key column on both sides. The declared
     * foreign key and the profiled unique key were both resolved from the snapshot's column
     * names through {@code nx:sourceRef}; a join over {@code UPPER("id")}, or over
     * {@code "name" AS "id"}, is a join neither fact describes.
     */
    boolean passesThrough(int ordinal) {
        String published = source.columnMap().get(globalColumns.get(ordinal));
        RelNode plan = flatSelectPlan();
        if (published == null || plan == null) {
            return false;
        }
        Map<String, String> recorded = source.sourceRefs();
        // A snapshot column with no sourceRef goes by its own name, as in SrcTable's row type.
        return WrapperExpansion.passedThroughColumn(plan, published)
                .filter(raw -> published.equals(recorded.getOrDefault(raw, raw)))
                .filter(raw -> recorded.entrySet().stream().noneMatch(
                        e -> e.getValue().equals(published) && !e.getKey().equals(raw)))
                .isPresent();
    }

    /** {@link WrapperStatistic#isIntegerKey}, for the column at {@code ordinal}. */
    boolean isIntegerKey(int ordinal) {
        return statistic.isIntegerKey(ordinal);
    }

    private @Nullable RelNode flatSelectPlan() {
        if (!wrapperProbed) {
            flatSelectPlan = WrapperExpansion.selectsStraightFromSnapshot(source)
                    ? WrapperExpansion.probe(source).orElse(null)
                    : null;
            wrapperProbed = true;
        }
        return flatSelectPlan;
    }

    @Override
    public List<RexNode> pulledUpPredicates() {
        return pulledUpPredicates;
    }

    /** The DuckDB view name for this union member — {@link ViewNames#unionMember}. */
    static String viewName(MappingCatalog.SourceView source, MappingCatalog.IntegratedClass cls) {
        return ViewNames.unionMember(source.datasetId(), cls.iri());
    }

    @Override
    public RelDataType getRowType(RelDataTypeFactory typeFactory) {
        return rowType(cls, globalColumns, typeFactory);
    }

    /**
     * The row type of {@code cls}, without needing a member instance: the {@code int_} table's
     * ({@link IntegratedClassTable}, which the enforced-constraint probe plans over) and every
     * member's, including the one {@code OqlPlanner} builds that is <em>not</em> a scan of this
     * table — an EXPANDED wrapper's own plan over its {@code src_} relation, with a renaming
     * projection on top.
     *
     * <p>All of them have to be this one exactly, or the UNION ALL over the class's members is
     * not type-aligned and a constraint's parsed ordinals index a different row than the members
     * carry. One implementation so the members and the probe's table cannot drift apart.
     */
    static RelDataType rowType(MappingCatalog.IntegratedClass cls, RelDataTypeFactory typeFactory) {
        return rowType(cls, cls.globalColumns(), typeFactory);
    }

    private static RelDataType rowType(MappingCatalog.IntegratedClass cls,
                                       List<String> globalColumns, RelDataTypeFactory typeFactory) {
        RelDataTypeFactory.Builder builder = typeFactory.builder();
        for (String globalIri : globalColumns) {
            builder.add(globalIri, typeFactory.createTypeWithNullability(
                    typeFactory.createSqlType(XsdTypes.widenedType(cls, globalIri)), true));
        }
        return builder.build();
    }

    /** Per-source statistics — the point of this class. */
    @Override
    public Statistic getStatistic() {
        return statistic;
    }

    @Override
    public Enumerable<Object[]> scan(DataContext root) {
        throw new UnsupportedOperationException("Not executed by Calcite");
    }

    /** Ordinal (in {@link #globalColumns} order) → this source's own {@link ColumnProfile}. */
    @Override
    public @Nullable ColumnProfile profileAt(int ordinal) {
        if (ordinal < 0 || ordinal >= globalColumns.size()) {
            return null;
        }
        return source.profileOf(globalColumns.get(ordinal));
    }
}
