package edu.upc.dtak.aran.operators.queryengine.plan;

import edu.upc.dtak.aran.operators.queryengine.MappingCatalog;
import edu.upc.dtak.aran.operators.queryengine.oql.OqlParser;
import edu.upc.dtak.aran.operators.queryengine.oql.OqlQuery;
import org.apache.calcite.rel.RelNode;

import java.util.List;
import java.util.Map;
import java.util.function.Supplier;

/**
 * OQL text to DuckDB SQL: parse, lower, optimize under a budget, unparse — the one sequence
 * {@code rewrite-oql}, {@code run-oql}, {@code materialize-oql} and a VIRTUAL product's expansion
 * share, so the plan-time budget and anything later added to the pipeline land in one place.
 *
 * <p>{@code check-oql} and {@code oql-references} do not come through here: they lower without
 * optimizing, because planning cost grows with join depth times union fan-in (P1), and
 * {@code check-oql} runs on every pause in typing while {@code oql-references} re-checks many
 * stored texts in one call.
 */
public final class OqlCompiler {

    private OqlCompiler() {}

    /**
     * Everything one compilation produced; callers keep what they report.
     *
     * @param enforced the constraints the planner reasoned with — the map a caller that executes
     *                 hands its view bodies, so the plan and the views apply one read
     */
    public record Compiled(OqlPlanner planner, Map<String, List<String>> enforced, RelNode logical,
                           PlanExecutor.Optimized planned, String sql) {

        public RelNode optimized() {
            return planned.plan();
        }

        public Planning planning() {
            return planned.planning();
        }
    }

    /**
     * Compile {@code oql} against {@code cat}. {@code enforced} is read only once the text has
     * parsed, so a query that does not parse never reaches the constraint store.
     *
     * @throws OqlParser.OqlParseException  the text does not parse
     * @throws OqlPlanner.OqlPlanException  it parses but does not lower against {@code cat}
     */
    public static Compiled compile(MappingCatalog cat, Supplier<Map<String, List<String>>> enforced,
                                   String oql, PlannerBudget budget, boolean joinElimination) {
        OqlQuery query = OqlParser.parse(oql);
        Map<String, List<String>> constraints = enforced.get();
        OqlPlanner planner = new OqlPlanner(cat, constraints);
        RelNode logical = planner.lower(query);
        PlanExecutor.Optimized planned = PlanExecutor.optimize(logical, budget, joinElimination);
        return new Compiled(planner, constraints, logical, planned,
                PlanExecutor.toSqlFromOptimized(planned.plan()));
    }
}
