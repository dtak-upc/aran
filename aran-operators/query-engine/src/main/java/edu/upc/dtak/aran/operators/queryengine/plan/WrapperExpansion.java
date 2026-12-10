package edu.upc.dtak.aran.operators.queryengine.plan;

import edu.upc.dtak.aran.core.util.Names;
import edu.upc.dtak.aran.operators.queryengine.MappingCatalog;
import edu.upc.dtak.aran.operators.queryengine.ViewNames;
import org.apache.calcite.plan.RelOptCluster;
import org.apache.calcite.rel.RelNode;
import org.apache.calcite.rel.core.CorrelationId;
import org.apache.calcite.rel.core.Filter;
import org.apache.calcite.rel.core.Join;
import org.apache.calcite.rel.core.Project;
import org.apache.calcite.rel.core.Sort;
import org.apache.calcite.rel.core.TableScan;
import org.apache.calcite.rel.logical.LogicalFilter;
import org.apache.calcite.rel.logical.LogicalProject;
import org.apache.calcite.rel.logical.LogicalSort;
import org.apache.calcite.rel.logical.LogicalTableScan;
import org.apache.calcite.rel.type.RelDataType;
import org.apache.calcite.rel.type.RelDataTypeField;
import org.apache.calcite.rex.RexBuilder;
import org.apache.calcite.rex.RexInputRef;
import org.apache.calcite.rex.RexNode;
import org.apache.calcite.schema.SchemaPlus;
import org.apache.calcite.sql.SqlCall;
import org.apache.calcite.sql.SqlIdentifier;
import org.apache.calcite.sql.SqlKind;
import org.apache.calcite.sql.SqlNode;
import org.apache.calcite.sql.SqlSelect;
import org.apache.calcite.sql.type.SqlTypeName;
import org.apache.calcite.tools.Frameworks;
import org.apache.calcite.tools.RelBuilder;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Phase 3A's wrapper expansion: plans a wrapper's own SQL text over a one-table schema standing
 * in for its {@code src_<sanitize(datasetId)>} snapshot relation ({@link SrcTable}), so a wrapper
 * that is a pure projection can be seen through instead of scanned as an opaque view.
 *
 * <p>{@link #probe} produces evidence, not a decision: a successful probe only means the
 * wrapper's text plans cleanly over the raw columns the catalog recorded for it
 * ({@code sourceRefs}/{@code columnMap} — see {@link MappingCatalog.SourceView}), and
 * {@code verify-wrapper} builds its {@code EXPANDED} verdict on it. {@link #pushExpandedMember}
 * is the decision, at plan time: it substitutes a member recorded {@code EXPANDED} into the
 * query's plan, or leaves the caller to scan its {@code u_} view. This class never executes
 * anything — {@link SrcTable#scan} throws exactly like
 * {@link WrapperTable#scan}/{@link IntegratedClassTable#scan}, because nothing here is meant to
 * run.
 */
public final class WrapperExpansion {

    private static final Logger log = LoggerFactory.getLogger(WrapperExpansion.class);

    /**
     * The literal token a wrapper's {@code FROM} clause carries in place of a real table name —
     * mirrors {@code WrapperVocab.SNAPSHOT_PLACEHOLDER} (aran-operators:bootstrapping) and the
     * substitution {@code WrapperSqlValidator} (aran-core) already performs to make the same
     * text parseable.
     */
    private static final String SNAPSHOT_PLACEHOLDER = "${SNAPSHOT}";

    private WrapperExpansion() {
    }

    /**
     * Plans {@code sv.wrapperSql()} over a schema containing only {@code sv}'s own
     * {@code src_<sanitize(datasetId)>} relation, returning the resulting tree — or
     * {@code Optional.empty()} for any reason the wrapper cannot be trusted as an expansion.
     *
     * <p>{@code ${SNAPSHOT}} is substituted with the view name <em>quoted</em>
     * ({@code "src_ds1"}, not {@code src_ds1}), for the same reason
     * {@code EnforcedConstraints.probeConstraint} quotes the view name it substitutes into its
     * own probe SQL: Calcite's default parser config upper-cases a bare (unquoted) identifier
     * before resolving it, while a quoted one resolves character-for-character. {@link Names#sqlName}
     * does not upper-case anything, so an unquoted reference to a mixed-case dataset id's view
     * name would look for a table this method never registered.
     *
     * <p>Two independent things can make a wrapper unusable, and both are logged (WARN) and
     * folded into the same empty result — the caller cannot act differently on one versus the
     * other, and a wrapper that fails either one simply stays {@code OPAQUE}:
     * <ul>
     *   <li><b>The text does not plan.</b> Parse, validation or conversion can all fail — a
     *       DuckDB-only construct Calcite's parser does not know, a column the catalog never
     *       recorded a {@code sourceRef} for, and so on — and every one of them surfaces as an
     *       {@link Exception}. An {@link Error} is deliberately not caught: it is not a
     *       statement about the wrapper.</li>
     *   <li><b>The text plans, but to something unusable.</b> {@link #unusablePart} screens the
     *       tree for a sub-query, correlation variable or dynamic parameter — the same three
     *       constructs {@code EnforcedConstraints.unusablePart} rejects from an enforced
     *       constraint, and for the identical reason: none of the three can be carried into a
     *       different planner's cluster later.</li>
     * </ul>
     */
    public static Optional<RelNode> probe(MappingCatalog.SourceView sv) {
        try {
            String viewName = ViewNames.srcView(sv.datasetId());

            SchemaPlus schema = Frameworks.createRootSchema(false);
            schema.add(viewName, new SrcTable(sv));

            RelNode tree = CalciteProbe.convert(schema, overSrcView(sv));
            String unusable = unusablePart(tree);
            if (unusable != null) {
                log.warn("Wrapper for dataset '{}' plans to a tree containing a {}, which"
                        + " cannot be carried as an expansion, so it stays OPAQUE: {}",
                        sv.datasetId(), unusable, sv.wrapperSql());
                return Optional.empty();
            }
            return Optional.of(tree);
        } catch (Exception e) {
            // Every way Calcite reports "this text does not plan over this schema" — parse,
            // validation and conversion failures alike — is an Exception, and every one of them
            // means the same thing here: this wrapper stays OPAQUE. Same discipline as
            // EnforcedConstraints.probeConstraint, for the same reason: a probe is allowed to
            // fail, a query is not.
            log.warn("Wrapper for dataset '{}' could not be planned over its src_ relation, so"
                    + " it stays OPAQUE: {}", sv.datasetId(), sv.wrapperSql(), e);
            return Optional.empty();
        }
    }

    /**
     * {@link EnforcedConstraints#unusablePart}, applied to a whole plan tree rather than one
     * pre-known filter condition. A wrapper's SELECT list can itself carry a scalar sub-query (e.g.
     * {@code SELECT (SELECT MAX(x) FROM ${SNAPSHOT}) FROM ${SNAPSHOT}}), which is a Project's
     * own expression, not a Filter's — so this walks every operator {@link PlanShape#walk}
     * already knows how to describe that can carry a Rex expression (Filter, Join, Project,
     * Sort) and delegates the actual "is this construct unusable" check to the one shared
     * implementation, rather than re-deciding it here.
     *
     * <p>{@code WrapperSqlValidator} rejects JOIN and anything but a single SELECT before a
     * wrapper is ever saved, so a real wrapper's plan is at most Scan → [Filter] → [Project] →
     * [Sort]. Join is screened anyway so a probe run against SQL that never went through that
     * validator — a test, or a graph written before it existed — degrades the same way instead
     * of silently skipping a join condition.
     */
    private static @Nullable String unusablePart(RelNode rel) {
        String found = null;
        if (rel instanceof Filter filter) {
            found = EnforcedConstraints.unusablePart(filter.getCondition());
        } else if (rel instanceof Join join) {
            found = EnforcedConstraints.unusablePart(join.getCondition());
        } else if (rel instanceof Project project) {
            for (RexNode expr : project.getProjects()) {
                found = EnforcedConstraints.unusablePart(expr);
                if (found != null) {
                    break;
                }
            }
        } else if (rel instanceof Sort sort) {
            if (sort.fetch != null) {
                found = EnforcedConstraints.unusablePart(sort.fetch);
            }
            if (found == null && sort.offset != null) {
                found = EnforcedConstraints.unusablePart(sort.offset);
            }
        }
        if (found != null) {
            return found;
        }
        for (RelNode input : rel.getInputs()) {
            found = unusablePart(input);
            if (found != null) {
                return found;
            }
        }
        return null;
    }

    /**
     * The structural half of the expansion gate, shared by {@link #pushExpandedMember}
     * (which refuses to substitute such a plan) and {@code WrapperVerifier.verify}
     * (which must not persist an {@code EXPANDED} verdict the planner will never honor —
     * audit WRAPPER_VERIFY-9's structural half): only a chain of Project/Filter/Sort over the
     * single {@code src_} TableScan is rebuildable in the planner's own cluster. Returns the
     * offending node's simple name, or null when the shape is fine. One definition on purpose —
     * two copies would let the badge and the planner disagree again.
     */
    public static @Nullable String unrebuildablePart(RelNode rel) {
        if (rel instanceof org.apache.calcite.rel.core.TableScan) {
            return null;
        }
        if (rel.getInputs().size() != 1
                || !(rel instanceof Project
                        || rel instanceof Filter
                        || rel instanceof Sort)) {
            return rel.getClass().getSimpleName();
        }
        return unrebuildablePart(rel.getInput(0));
    }

    /** The wrapper's text with its placeholder bound to the dataset's {@code src_} relation. */
    private static String overSrcView(MappingCatalog.SourceView sv) {
        return sv.wrapperSql().replace(SNAPSHOT_PLACEHOLDER,
                Names.sqlIdentifier(ViewNames.srcView(sv.datasetId())));
    }

    /**
     * Whether the wrapper is one SELECT read straight off its snapshot: no sub-query in FROM, no
     * CTE, no set operation, no ORDER BY or LIMIT around it, and no column list on the
     * snapshot's alias. Text that does not parse answers false.
     *
     * <p>What {@code AranJoinRemoveRule} needs before it trusts {@link #probe}'s plan for a
     * column's identity. The plan is built over a relation whose column <em>order</em> is
     * invented ({@link SrcTable} sorts the names), so {@code FROM ${SNAPSHOT} AS t("b", "a")},
     * which renames by position, plans as an identity and runs as a swap. And DuckDB matches a
     * column name without regard to case, which {@link #passedThroughColumn} can check only
     * when there are two levels of names, the snapshot's and the output's.
     */
    static boolean selectsStraightFromSnapshot(MappingCatalog.SourceView sv) {
        try {
            if (!(CalciteProbe.parse(overSrcView(sv)) instanceof SqlSelect select)) {
                return false;
            }
            SqlNode from = select.getFrom();
            if (from instanceof SqlCall alias && alias.getKind() == SqlKind.AS) {
                if (alias.operandCount() != 2) {
                    return false;
                }
                from = alias.operand(0);
            }
            return from instanceof SqlIdentifier;
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * Whether a wrapper's plan ({@link #probe}) provably hands over every row of its snapshot,
     * once each: projections over the single {@code src_} scan and nothing else. A filter, a
     * limit, a DISTINCT or an aggregate drops or merges rows, so each answers false.
     *
     * <p>Stricter than {@link #unrebuildablePart}, which lets Filter and Sort through: that gate
     * asks whether the planner can carry the tree, this one whether a join against the wrapper's
     * output may be removed without changing which rows come back ({@code AranJoinRemoveRule}).
     */
    static boolean keepsEveryRow(RelNode wrapperPlan) {
        RelNode rel = wrapperPlan;
        while (rel instanceof Project project) {
            rel = project.getInput();
        }
        return rel instanceof TableScan;
    }

    /**
     * The {@code src_} column a wrapper's output column {@code outputColumn} is, value for value:
     * the one it reaches through the plan's projections with no expression on the way. Empty
     * when there is no such output column, when it is computed ({@code UPPER("id")}, a constant,
     * a CASE), or when the plan has anything but projections, filters and sorts over the one
     * scan — none of the three changes a value it lets through.
     *
     * <p>Empty, too, when either name has a twin that differs only in case. Calcite tells
     * {@code "ID"} from {@code "id"}; DuckDB does not, and binds the first: over
     * {@code SELECT "name" AS "ID", "id"} the view above reads {@code name} when it asks for
     * {@code "id"}. Only sound for a wrapper that {@link #selectsStraightFromSnapshot}.
     *
     * <p>{@code AranJoinRemoveRule} asks this of both key columns. A declared foreign key and a
     * profiled unique key are facts about the snapshot's columns; they say nothing about a
     * column the wrapper computed, or about another column published under the key's name.
     */
    static Optional<String> passedThroughColumn(RelNode wrapperPlan, String outputColumn) {
        List<String> outputs = wrapperPlan.getRowType().getFieldNames();
        int ordinal = namedOnce(outputs, outputColumn) ? outputs.indexOf(outputColumn) : -1;
        RelNode rel = wrapperPlan;
        while (ordinal >= 0 && !(rel instanceof TableScan)) {
            if (rel instanceof Project project) {
                ordinal = project.getProjects().get(ordinal) instanceof RexInputRef ref
                        ? ref.getIndex() : -1;
            } else if (!(rel instanceof Filter || rel instanceof Sort)) {
                return Optional.empty();
            }
            rel = rel.getInput(0);
        }
        if (ordinal < 0) {
            return Optional.empty();
        }
        List<String> columns = rel.getRowType().getFieldNames();
        String column = columns.get(ordinal);
        return namedOnce(columns, column) ? Optional.of(column) : Optional.empty();
    }

    private static boolean namedOnce(List<String> names, String name) {
        return names.stream().filter(name::equalsIgnoreCase).count() == 1;
    }

    // ── Plan-time expansion: a member planned through its own src_ relation ───

    /**
     * Pushes {@code source} as the wrapper's <em>own</em> plan over its raw
     * {@code src_<dataset>} relation, topped by the projection that renames its columns to the
     * class's global-property-IRI vector — or returns {@code false}, leaving the caller to scan
     * the opaque {@code u_} view exactly as it always has.
     *
     * <p><b>Why this is worth doing.</b> A {@code u_} scan is a black box: the wrapper's own
     * projection and any filter it applies are hidden inside a DuckDB view body, so the planner
     * cannot push a predicate through them, cannot see which raw column a global column really
     * is, and gets its statistics only at the granularity of the whole member. With the wrapper
     * in the tree the leaf is {@link SrcTable} — the raw snapshot relation, whose freyja profiles
     * are per raw column — and every rewrite in {@link AranRules} applies to the wrapper's
     * internals like any other subtree.
     *
     * <p><b>The projection reproduces {@code DuckDbExecutor.buildDdl}'s {@code u_} view body
     * exactly</b>, as RexNodes rather than text: a mapped column is referenced and, where the
     * class's widened type differs from the type the wrapper hands over, {@code TRY_CAST} to it
     * ({@link AranSqlOperators#TRY_CAST} — never a plain CAST: a dirty cell must degrade to NULL,
     * never fail a query that used to run); a global column this source does not supply becomes a
     * typed NULL literal, the same padding the view body writes. <em>Exactly</em> is meant
     * literally, and it is the constraint that decides what can be expanded at all — see
     * {@link #REPRODUCIBLE_CAST_TYPES}. The result's row type is {@link WrapperTable#rowType} by
     * construction, which is what keeps a mixed expanded/opaque class union-compatible.
     *
     * <p><b>Four things make it give up, and all four end the same way</b> — this member is
     * scanned as {@code u_} and the query plans exactly as before, because a member the planner
     * cannot see into is the state every member was in until this phase:
     * <ul>
     *   <li>The probe fails now even though the graph recorded {@code EXPANDED}. That verdict was
     *       stamped at compile time; a wrapper edited since, or a Calcite upgrade, can invalidate
     *       it, and only a plan-time probe notices.</li>
     *   <li>The probe's tree contains a node kind {@link #adopt} cannot rebuild
     *       ({@link #unrebuildablePart}).</li>
     *   <li>The wrapper does not output a column the mapping promises. The compile-time
     *       round-trip check cannot see this: the wrapper is internally consistent, it simply
     *       does not agree with {@code columnMap}.</li>
     *   <li>A column's projection would not be byte-identical to the one {@code buildDdl} writes
     *       ({@link #REPRODUCIBLE_CAST_TYPES}). Being <em>equivalent</em> is not enough: an
     *       expanded member and an opaque one meet in the same {@code UNION ALL}, and DuckDB
     *       resolves that union's column types from the SQL it is given.</li>
     *   <li>The class has an enforced denial constraint. This one is a correctness gate rather
     *       than a fidelity one — see below.</li>
     * </ul>
     *
     * <p><b>Why an enforced denial constraint refuses expansion outright.</b> A class's constraints
     * are enforced <em>inside each {@code u_} member's body</em>, not above the union
     * ({@code buildDdl} relies on selection distributing over union, σ(A ∪ B) = σ(A) ∪ σ(B), bag
     * semantics included). Replacing that scan with the wrapper's own plan over {@code src_}
     * removes the only place the filter exists, and nothing in the RelNode tree puts it back: the
     * quarantined rows simply reappear in the answer. That is a silently changed result, not a
     * degraded estimate, so it is refused rather than approximated. The check counts the
     * constraints <em>as written</em> ({@code enforcedCount}, from {@code OqlPlanner}'s
     * {@code enforcedByClass}), never the parsed ones, because a constraint the planner failed to
     * parse is still enforced in the view body.
     *
     * <p>The designed way to lift this is to push the class's parsed constraints as a
     * {@link org.apache.calcite.rel.logical.LogicalFilter} on top of the expanded member —
     * {@link EnforcedConstraints#parse} already produces exactly those {@code RexNode}s over
     * exactly this row type — <em>guarded by a parity check</em>: expansion may only proceed
     * when the number of parsed constraints equals the number of enforced ones for the class.
     * Without that guard the drop-on-failure contract that makes an unparseable constraint
     * harmless today would silently become a correctness hole, because here a missing predicate
     * is a missing filter rather than a missing estimate. That is a capability, and it is
     * deliberately not this task's.
     */
    static boolean pushExpandedMember(RelBuilder builder,
                                      MappingCatalog.SourceView source,
                                      MappingCatalog.IntegratedClass cls,
                                      int enforcedCount) {
        if (!source.isExpanded()) {
            return false;
        }
        String className = Names.localName(cls.iri());
        if (enforcedCount > 0) {
            return notExpanded(source, className, "the class enforces " + enforcedCount
                    + " denial constraint(s), which buildDdl applies inside the u_ view body and"
                    + " an expansion would read straight past");
        }
        try {
            RelNode probed = probe(source).orElse(null);
            if (probed == null) {
                return notExpanded(source, className, "could not be expanded at plan time");
            }
            String unrebuildable = unrebuildablePart(probed);
            if (unrebuildable != null) {
                return notExpanded(source, className, "it plans to a " + unrebuildable
                        + ", which the planner cannot rebuild in its own cluster");
            }

            RelNode wrapper = adopt(probed, builder.getCluster());
            List<String> wrapperColumns = wrapper.getRowType().getFieldNames();
            RelDataType memberRowType = WrapperTable.rowType(cls, builder.getTypeFactory());
            RexBuilder rex = builder.getRexBuilder();
            List<RexNode> projection = new ArrayList<>(memberRowType.getFieldCount());
            for (RelDataTypeField field : memberRowType.getFieldList()) {
                SqlTypeName target = field.getType().getSqlTypeName();
                String sourceProperty = source.columnMap().get(field.getName());

                if (target != SqlTypeName.VARCHAR && !REPRODUCIBLE_CAST_TYPES.contains(target)) {
                    return notExpanded(source, className, "the class types column '" + field.getName()
                            + "' as " + target + ", which this projection cannot reproduce");
                }
                if (sourceProperty == null) {
                    if (target == SqlTypeName.VARCHAR) {
                        return notExpanded(source, className, "it does not supply column '"
                                + field.getName() + "', whose type the class does not know");
                    }
                    projection.add(rex.makeNullLiteral(field.getType()));
                    continue;
                }
                int ordinal = wrapperOutputOrdinal(source, wrapperColumns, sourceProperty);
                if (ordinal < 0) {
                    return notExpanded(source, className, "it outputs no column '" + sourceProperty
                            + "', which its mapping promises — the wrapper text and the mapping"
                            + " disagree");
                }
                RexNode ref = rex.makeInputRef(wrapper, ordinal);
                boolean alreadyThatType = field.getType().equals(ref.getType());
                if (target == SqlTypeName.VARCHAR) {
                    // buildDdl writes a bare reference for a text column, so the expansion must too —
                    // which it can only do when the wrapper already hands the column over as exactly
                    // this type. Anything else would need a cast buildDdl does not write.
                    if (!alreadyThatType) {
                        return notExpanded(source, className, "column '" + field.getName()
                                + "' arrives as " + ref.getType().getSqlTypeName()
                                + " and the class does not know its type");
                    }
                    projection.add(ref);
                    continue;
                }
                if (alreadyThatType) {
                    return notExpanded(source, className, "the wrapper's own plan already carries"
                            + " column '" + field.getName() + "' as " + target + ", so the TRY_CAST"
                            + " buildDdl writes would be optimized away as redundant");
                }
                projection.add(rex.makeCall(field.getType(), AranSqlOperators.TRY_CAST, List.of(ref)));
            }
            builder.push(LogicalProject.create(
                    wrapper, List.of(), projection, memberRowType, Set.<CorrelationId>of()));
            return true;
        } catch (Exception e) {
            // Everything above touches Calcite internals this method does not control (adopt's
            // cross-cluster rebuild, RexBuilder, LogicalProject.create) on the strength of
            // invariants that hold for every fixture this suite knows about — but a "surprise at
            // plan time" is one of the named failure modes RoundTrip's class javadoc already
            // promises degrades to the opaque path rather than failing the query, and that
            // promise cannot depend on which cases were anticipated when this method was written.
            // An Error is deliberately not caught, matching WrapperExpansion.probe's own
            // discipline: it is not a statement about the wrapper.
            return notExpanded(source, className, "plan-time expansion failed: " + e);
        }
    }

    /**
     * The class column types whose cast this projection renders <em>byte-identically</em> to the
     * text {@code DuckDbExecutor.buildDdl} writes into the {@code u_} view body.
     *
     * <p>This list is measured, not assumed, and the two that are missing are why it has to exist
     * at all. {@code buildDdl} names its cast target with {@link XsdTypes#duckType}; the expansion
     * names it by unparsing the Calcite type, and for four of the six they agree exactly
     * ({@code BIGINT}, {@code DOUBLE}, {@code BOOLEAN}, {@code DATE}). The other two do not:
     * Calcite's default {@code DECIMAL} unparses as {@code DECIMAL(19, 0)} where {@code buildDdl}
     * writes {@code DECIMAL(38,9)} — nine digits of scale silently truncated — and its default
     * {@code TIMESTAMP} unparses as {@code TIMESTAMP(0)}, a precision {@code buildDdl} never asks
     * for and DuckDB need not even accept. A member with such a column stays opaque.
     *
     * <p>{@code VARCHAR} is deliberately absent and handled separately, because there
     * {@code buildDdl} emits no cast at all: a mapped column is a bare reference and an unmapped
     * one a bare {@code NULL}, both of which leave the physical DuckDB type untouched. The
     * expansion can reproduce the bare reference and cannot reproduce the bare {@code NULL} —
     * Calcite refuses a {@code NULL}-typed expression in a {@code VARCHAR} field, and the
     * {@code CAST(NULL AS VARCHAR)} it does allow changes what a {@code UNION ALL} with a numeric
     * sibling resolves to. Found by the executed differential
     * ({@code PlanShapeHarnessTest}): the same query returned {@code 1872} through the opaque
     * path and {@code "1872"} through the expanded one.
     *
     * <p>Since {@code XsdTypes.widenedType} folds an <em>absent</em> range toward VARCHAR exactly
     * as it folds an unknown one, a column no member supplies a mapping for also has no recorded
     * range, so in a real catalog "unmapped" and "VARCHAR" coincide: a member of a multi-source
     * class that does not supply every column of the class does not expand. The typed-NULL branch
     * above is reachable only from a hand-built catalog — the same standing that
     * {@code buildDdl}'s own {@code CAST(NULL AS …)} branch has, and it is kept for the same
     * reason: the two projections must stay recognisably one design.
     *
     * <p><b>A cast Calcite thinks is redundant is refused too</b>, which is the same rule read
     * from the other side. {@link SrcTable} gives a raw snapshot column the type the graph's
     * {@code rdfs:range} claims for it; where that claim happens to equal the class's own type —
     * an unaligned property, whose global and source-property IRIs are one string — the
     * {@code TRY_CAST} becomes a no-op in Calcite's model, {@code RexSimplify} drops it, the
     * projection reduces to the identity and the optimizer deletes the whole node. The plan then
     * reads the raw {@code src_} columns with no cast at all. That range is a claim about the
     * <em>graph</em>, never verified against the snapshot, so the cast is exactly what must not be
     * skipped: a file holding {@code "1937"} for a column the graph calls an integer came back as
     * {@code 1937} through the opaque path and {@code "1937"} through the expanded one until this
     * screen existed ({@code PlanShapeHarnessTest} pins it). Expansion is faithful precisely when
     * Calcite's type model and {@code buildDdl}'s text agree on whether a cast is needed.
     */
    static final Set<SqlTypeName> REPRODUCIBLE_CAST_TYPES = Set.of(
            SqlTypeName.BIGINT, SqlTypeName.DOUBLE, SqlTypeName.BOOLEAN, SqlTypeName.DATE);

    /**
     * (datasetId, reason) pairs already reported at WARN.
     *
     * <p><b>Static on purpose.</b> An {@link OqlPlanner} is built per query, so a per-instance set
     * would deduplicate nothing: the same permanently-broken wrapper would WARN on every query in
     * a hot path, which is the noise this exists to stop. The trade is that the state outlives any
     * one query — acceptable for a log-throttle, and the reason {@link #resetExpansionWarningDedup}
     * exists so tests do not depend on each other's order.
     *
     * <p><b>Bounded, and it fails towards noise.</b> Past {@link #REPORTED_FAILURES_CAP} distinct
     * pairs the set stops growing and every occurrence WARNs again. A repeated diagnostic is
     * cheap; a diagnostic silently suppressed by an unbounded cache that quietly stopped
     * admitting entries is not.
     */
    private static final java.util.Set<String> REPORTED_FAILURES = ConcurrentHashMap.newKeySet();

    private static final int REPORTED_FAILURES_CAP = 512;

    /**
     * WARNs why {@code source} stays opaque — once per (dataset, reason), DEBUG thereafter — and
     * returns {@code false}, which is the caller's signal to scan the {@code u_} view instead.
     */
    private static boolean notExpanded(MappingCatalog.SourceView source, String className,
                                       String reason) {
        String template = "Wrapper for dataset '{}' is recorded EXPANDED but {}, so class '{}'"
                + " scans it as an opaque view instead: {}";
        if (firstReportOf(source.datasetId(), reason)) {
            log.warn(template, source.datasetId(), reason, className, source.wrapperSql());
        } else {
            log.debug(template, source.datasetId(), reason, className, source.wrapperSql());
        }
        return false;
    }

    /** Whether this (dataset, reason) has not been WARNed yet — always true once at capacity. */
    private static boolean firstReportOf(String datasetId, String reason) {
        return REPORTED_FAILURES.size() >= REPORTED_FAILURES_CAP
                || REPORTED_FAILURES.add(datasetId + '\0' + reason);
    }

    /**
     * Forgets which expansion failures have been WARNed. Package-private, and only tests call it:
     * {@link #REPORTED_FAILURES} is static, so without this a test asserting a WARN would pass or
     * fail depending on whether another test had already triggered the same (dataset, reason).
     */
    static void resetExpansionWarningDedup() {
        REPORTED_FAILURES.clear();
    }

    /**
     * Where the wrapper's output carries {@code sourceProperty}, or {@code -1}.
     *
     * <p>Matched by <em>name</em> against the wrapper's own output aliases, because that is the
     * only thing the two ends share: {@code columnMap} names a source-property IRI, and a
     * generated wrapper aliases each raw column to exactly that IRI
     * ({@code WrapperSqlBuilder}), so the direct hit is the normal case. The
     * {@code sourceRefs} inverse is the fallback for a hand-edited wrapper that projects its raw
     * column names through unaliased — legal, and previously invisible because nothing but the
     * {@code w_} view ever read a wrapper's output names.
     */
    private static int wrapperOutputOrdinal(MappingCatalog.SourceView source,
                                            List<String> wrapperColumns, String sourceProperty) {
        int aliased = wrapperColumns.indexOf(sourceProperty);
        if (aliased >= 0) {
            return aliased;
        }
        for (Map.Entry<String, String> ref : source.sourceRefs().entrySet()) {
            if (ref.getValue().equals(sourceProperty)) {
                int raw = wrapperColumns.indexOf(ref.getKey());
                if (raw >= 0) {
                    return raw;
                }
            }
        }
        return -1;
    }

    /**
     * Rebuilds {@code rel} — a tree {@link #probe} planned in a throwaway cluster
     * of its own — node by node in {@code cluster}, this query's cluster.
     *
     * <p><b>Why a rebuild and not a splice.</b> Calcite interns {@code RelDataType} in a cache
     * shared by every type factory, which is what lets {@code EnforcedConstraints.probeConstraint}
     * carry a {@code RexNode} out of a probe and into the query's planner. A {@code RelNode} is
     * not the same: it holds its {@link org.apache.calcite.plan.RelOptCluster}, and the cluster holds the
     * {@code VolcanoPlanner} that {@link PlanExecutor#optimize} will register the tree into. A
     * foreign-cluster node in the plan would be registered into a planner that is not its own.
     * There is no Calcite API to re-home a tree, and none is needed: the parts that matter cross
     * cleanly on their own. The Rex expressions are cluster-free (the same fact
     * {@code probeConstraint} relies on, and {@link #probe} has already screened out
     * the three constructs that are not — sub-query, correlation variable, dynamic parameter),
     * the field names are strings, and the leaf's {@link org.apache.calcite.plan.RelOptTable} is a
     * catalog entry rather than a plan node, so it can be re-scanned in any cluster.
     *
     * <p>Structurally this is {@code PlanExecutor.toLogical}: the same node-by-node reconstruction
     * over the same closed operator set, with a different destination.
     */
    private static RelNode adopt(RelNode rel, RelOptCluster cluster) {
        if (rel instanceof TableScan scan) {
            return LogicalTableScan.create(
                    cluster, scan.getTable(), scan.getHints());
        }
        RelNode input = adopt(rel.getInput(0), cluster);
        if (rel instanceof Project project) {
            return LogicalProject.create(input, project.getHints(), project.getProjects(),
                    project.getRowType(), project.getVariablesSet());
        }
        if (rel instanceof Filter filter) {
            return LogicalFilter.create(input, filter.getCondition());
        }
        Sort sort = (Sort) rel;
        return LogicalSort.create(
                input, sort.getCollation(), sort.offset, sort.fetch);
    }
}
