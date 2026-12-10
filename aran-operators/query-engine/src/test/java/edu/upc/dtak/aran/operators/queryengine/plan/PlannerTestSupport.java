package edu.upc.dtak.aran.operators.queryengine.plan;

import edu.upc.dtak.aran.operators.queryengine.MappingCatalog;
import edu.upc.dtak.aran.operators.queryengine.oql.OqlParser;
import org.apache.calcite.rel.RelNode;
import org.apache.calcite.rel.core.Filter;

import java.util.List;
import java.util.Map;

/** The planner pipeline as the plan tests drive it: parse and lower, then optimize, then unparse. */
final class PlannerTestSupport {

    private PlannerTestSupport() {}

    static RelNode lower(MappingCatalog catalog, String oql) {
        return new OqlPlanner(catalog).lower(OqlParser.parse(oql));
    }

    static RelNode lower(MappingCatalog catalog, Map<String, List<String>> enforced, String oql) {
        return new OqlPlanner(catalog, enforced).lower(OqlParser.parse(oql));
    }

    /** Optimized under the default planner budget. */
    static RelNode optimized(MappingCatalog catalog, String oql) {
        return PlanExecutor.optimize(lower(catalog, oql));
    }

    static String sql(MappingCatalog catalog, String oql) {
        return PlanExecutor.toSqlFromOptimized(optimized(catalog, oql));
    }

    /** The first {@link Filter} in {@code rel}, depth-first, or null when there is none. */
    static Filter firstFilter(RelNode rel) {
        if (rel instanceof Filter f) {
            return f;
        }
        for (RelNode input : rel.getInputs()) {
            Filter found = firstFilter(input);
            if (found != null) {
                return found;
            }
        }
        return null;
    }
}
