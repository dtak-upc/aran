package edu.upc.dtak.aran.operators.queryengine.plan;

import edu.upc.dtak.aran.core.util.Names;
import edu.upc.dtak.aran.operators.queryengine.MappingCatalog;
import edu.upc.dtak.aran.operators.queryengine.oql.AliasedQuery;
import edu.upc.dtak.aran.operators.queryengine.oql.OqlLowerer;
import edu.upc.dtak.aran.operators.queryengine.oql.OqlQuery;
import org.apache.calcite.rel.RelNode;
import org.apache.calcite.rel.core.JoinRelType;
import org.apache.calcite.rex.RexNode;
import org.apache.calcite.schema.SchemaPlus;
import org.apache.calcite.sql.SqlOperator;
import org.apache.calcite.sql.fun.SqlStdOperatorTable;
import org.apache.calcite.tools.FrameworkConfig;
import org.apache.calcite.tools.Frameworks;
import org.apache.calcite.tools.RelBuilder;
import org.jspecify.annotations.Nullable;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/**
 * Lowers an {@link OqlQuery} to a Calcite {@link RelNode} logical plan.
 *
 * <p>Non-aggregate queries produce: Scan → [Join] → [Filter] → Project → [Limit]
 * <p>Aggregate queries produce:     Scan → [Join] → [Filter] → Aggregate → [HavingFilter] → [Limit]
 *
 * <p>Optimization and SQL emission happen in {@link PlanExecutor}.
 */
public final class OqlPlanner {

    /**
     * A query that parsed but does not resolve against the model.
     *
     * <p>W-B2: beside the message — which the docs' error table and the e2e suite quote, and which
     * therefore never changes to carry any of this — a refusal names the {@link #token()} it is
     * about (the unknown class, the missing property, the literal that does not convert) and, where
     * the model has an answer, the {@link #alternatives()} that would have resolved: the names a
     * client offers as "did you mean". The token is the parser's text for the name, so a quoted
     * identifier carries no quotes and a string literal keeps its single ones. The planner works on the AST,
     * which carries no character positions, so a client locates the token in its own text.
     * {@link #stage()} says which half refused: {@code lower} when the lowering rejected the
     * query's shape (a class outside FROM, a path step with the same class at both ends, a cycle),
     * {@code plan} otherwise — including a join property that joins a class to itself, which only
     * the planner sees.
     */
    public static final class OqlPlanException extends RuntimeException {
        private static final long serialVersionUID = 1L;
        private final @Nullable String token;
        /** An array, not a {@code List}: an exception is {@code Serializable}, and {@code List} is not. */
        private final String[] alternatives;

        public OqlPlanException(String message) {
            this(message, null, List.of());
        }

        public OqlPlanException(String message, @Nullable String token, List<String> alternatives) {
            super(message);
            this.token = token;
            this.alternatives = alternatives.toArray(String[]::new);
        }

        /** The lowering's refusal, carried with its own token and alternatives. */
        OqlPlanException(OqlLowerer.OqlLowerException cause) {
            super(cause.getMessage(), cause);
            this.token = cause.token();
            this.alternatives = cause.alternatives().toArray(String[]::new);
        }

        public @Nullable String token() { return token; }

        public List<String> alternatives() { return List.of(alternatives); }

        public String stage() {
            return getCause() instanceof OqlLowerer.OqlLowerException ? "lower" : "plan";
        }
    }

    /**
     * What an output column <em>is</em>, as the query itself declares it.
     *
     * <p>Not a guess from the values. A chart that infers "this column is a category" by looking
     * at types cannot tell {@code SELECT Paper.title, Paper.year} (a list of papers) from
     * {@code SELECT Paper.venue, COUNT(*) … GROUP BY} (a comparison across venues) — both are
     * text-then-number — and drawing the first as a bar chart asserts a comparison that does not
     * exist. The query knows the difference; this carries it downstream.
     */
    public enum ColumnRole {
        /** A GROUP BY key: the thing being compared across. */
        KEY,
        /** An aggregate: the magnitude being compared. */
        MEASURE,
        /** A plain projected column — one row per source row, no grouping. */
        VALUE
    }

    private List<ColumnRole> columnRoles = List.of();

    /**
     * The role of each output column of the last {@link #lower} call, in output order.
     *
     * <p>Populated during lowering rather than re-derived from the AST afterwards, so it cannot
     * drift from the projection the planner actually built (a star expands to several columns).
     */
    public List<ColumnRole> columnRoles() {
        return columnRoles;
    }

    /**
     * One column of the result, as the planner built it: the name it asked for, and which
     * column of which class it is ({@code alias} and {@code iri} are null for an aggregate).
     *
     * <p>ORDER BY resolves a key against this list to a field <em>ordinal</em>. It used to resolve
     * to a <em>name</em> and ask the builder for the field so named, and a name is not an
     * identity: {@code SELECT A.name, B.name … ORDER BY B.name} asked for {@code name}, got the
     * first column, and sorted by {@code A.name} — the wrong rows under a LIMIT. A key on a
     * column the query does not project fell back to its bare name and bound to any output
     * carrying it.
     */
    private record Output(String name, @Nullable String alias, @Nullable String iri) {
        boolean isColumn(String alias, String property) {
            return alias.equals(this.alias) && iri != null && Names.localName(iri).equals(property);
        }
    }

    /** The result's columns in output order, written by the projection that ends the plan. */
    private final List<Output> outputs = new ArrayList<>();

    private List<MappingCatalog.IntegratedClass> classesInScope = List.of();

    /**
     * The classes the last {@link #lower} call read, in FROM-path order — the lowering's own scope,
     * so it names exactly what the plan scans ({@code check-oql} reports it, W-B1).
     */
    public List<MappingCatalog.IntegratedClass> classesInScope() {
        return classesInScope;
    }

    private final MappingCatalog catalog;
    private final SchemaPlus schema;
    /**
     * Every catalog entry under its local name — a list, because two may share one. A shared
     * name is refused when a query <em>names</em> it ({@link #requireClass},
     * {@link #requireJoin}), never at construction: refusing there made one ambiguous name
     * anywhere in the tenant fail every query, including those that never mention it (S6-16).
     * Same rule {@link #requireProperty} already applies to properties (F12).
     */
    private final Map<String, List<MappingCatalog.IntegratedClass>> classesByLocal = new LinkedHashMap<>();
    private final Map<String, List<MappingCatalog.JoinProperty>>   joinsByLocal   = new LinkedHashMap<>();

    /**
     * The enforced denial constraints <em>as written</em>, kept rather than only parsed.
     *
     * <p>{@link EnforcedConstraints#parse} drops any constraint it cannot lower, by design — a
     * dropped constraint costs estimate quality and nothing else, because enforcement lives in the
     * view bodies. {@link WrapperExpansion#pushExpandedMember} needs the opposite question
     * answered: <em>does this class have any enforced constraint at all</em>, parseable or not.
     * Asking the parsed map would answer "no" for a class whose only constraint failed to parse,
     * and expansion would then quietly read past a filter that is genuinely being enforced.
     */
    private final Map<String, List<String>> enforcedByClass;

    /** No enforced constraints reach the planner — estimates and rewrites as before. */
    public OqlPlanner(MappingCatalog catalog) {
        this(catalog, Map.of());
    }

    /**
     * @param enforcedByClass integrated-class IRI → that class's enforced denial-constraint
     *        expressions, authored against global-property <em>local</em> names. Exactly the map
     *        {@code QueryEngineOperator} already computes for
     *        {@code DuckDbExecutor.buildDdl} — one computation, two consumers, so the planner
     *        cannot come to believe a predicate the view bodies do not enforce.
     */
    public OqlPlanner(MappingCatalog catalog, Map<String, List<String>> enforcedByClass) {
        this.catalog = catalog;
        this.enforcedByClass = Map.copyOf(enforcedByClass);
        this.schema  = AranSchema.create(catalog,
                EnforcedConstraints.parse(catalog, enforcedByClass),
                enforcedByClass.entrySet().stream().filter(e -> !e.getValue().isEmpty())
                        .map(Map.Entry::getKey).collect(java.util.stream.Collectors.toSet()));
        for (MappingCatalog.IntegratedClass c : catalog.classes().values()) {
            classesByLocal.computeIfAbsent(Names.localName(c.iri()), k -> new ArrayList<>()).add(c);
        }
        for (MappingCatalog.JoinProperty j : catalog.joinProperties()) {
            joinsByLocal.computeIfAbsent(Names.localName(j.iri()), k -> new ArrayList<>()).add(j);
        }
    }

    public RelNode lower(OqlQuery q) {
        try {
            return lowerAliased(OqlLowerer.lower(q));
        } catch (OqlLowerer.OqlLowerException e) {
            throw new OqlPlanException(e);
        }
    }

    // ── Core lowering ─────────────────────────────────────────────────────────

    private RelNode lowerAliased(AliasedQuery q) {
        // AranCost: three components carried (its javadoc says why comparison stays rows-only —
        // the placement design's deliberate A1 shape). Replaces an anonymous factory that
        // delegated to RelOptCostImpl, which DISCARDS cpu/io at construction.
        // The CancelFlag is how PlanExecutor's production budget stops Volcano (D3). It has to
        // be HERE, in the config's Context: AbstractRelOptPlanner reads its flag from the Context
        // at construction and its setCancelFlag(...) is documented as ignored, so a flag handed
        // to the planner later is never consulted.
        RelBuilder builder = RelBuilder.create(
                Frameworks.newConfigBuilder()
                        .defaultSchema(schema)
                        .typeSystem(new AranTypeSystem())
                        .costFactory(AranCost.FACTORY)
                        .traitDefs(java.util.Collections.emptyList())
                        .context(org.apache.calcite.plan.Contexts.of(
                                new org.apache.calcite.util.CancelFlag(
                                        new java.util.concurrent.atomic.AtomicBoolean())))
                        .build());

        installKeyAwareMetadata(builder.getCluster());

        Map<String, MappingCatalog.IntegratedClass> scope = buildScope(builder, q);
        classesInScope = List.copyOf(scope.values());
        outputs.clear();

        if (!q.where().isEmpty()) {
            builder.filter(buildWhereNode(builder, scope, q.where()));
        }

        // An aggregate without GROUP BY is a grand total, not a projection: routing on GROUP BY
        // alone lowered `SELECT AVG(C.p) FROM C` to every row's raw p, named as the average.
        if (q.groupBy().isEmpty()
                && q.select().stream().noneMatch(AliasedQuery.Projection::isAggregate)) {
            // W-B5 / J5-F2: this path never reads HAVING, so it used to be dropped silently and
            // every row came back under a query that asked for a filter. There are no groups to
            // filter without an aggregate or a GROUP BY; say so instead.
            if (!q.having().isEmpty()) {
                throw new OqlPlanException("HAVING needs an aggregate or GROUP BY — without one"
                        + " there are no groups to filter. Use WHERE to filter rows.");
            }
            buildProject(builder, scope, q.select());
            if (q.distinct()) builder.distinct();
        } else {
            buildAggregate(builder, scope, q);
        }

        if (!q.orderBy().isEmpty()) {
            List<org.apache.calcite.rex.RexNode> sortKeys = new ArrayList<>();
            for (AliasedQuery.OrderKey ok : q.orderBy()) {
                org.apache.calcite.rex.RexNode field = builder.field(orderKeyOrdinal(ok));
                sortKeys.add(ok.desc() ? builder.desc(field) : field);
            }
            if (q.limit() != null) builder.sortLimit(0, q.limit(), sortKeys);
            else                   builder.sort(sortKeys);
        } else if (q.limit() != null) {
            builder.limit(0, q.limit());
        }
        return builder.build();
    }

    // ── Key-aware join-cardinality metadata ─────────────────────────────────────

    /**
     * Chains {@link AranRelMdRowCount}, {@link AranRelMdDistinctRowCount},
     * {@link AranRelMdSelectivity} and {@link AranRelMdPredicates} ahead of Calcite's default
     * provider, in that order. Stateless and stable (a {@code private static final} singleton),
     * so every {@link org.apache.calcite.rel.metadata.JaninoRelMetadataProvider#of} call below
     * wraps the same underlying provider instance and hits Janino's handler cache instead of
     * re-generating it per query.
     */
    private static final org.apache.calcite.rel.metadata.RelMetadataProvider ARAN_METADATA_PROVIDER =
            org.apache.calcite.rel.metadata.ChainedRelMetadataProvider.of(
                    com.google.common.collect.ImmutableList.of(
                            AranRelMdRowCount.SOURCE,
                            AranRelMdDistinctRowCount.SOURCE,
                            AranRelMdSelectivity.SOURCE,
                            AranRelMdPredicates.SOURCE,
                            org.apache.calcite.rel.metadata.DefaultRelMetadataProvider.INSTANCE));

    /**
     * Installs {@link AranRelMdRowCount}, {@link AranRelMdDistinctRowCount},
     * {@link AranRelMdSelectivity} and {@link AranRelMdPredicates} ahead of Calcite's default
     * provider on {@code cluster}, so a declared unique key on a join column lowers the
     * join-cardinality estimate, a profiled column's exact NDV / null fraction sharpens
     * distinct-row-count and filter selectivity, and an enforced denial constraint becomes a
     * predicate the rewrites can use. This is the same cluster {@link PlanExecutor#optimize}
     * plans on, so the provider governs both the VolcanoPlanner's cost computation and the
     * post-optimize {@code mq.getRowCount(...)} used to render the plan string.
     *
     * <p>Wiring is cluster-scoped only: {@code RelMetadataQuery}'s public
     * {@code RelMetadataQuery(MetadataHandlerProvider)} constructor binds a fresh query instance
     * directly to {@link org.apache.calcite.rel.metadata.JaninoRelMetadataProvider#of
     * ARAN_METADATA_PROVIDER} without touching {@link org.apache.calcite.rel.metadata
     * .RelMetadataQueryBase#THREAD_PROVIDERS}. That static, JVM-thread-global {@code ThreadLocal}
     * is only populated by {@code RelOptCluster#setMetadataProvider}, which this method
     * deliberately does not call — so no cluster built on this thread leaks our provider into
     * unrelated planning.
     */
    // Package-private so AranRelMdRowCountTest and AranRelMdSelectivityTest can install the same
    // provider chain the planner uses, rather than reconstructing it and testing a different wiring.
    static void installKeyAwareMetadata(org.apache.calcite.plan.RelOptCluster cluster) {
        cluster.setMetadataQuerySupplier(() ->
                new org.apache.calcite.rel.metadata.RelMetadataQuery(
                        org.apache.calcite.rel.metadata.JaninoRelMetadataProvider.of(ARAN_METADATA_PROVIDER)));
        cluster.invalidateMetadataQuery();
    }

    // ── Scan + Join ───────────────────────────────────────────────────────────

    /**
     * Pushes one integrated class onto the builder stack as an explicit UNION ALL over its
     * per-source members ({@code u_<dataset>_<class>}), rather than as a single opaque scan
     * of {@code int_}.
     *
     * <p>This is what lets the cost model see the GAV unfolding. A single {@code int_} scan
     * hides the union inside a DuckDB view definition, so no per-source row count or key
     * could reach the cost model. With the members in the plan, each branch carries its own
     * freyja-derived row count and keys via {@link WrapperStatistic}, and a join can be pushed
     * below the union onto single-source branches where those keys are valid.
     *
     * <p>Every member exposes the class's full global-column vector (NULL-padded in the view
     * body for properties it does not supply), so the branches are union-compatible and the
     * resulting row type is identical to {@link IntegratedClassTable}'s. Everything
     * downstream — field resolution, joins, projection — is unaffected.
     *
     * <p>A single-source class produces a bare scan with no Union node, which keeps the
     * common case's plan shape and emitted SQL unchanged.
     *
     * <p>A member whose wrapper the catalog records as {@code EXPANDED} is not scanned at all —
     * see {@link WrapperExpansion#pushExpandedMember}. Every other member takes the {@code u_}
     * scan above, unchanged.
     */
    private void scanIntegratedClass(RelBuilder builder, MappingCatalog.IntegratedClass cls) {
        List<MappingCatalog.SourceView> sources = cls.sources();
        if (sources.isEmpty()) {
            throw new OqlPlanException("Integrated class '" + Names.localName(cls.iri())
                    + "' has no sources to scan.", Names.localName(cls.iri()), List.of());
        }
        int enforcedCount = enforcedByClass.getOrDefault(cls.iri(), List.of()).size();
        for (MappingCatalog.SourceView source : sources) {
            if (!WrapperExpansion.pushExpandedMember(builder, source, cls, enforcedCount)) {
                builder.scan(WrapperTable.viewName(source, cls));
            }
        }
        if (sources.size() > 1) {
            // UNION ALL, never UNION: set semantics would silently drop genuinely duplicate
            // tuples arriving from overlapping sources, which is the same reason
            // DuckDbExecutor builds int_ with UNION ALL.
            builder.union(true, sources.size());
        }
    }

    /**
     * Scans the FROM path and joins each hop in, returning alias → class in path order.
     *
     * <p><b>W-B8: a hop's key binds against the alias of the class on the join property's other
     * side.</b> A step {@code X -[p]-> N} brings in {@code N}; {@code p} names the class on its
     * other side, and that class must already be in the path — the previous step's class for a
     * linear chain, an earlier one for a star ({@code A -[p]-> B -[q]-> C} where {@code q} joins
     * {@code A} and {@code C}). The key column is then addressed by its position inside that
     * alias's own columns. It used to be looked up <em>by name</em> over the whole accumulated
     * row, which picked the first column carrying the key's IRI: the wrong class whenever an
     * earlier class shared the property, a silently wrong join whenever the other side was not in
     * the path at all but something else carried a column of that name, and Calcite's bare "field
     * not found" when nothing did. Both refusals below name the join properties that would reach
     * {@code N} from the path, for a client's did-you-mean.
     */
    private Map<String, MappingCatalog.IntegratedClass> buildScope(RelBuilder builder, AliasedQuery q) {
        Map<String, MappingCatalog.IntegratedClass> scope = new LinkedHashMap<>();

        MappingCatalog.IntegratedClass fromClass = requireClass(q.from().className());
        scanIntegratedClass(builder, fromClass);
        scope.put(q.from().alias(), fromClass);

        for (AliasedQuery.Join j : q.joins()) {
            MappingCatalog.IntegratedClass newClass = requireClass(j.className());
            scanIntegratedClass(builder, newClass);

            MappingCatalog.JoinProperty jp = requireJoin(j.joinProperty());

            boolean newIsRight = newClass.iri().equals(jp.rightClass());
            boolean newIsLeft  = newClass.iri().equals(jp.leftClass());
            if (!newIsRight && !newIsLeft)
                throw new OqlPlanException("Join property '" + j.joinProperty()
                        + "' connects " + Names.localName(jp.leftClass()) + " → " + Names.localName(jp.rightClass())
                        + " but '" + j.className() + "' is on neither side.",
                        j.joinProperty(), hopsInto(newClass, scope));
            if (newIsRight && newIsLeft)
                throw new OqlPlanException("Join property '" + j.joinProperty() + "' joins '"
                        + j.className() + "' to itself; OQL does not support self-joins.",
                        j.joinProperty(), hopsInto(newClass, scope));

            String otherClass = newIsRight ? jp.leftClass() : jp.rightClass();
            String otherCol   = newIsRight ? jp.leftCol()   : jp.rightCol();   // in accumulated left
            String newCol     = newIsRight ? jp.rightCol()  : jp.leftCol();    // in new right
            String otherAlias = aliasOf(scope, otherClass);
            if (otherAlias == null)
                throw new OqlPlanException("Join property '" + j.joinProperty()
                        + "' connects " + Names.localName(jp.leftClass()) + " → " + Names.localName(jp.rightClass())
                        + ", but '" + Names.localName(otherClass) + "' is not in the FROM path before '"
                        + j.className() + "'.",
                        j.joinProperty(), hopsInto(newClass, scope));

            // left input (0) = accumulated scan so far; right input (1) = newly scanned table
            RexNode cond = builder.call(SqlStdOperatorTable.EQUALS,
                    builder.field(2, 0, ordinalInScope(scope, otherAlias, otherCol, j.joinProperty())),
                    builder.field(2, 1, ordinalInClass(newClass, newCol, j.joinProperty())));
            builder.join(JoinRelType.INNER, cond);

            scope.put(j.alias(), newClass);
        }
        return scope;
    }

    /** The alias {@code classIri} is bound to in {@code scope}, or null — a class appears at most once in a path. */
    private static @Nullable String aliasOf(Map<String, MappingCatalog.IntegratedClass> scope, String classIri) {
        for (Map.Entry<String, MappingCatalog.IntegratedClass> e : scope.entrySet()) {
            if (e.getValue().iri().equals(classIri)) {
                return e.getKey();
            }
        }
        return null;
    }

    /**
     * {@code column}'s ordinal in the accumulated row: {@code alias}'s offset plus the column's
     * position among that class's own columns — the layout {@link #fieldInScope} reads, since the
     * join inputs concatenate each class's sorted global-column vector in path order.
     */
    private static int ordinalInScope(Map<String, MappingCatalog.IntegratedClass> scope, String alias,
                                      String column, String joinProperty) {
        return offsetOf(scope, alias) + ordinalInClass(scope.get(alias), column, joinProperty);
    }

    /** {@code alias}'s first column in the accumulated row; {@link #ordinalInScope} says why. */
    private static int offsetOf(Map<String, MappingCatalog.IntegratedClass> scope, String alias) {
        int offset = 0;
        for (Map.Entry<String, MappingCatalog.IntegratedClass> e : scope.entrySet()) {
            if (e.getKey().equals(alias)) {
                return offset;
            }
            offset += e.getValue().globalColumns().size();
        }
        throw new OqlPlanException("Internal: alias '" + alias + "' not in scope");
    }

    private static int ordinalInClass(MappingCatalog.IntegratedClass cls, String column, String joinProperty) {
        int i = cls.globalColumns().indexOf(column);
        if (i < 0)
            throw new OqlPlanException("Internal: join property '" + joinProperty + "' keys on '"
                    + Names.localName(column) + "', which class '" + Names.localName(cls.iri())
                    + "' does not expose.");
        return i;
    }

    /**
     * The join properties that could bring {@code target} into a path holding {@code scope}: one
     * side is {@code target}, the other a different class already in the path. What a refused hop
     * offers instead, in catalog order.
     */
    private List<String> hopsInto(MappingCatalog.IntegratedClass target,
                                  Map<String, MappingCatalog.IntegratedClass> scope) {
        List<String> hops = new ArrayList<>();
        for (MappingCatalog.JoinProperty jp : catalog.joinProperties()) {
            String other = target.iri().equals(jp.rightClass()) ? jp.leftClass()
                    : target.iri().equals(jp.leftClass()) ? jp.rightClass() : null;
            if (other == null || other.equals(target.iri()) || aliasOf(scope, other) == null) {
                continue;
            }
            String name = Names.localName(jp.iri());
            if (!hops.contains(name)) {
                hops.add(name);
            }
        }
        return hops;
    }

    // ── Plain projection ──────────────────────────────────────────────────────

    private void buildProject(RelBuilder builder,
                              Map<String, MappingCatalog.IntegratedClass> scope,
                              List<AliasedQuery.Projection> select) {
        List<RexNode> exprs = new ArrayList<>();
        List<String>  names = new ArrayList<>();
        boolean multiAlias  = scope.size() > 1;
        // A name the query wrote (a projected property or its AS alias) is the user's: a star
        // column that would spell it yields, wherever the star sits. Without this an explicit
        // column after a star was renamed title0 by the builder while ORDER BY title still sorted
        // by it, so the header called title held a different column from the one sorted on.
        Set<String> written = new HashSet<>();
        for (AliasedQuery.Projection p : select) {
            if (!p.star()) written.add(p.outputName());
        }

        for (AliasedQuery.Projection p : select) {
            if (p.star()) {
                if (p.alias() == null) {
                    scope.forEach((al, cls) ->
                            expandStar(builder, exprs, names, written, al, cls, scope, multiAlias));
                } else {
                    expandStar(builder, exprs, names, written, p.alias(),
                            requireAlias(scope, p.alias()), scope, multiAlias);
                }
            } else {
                MappingCatalog.IntegratedClass cls = requireAlias(scope, p.alias());
                String iri = requireProperty(cls, p.property());
                exprs.add(fieldInScope(builder, scope, p.alias(), iri));
                names.add(p.outputName());
                outputs.add(new Output(p.outputName(), p.alias(), iri));
            }
        }
        if (exprs.isEmpty()) throw new OqlPlanException("SELECT projected no columns.");
        // Forced: RelBuilder turns an identity projection into a rename that lives only in the
        // builder's frame, so build() handed back the input under ITS names — raw src_ columns
        // over an EXPANDED class, full property IRIs over an OPAQUE one (V70).
        builder.project(exprs, names, true);
        // No GROUP BY: every column is one row's own value, so the result is a list rather than
        // a comparison. Star expansion means the column count is names.size(), not select.size().
        columnRoles = java.util.Collections.nCopies(names.size(), ColumnRole.VALUE);
    }

    // ── Aggregate ─────────────────────────────────────────────────────────────

    private void buildAggregate(RelBuilder builder,
                                Map<String, MappingCatalog.IntegratedClass> scope,
                                AliasedQuery q) {
        List<RexNode> groupKeyExprs = new ArrayList<>();
        for (AliasedQuery.GroupKey gk : q.groupBy()) {
            MappingCatalog.IntegratedClass cls = requireAlias(scope, gk.alias());
            String iri = requireProperty(cls, gk.property());
            groupKeyExprs.add(fieldInScope(builder, scope, gk.alias(), iri));
        }
        RelBuilder.GroupKey groupKey = builder.groupKey(groupKeyExprs);
        int[] keyOrdinals = groupKeyOutputOrdinals(groupKeyExprs);
        int keyColumns = (int) java.util.Arrays.stream(keyOrdinals).distinct().count();

        List<RelBuilder.AggCall> aggCalls = new ArrayList<>();
        for (AliasedQuery.Projection p : q.select()) {
            if (!p.isAggregate()) {
                // Group-key refs are emitted by groupKey above. Anything else has no single
                // value per group, and skipping it silently returned fewer columns than asked.
                if (p.star() || groupKeyPosition(q.groupBy(), p.alias(), p.property()) < 0) {
                    String column = p.alias() == null ? "*"
                            : Names.localName(requireAlias(scope, p.alias()).iri()) + "."
                                    + (p.star() ? "*" : p.property());
                    throw new OqlPlanException("SELECT " + column
                            + " is neither aggregated nor in the GROUP BY list.",
                            p.star() ? null : p.property(), List.of());
                }
                continue;
            }
            String outAlias = p.outputName();
            RelBuilder.AggCall call;
            if (p.aggFn() == OqlQuery.AggFn.COUNT_STAR) {
                call = builder.count(false, outAlias);
            } else {
                MappingCatalog.IntegratedClass cls = requireAlias(scope, p.alias());
                String iri = requireProperty(cls, p.property());
                RexNode arg = fieldInScope(builder, scope, p.alias(), iri);
                call = switch (p.aggFn()) {
                    case COUNT -> builder.count(false, outAlias, arg);
                    case SUM   -> builder.sum(false, outAlias, arg);
                    case AVG   -> builder.avg(false, outAlias, arg);
                    case MIN   -> builder.min(outAlias, arg);
                    case MAX   -> builder.max(outAlias, arg);
                    default    -> throw new OqlPlanException("Unexpected aggregate: " + p.aggFn());
                };
            }
            aggCalls.add(call);
        }

        builder.aggregate(groupKey, aggCalls);
        if (builder.peek().getRowType().getFieldCount() != keyColumns + aggCalls.size()) {
            // Every ordinal below is computed, not looked up; a row of another width means the
            // builder did something this method does not know about, and binding by position
            // into it would answer the wrong columns without an error.
            throw new IllegalStateException("Aggregate row has "
                    + builder.peek().getRowType().getFieldCount() + " fields, expected "
                    + keyColumns + " keys + " + aggCalls.size() + " aggregates");
        }

        // HAVING filter (applied to aggregate output)
        if (!q.having().isEmpty()) {
            // After aggregate(), output fields are: [groupKeys..., aggOutputs...], the aggregates
            // in SELECT order — so an aggregate's ordinal is its position in this list, after
            // the key columns (which a repeated GROUP BY key does not add to).
            //
            // S6-3: this used to be a Map keyed by the aggregate's OUTPUT NAME, which is the
            // function's display name whenever the projection has no AS. Two un-aliased SUM(...)
            // projections therefore shared the key "SUM" and the second overwrote the first, so
            // `HAVING SUM(A.x) > n` filtered on SUM(A.y); and an unmatched predicate fell back to
            // that same display name, found an entry, and bound to an aggregate nobody asked for
            // instead of reaching the guard below. A name is not an identity here — (function,
            // alias, property) is.
            List<AliasedQuery.Projection> aggProjections = new ArrayList<>();
            for (AliasedQuery.Projection p : q.select()) {
                if (p.isAggregate()) aggProjections.add(p);
            }
            int base = keyColumns;

            List<RexNode> havingPreds = new ArrayList<>();
            for (AliasedQuery.HavingPredicate hp : q.having()) {
                RexNode field;
                String columnLabel;
                if (hp.aggFn() != null) {
                    int position = indexOfAggregate(aggProjections, hp);
                    if (position < 0)
                        throw new OqlPlanException("HAVING references aggregate '"
                                + describeAggregate(hp, scope) + "' that is not in the SELECT list.");
                    AliasedQuery.Projection matched = aggProjections.get(position);
                    field = builder.field(base + position);
                    columnLabel = matched.as() != null ? matched.as() : describeAggregate(hp, scope);
                } else {
                    // Filter on a group-by key: find its ordinal in the aggregate output
                    MappingCatalog.IntegratedClass cls = requireAlias(scope, hp.alias());
                    String iri = requireProperty(cls, hp.property());
                    int keyPosition = groupKeyPosition(q.groupBy(), hp.alias(), hp.property());
                    if (keyPosition < 0)
                        throw new OqlPlanException("HAVING property '"
                                + hp.property() + "' is not in the GROUP BY list.",
                                hp.property(), List.of());
                    field = builder.field(keyOrdinals[keyPosition]);
                    columnLabel = Names.localName(cls.iri()) + "." + hp.property();
                }
                havingPreds.add(builder.call(toOp(hp.op()), field,
                        OqlLiterals.literal(builder, field.getType(), columnLabel, hp.literal())));
            }
            builder.filter(havingPreds);
        }

        projectSelectList(builder, scope, q, keyOrdinals, keyColumns);
    }

    /**
     * For each GROUP BY key, in the order written, its ordinal in the aggregate's output.
     *
     * <p>Not its position in the GROUP BY list. {@code RelBuilder} turns the keys into a bit set
     * over the input's fields, so the aggregate emits them in <em>input-field</em> order and
     * each once: {@code GROUP BY Paper.venue, Paper.name} over a class whose columns run
     * {@code name, venue} answers {@code [name, venue]}, and a key written twice is one column.
     * Reading a key at its GROUP BY position returned one key's values under another's name, and
     * {@code HAVING} on a key filtered a different one.
     */
    private static int[] groupKeyOutputOrdinals(List<RexNode> groupKeyExprs) {
        int[] inputFields = new int[groupKeyExprs.size()];
        for (int i = 0; i < inputFields.length; i++) {
            if (!(groupKeyExprs.get(i) instanceof org.apache.calcite.rex.RexInputRef ref)) {
                throw new IllegalStateException("A GROUP BY key must be a column reference, got "
                        + groupKeyExprs.get(i));
            }
            inputFields[i] = ref.getIndex();
        }
        int[] ordinals = new int[inputFields.length];
        for (int i = 0; i < inputFields.length; i++) {
            int field = inputFields[i];
            ordinals[i] = (int) java.util.Arrays.stream(inputFields)
                    .distinct().filter(other -> other < field).count();
        }
        return ordinals;
    }

    /**
     * Ends a grouped plan with the SELECT list: its columns, in its order, under its names.
     *
     * <p>{@code RelBuilder.aggregate} emits {@code [group keys…, aggregates…]}, the keys in
     * input-field order ({@link #groupKeyOutputOrdinals}) and each under the input field's name
     * — the full global property IRI. Without this projection that was the
     * result: {@code SELECT Paper.venue AS v, COUNT(*) AS n … GROUP BY Paper.venue} answered a
     * column named by an IRI, a measure-first SELECT came back key-first, and a key the query
     * grouped by but did not select was returned anyway. A product saved from such a query
     * recorded those names, so a JDBC or CSV reader had to quote an IRI.
     */
    private void projectSelectList(RelBuilder builder,
                                   Map<String, MappingCatalog.IntegratedClass> scope,
                                   AliasedQuery q, int[] keyOrdinals, int keyColumns) {
        List<String> aggregated = builder.peek().getRowType().getFieldNames();
        int firstAggregate = keyColumns;
        List<RexNode> exprs = new ArrayList<>();
        List<String> names = new ArrayList<>();
        List<ColumnRole> roles = new ArrayList<>();
        int aggregate = 0;
        for (AliasedQuery.Projection p : q.select()) {
            if (p.isAggregate()) {
                // The name the aggregate call was given, de-duplicated by the builder when two
                // un-aliased calls share a display name (SUM, SUM0).
                int ordinal = firstAggregate + aggregate++;
                exprs.add(builder.field(ordinal));
                names.add(aggregated.get(ordinal));
                outputs.add(new Output(p.outputName(), null, null));
                roles.add(ColumnRole.MEASURE);
            } else {
                // buildAggregate has already refused a SELECT item that is not a group key.
                MappingCatalog.IntegratedClass cls = requireAlias(scope, p.alias());
                String iri = requireProperty(cls, p.property());
                exprs.add(builder.field(
                        keyOrdinals[groupKeyPosition(q.groupBy(), p.alias(), p.property())]));
                names.add(p.outputName());
                outputs.add(new Output(p.outputName(), p.alias(), iri));
                roles.add(ColumnRole.KEY);
            }
        }
        builder.project(exprs, names, true);
        columnRoles = List.copyOf(roles);
    }

    /**
     * Position, among the SELECT list's aggregates, of the one a HAVING predicate names — or
     * {@code -1} when the SELECT list does not compute it.
     *
     * <p>There is deliberately no fallback: an aggregate the query never projects cannot be
     * filtered on, and answering with a near-miss is how S6-3 returned wrong rows. The grammar
     * gives a HAVING aggregate no way to name a projection's {@code AS} alias, so the identity
     * matched here is the argument itself — {@code COUNT(*)} having no argument to match on.
     */
    private static int indexOfAggregate(List<AliasedQuery.Projection> aggregates,
                                        AliasedQuery.HavingPredicate hp) {
        for (int i = 0; i < aggregates.size(); i++) {
            AliasedQuery.Projection p = aggregates.get(i);
            if (p.aggFn() != hp.aggFn()) continue;
            if (hp.aggFn() == OqlQuery.AggFn.COUNT_STAR) return i;
            if (Objects.equals(hp.alias(), p.alias())
                    && Objects.equals(hp.property(), p.property())) {
                return i;
            }
        }
        return -1;
    }

    /** How a HAVING aggregate reads back in an error message: {@code SUM(Sales.amount)}. */
    private static String describeAggregate(AliasedQuery.HavingPredicate hp,
                                            Map<String, MappingCatalog.IntegratedClass> scope) {
        if (hp.aggFn() == OqlQuery.AggFn.COUNT_STAR || hp.property() == null) {
            return hp.aggFn().display() + "(*)";
        }
        // The alias is the lowering's t0/t1, which the query never wrote; the class is what it did.
        MappingCatalog.IntegratedClass cls = scope.get(hp.alias());
        String owner = cls != null ? Names.localName(cls.iri()) : hp.alias();
        return hp.aggFn().display() + "(" + owner + "." + hp.property() + ")";
    }

    private static int groupKeyPosition(List<AliasedQuery.GroupKey> groupBy,
                                           String alias, String property) {
        for (int i = 0; i < groupBy.size(); i++) {
            AliasedQuery.GroupKey gk = groupBy.get(i);
            if (gk.alias().equals(alias) && gk.property().equals(property)) return i;
        }
        return -1;
    }

    // ── Field resolution ──────────────────────────────────────────────────────

    private RexNode fieldInScope(RelBuilder builder,
                                 Map<String, MappingCatalog.IntegratedClass> scope,
                                 String alias, String iri) {
        int offset = offsetOf(scope, alias);
        int i = scope.get(alias).globalColumns().indexOf(iri);
        if (i < 0) throw new OqlPlanException(
                "Internal: field '" + Names.localName(iri) + "' not found in alias '" + alias + "'");
        return builder.field(offset + i);
    }

    private void expandStar(RelBuilder builder, List<RexNode> exprs, List<String> names,
                            Set<String> written, String alias, MappingCatalog.IntegratedClass cls,
                            Map<String, MappingCatalog.IntegratedClass> scope, boolean multiAlias) {
        for (Map.Entry<String, String> e : localToGlobal(cls).entrySet()) {
            exprs.add(fieldInScope(builder, scope, alias, e.getValue()));
            // A lone class's star names a column as SELECT C.prop does: by the property's local
            // name. It used to answer under the full property IRI, so a product saved from the
            // most natural first query recorded IRIs as its column names, and a JDBC client, a
            // CSV export and an Iceberg reader had to quote one. localToGlobal already refuses
            // two properties of one class sharing a local name; distinctName keeps a star column
            // apart from any column the query names explicitly and from an earlier star column.
            String name = distinctName(names, written,
                    multiAlias ? starColumnName(cls, e.getKey()) : e.getKey());
            names.add(name);
            outputs.add(new Output(name, alias, e.getValue()));
        }
    }

    /**
     * What a star across a join names a column: {@code <Class>_<property>}, the class as the query
     * wrote it (D8, audit J5-F10). It was the lowering's alias — {@code t0_title}, {@code
     * t1_full_name} — which is a position in the FROM path, not a name: an export, a product's
     * recorded columns and a JDBC client could not tell which class a column came from. A class
     * occurs once per path ({@code OqlLowerer} refuses a repeat), but the class name does not keep
     * every pair apart — class {@code A} with a property {@code b_c} and class {@code A_b} with a
     * property {@code c} both come out {@code A_b_c} — so {@link #distinctName} suffixes the later.
     */
    private static String starColumnName(MappingCatalog.IntegratedClass cls, String propertyLocalName) {
        return Names.localName(cls.iri()) + "_" + propertyLocalName;
    }

    /**
     * {@code base} if no earlier output column and no explicitly written column has it, else
     * {@code base_2}, {@code base_3}, … — the first free one, in projection order, so the same
     * query always names its columns the same way.
     * It was left to Calcite, which appends a bare digit ({@code A_b_c0}) — deterministic too, but
     * not a name anyone would predict, and ORDER BY could not tell the two columns apart at all
     * (UD3.B1): it asked the builder for {@code A_b_c} and got the first one's rows sorted.
     */
    private static String distinctName(List<String> taken, Set<String> written, String base) {
        String candidate = base;
        for (int n = 2; taken.contains(candidate) || written.contains(candidate); n++) {
            candidate = base + "_" + n;
        }
        return candidate;
    }

    // ── Catalog resolution ────────────────────────────────────────────────────

    private MappingCatalog.IntegratedClass requireClass(String localName) {
        List<MappingCatalog.IntegratedClass> matches = classesByLocal.get(localName);
        if (matches == null) throw new OqlPlanException("Unknown class '" + localName
                + "'. Available: " + String.join(", ", classesByLocal.keySet()),
                localName, List.copyOf(classesByLocal.keySet()));
        if (matches.size() > 1) throw new OqlPlanException("Ambiguous class name '" + localName
                + "': " + matches.size() + " integrated classes share it ("
                + String.join(", ", matches.stream().map(MappingCatalog.IntegratedClass::iri).toList())
                + ").", localName, List.of());
        return matches.get(0);
    }

    private MappingCatalog.JoinProperty requireJoin(String localName) {
        List<MappingCatalog.JoinProperty> matches = joinsByLocal.get(localName);
        if (matches == null) throw new OqlPlanException("Unknown join property '" + localName
                + "'. Available: " + String.join(", ", joinsByLocal.keySet()),
                localName, List.copyOf(joinsByLocal.keySet()));
        if (matches.size() > 1) throw new OqlPlanException("Ambiguous join-property name '"
                + localName + "': " + matches.size() + " join properties share it.",
                localName, List.of());
        return matches.get(0);
    }

    private static MappingCatalog.IntegratedClass requireAlias(
            Map<String, MappingCatalog.IntegratedClass> scope, String alias) {
        MappingCatalog.IntegratedClass c = scope.get(alias);
        if (c == null) throw new OqlPlanException("Unknown alias '" + alias
                + "'. Declared: " + String.join(", ", scope.keySet()));
        return c;
    }

    /**
     * Resolves a single property by local name without validating the whole class's
     * property set for collisions — only the requested name's own ambiguity (if any)
     * is checked. Building the full {@link #localToGlobal} map here would fail eagerly
     * on any two unrelated, unaligned same-named columns anywhere in the class, even
     * when the query never references them (F12).
     */
    private String requireProperty(MappingCatalog.IntegratedClass cls, String prop) {
        String iri = null;
        for (String candidate : cls.globalColumns()) {
            if (!Names.localName(candidate).equals(prop)) continue;
            if (iri != null && !iri.equals(candidate))
                throw new OqlPlanException("Class '" + Names.localName(cls.iri())
                        + "' has two properties sharing local name '" + prop + "'.",
                        prop, List.of());
            iri = candidate;
        }
        // Not the alias: t0, t1 are the planner's names, never ones the query wrote.
        if (iri == null) throw new OqlPlanException("Class '" + Names.localName(cls.iri())
                + "' has no property '" + prop
                + "'. Available: " + String.join(", ", availableLocalNames(cls)),
                prop, availableLocalNames(cls));
        return iri;
    }

    private static List<String> availableLocalNames(MappingCatalog.IntegratedClass cls) {
        return cls.globalColumns().stream().map(Names::localName).distinct().sorted().toList();
    }

    private Map<String, String> localToGlobal(MappingCatalog.IntegratedClass cls) {
        Map<String, String> map = new LinkedHashMap<>();
        cls.globalColumns().forEach(iri -> {
            String ln = Names.localName(iri);
            String existing = map.putIfAbsent(ln, iri);
            if (existing != null && !existing.equals(iri))
                throw new OqlPlanException("Class '" + Names.localName(cls.iri())
                        + "' has two properties sharing local name '" + ln + "'.",
                        ln, List.of());
        });
        return map;
    }

    // ── Operator helper ───────────────────────────────────────────────────────

    private static SqlOperator toOp(OqlQuery.Op op) {
        return switch (op) {
            case EQ          -> SqlStdOperatorTable.EQUALS;
            case NE          -> SqlStdOperatorTable.NOT_EQUALS;
            case LT          -> SqlStdOperatorTable.LESS_THAN;
            case LE          -> SqlStdOperatorTable.LESS_THAN_OR_EQUAL;
            case GT          -> SqlStdOperatorTable.GREATER_THAN;
            case GE          -> SqlStdOperatorTable.GREATER_THAN_OR_EQUAL;
            case IS_NULL, IS_NOT_NULL ->
                throw new OqlPlanException("IS NULL / IS NOT NULL handled by buildPredicateNode");
        };
    }

    // ── WHERE tree builder ────────────────────────────────────────────────────

    /**
     * Builds a single {@link RexNode} for the WHERE clause, respecting AND/OR
     * precedence. Predicates with {@code or=true} start a new OR group;
     * consecutive non-OR predicates are AND'd within their group.
     */
    private RexNode buildWhereNode(RelBuilder builder,
                                   Map<String, MappingCatalog.IntegratedClass> scope,
                                   List<AliasedQuery.Predicate> preds) {
        List<List<AliasedQuery.Predicate>> orGroups = new ArrayList<>();
        List<AliasedQuery.Predicate> cur = new ArrayList<>();
        for (AliasedQuery.Predicate pr : preds) {
            if (pr.or() && !cur.isEmpty()) { orGroups.add(List.copyOf(cur)); cur.clear(); }
            cur.add(pr);
        }
        if (!cur.isEmpty()) orGroups.add(cur);

        List<RexNode> orNodes = new ArrayList<>();
        for (List<AliasedQuery.Predicate> group : orGroups) {
            List<RexNode> andNodes = new ArrayList<>();
            for (AliasedQuery.Predicate pr : group) andNodes.add(buildPredicateNode(builder, scope, pr));
            orNodes.add(andNodes.size() == 1 ? andNodes.get(0) : builder.and(andNodes));
        }
        return orNodes.size() == 1 ? orNodes.get(0) : builder.or(orNodes);
    }

    private RexNode buildPredicateNode(RelBuilder builder,
                                       Map<String, MappingCatalog.IntegratedClass> scope,
                                       AliasedQuery.Predicate pr) {
        MappingCatalog.IntegratedClass cls = requireAlias(scope, pr.alias());
        String iri = requireProperty(cls, pr.property());
        RexNode field = fieldInScope(builder, scope, pr.alias(), iri);
        if (pr.op() == OqlQuery.Op.IS_NULL)     return builder.isNull(field);
        if (pr.op() == OqlQuery.Op.IS_NOT_NULL) return builder.isNotNull(field);
        String columnLabel = Names.localName(cls.iri()) + "." + pr.property();
        return builder.call(toOp(pr.op()), field,
                OqlLiterals.literal(builder, field.getType(), columnLabel, pr.literal()));
    }

    /**
     * The ordinal of the output column an ORDER BY key names, or the documented refusal.
     *
     * <p>{@code Class.prop} names a column by what it is: the projected column of that class and
     * property, whatever it is called ({@code AS}, a star's {@code <Class>_<property>}, a second
     * {@code name} the builder renamed {@code name0}). A bare name is an output name: an
     * {@code AS} alias, a projected property's local name, an aggregate's, or the name a star
     * gave a column ({@code title}, {@code Paper_title}, {@code title_2}). It is refused when it
     * names two different columns.
     */
    private int orderKeyOrdinal(AliasedQuery.OrderKey ok) {
        if (ok.alias() == null) {
            return bareOrderKeyOrdinal(ok.property());
        }
        for (int i = 0; i < outputs.size(); i++) {
            if (outputs.get(i).isColumn(ok.alias(), ok.property())) return i;
        }
        throw new OqlPlanException("ORDER BY field '" + ok.property()
                + "' not found in SELECT output — ensure it appears in SELECT",
                ok.property(), List.of());
    }

    private int bareOrderKeyOrdinal(String name) {
        int found = -1;
        List<String> available = new ArrayList<>();
        for (int i = 0; i < outputs.size(); i++) {
            Output o = outputs.get(i);
            if (!available.contains(o.name())) available.add(o.name());
            if (!o.name().equals(name)) continue;
            if (found >= 0 && !sameColumn(outputs.get(found), o)) {
                throw new OqlPlanException("ORDER BY '" + name + "' names more than one SELECT"
                        + " output — write the key as Class.property, or give the columns"
                        + " different AS names.", name, List.of());
            }
            if (found < 0) found = i;
        }
        if (found < 0) {
            throw new OqlPlanException("ORDER BY '" + name
                    + "' does not name a SELECT output; available: " + available, name, available);
        }
        return found;
    }

    /** Two outputs holding the same values: one class's one property, projected twice. */
    private static boolean sameColumn(Output a, Output b) {
        return a.iri() != null && a.iri().equals(b.iri()) && Objects.equals(a.alias(), b.alias());
    }

}
