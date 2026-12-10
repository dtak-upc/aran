package edu.upc.dtak.aran.operators.queryengine.plan;

import edu.upc.dtak.aran.operators.queryengine.MappingCatalog;
import edu.upc.dtak.aran.operators.queryengine.ViewNames;
import org.apache.calcite.rex.RexNode;
import org.apache.calcite.schema.SchemaPlus;
import org.apache.calcite.schema.Table;
import org.apache.calcite.schema.impl.AbstractSchema;
import org.apache.calcite.tools.Frameworks;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Calcite schema derived from a {@link MappingCatalog}.
 *
 * One table per union member, named as {@link ViewNames#unionMember} names it — the same
 * {@code u_<dataset>_<class>} views {@code DuckDbExecutor} materialises — which is what a plan
 * scans, so {@code RelToSqlConverter} references views that actually exist; plus one
 * {@code int_<class>} row-type table per integrated class, which only the enforced-constraint
 * probe plans over ({@link #buildTableMap}).
 *
 * Tables are registered directly on the root SchemaPlus (not in a named sub-schema) so
 * {@code RelToSqlConverter} emits {@code "u_art_Artworks"} rather than
 * {@code "aran"."u_art_Artworks"}.
 */
public final class AranSchema extends AbstractSchema {

    private AranSchema() {}

    public static SchemaPlus create(MappingCatalog catalog) {
        return create(catalog, Map.of());
    }

    /**
     * As above, but each class named in {@code predicatesByClass} hands its union members the
     * predicates every row they yield is known to satisfy — the class's enforced denial
     * constraints, already parsed by {@link EnforcedConstraints#parse} (see
     * {@link AranRelMdPredicates}).
     *
     * <p>Keyed by integrated-class IRI. A member carries its class's constraints because the
     * executor splices them into each {@code u_} member's body as well as into {@code int_}:
     * selection distributes over union.
     */
    public static SchemaPlus create(MappingCatalog catalog,
                                    Map<String, List<RexNode>> predicatesByClass) {
        return create(catalog, predicatesByClass, predicatesByClass.keySet());
    }

    /**
     * As above, naming the classes that enforce a denial constraint <em>as written</em>.
     * {@code predicatesByClass} cannot stand in for that set: a constraint the planner failed to
     * parse contributes no predicate, and the view body enforces it all the same.
     */
    public static SchemaPlus create(MappingCatalog catalog,
                                    Map<String, List<RexNode>> predicatesByClass,
                                    Set<String> constrainedClasses) {
        SchemaPlus root = Frameworks.createRootSchema(false);
        buildTableMap(catalog, predicatesByClass, constrainedClasses)
                .forEach((name, table) -> root.add(name, table));
        return root;
    }

    /** Package-visible so tests can call it without a schema instance. */
    static Map<String, Table> buildTableMap(MappingCatalog catalog) {
        return buildTableMap(catalog, Map.of());
    }

    /**
     * Registers both levels of the GAV unfolding:
     * <ul>
     *   <li>{@code int_<class>} — the integrated class, a row type only
     *       ({@link IntegratedClassTable}): the enforced-constraint probe plans over it.</li>
     *   <li>{@code u_<dataset>_<class>} — one per union member, each carrying that source's
     *       own freyja-derived row count and keys ({@link WrapperStatistic}).</li>
     * </ul>
     *
     * <p>Both are real DuckDB views, but a query plan reads only the members: they are what
     * allow the UNION ALL to be expressed in the RelNode tree instead of hidden inside the
     * {@code int_} view definition, which is the only way per-source statistics can reach the
     * cost model.
     */
    static Map<String, Table> buildTableMap(MappingCatalog catalog,
                                            Map<String, List<RexNode>> predicatesByClass) {
        return buildTableMap(catalog, predicatesByClass, predicatesByClass.keySet());
    }

    static Map<String, Table> buildTableMap(MappingCatalog catalog,
                                            Map<String, List<RexNode>> predicatesByClass,
                                            Set<String> constrainedClasses) {
        Map<String, Table> tables = new LinkedHashMap<>();
        for (MappingCatalog.IntegratedClass cls : catalog.classes().values()) {
            List<RexNode> predicates = predicatesByClass.getOrDefault(cls.iri(), List.of());
            boolean constrained = !predicates.isEmpty() || constrainedClasses.contains(cls.iri());
            tables.put(ViewNames.intView(cls.iri()), new IntegratedClassTable(cls));
            for (MappingCatalog.SourceView source : cls.sources()) {
                tables.put(WrapperTable.viewName(source, cls),
                        new WrapperTable(source, cls, predicates, catalog, constrained));
            }
        }
        return tables;
    }
}
