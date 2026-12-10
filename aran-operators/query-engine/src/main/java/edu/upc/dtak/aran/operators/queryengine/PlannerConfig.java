package edu.upc.dtak.aran.operators.queryengine;

import edu.upc.dtak.aran.operators.queryengine.plan.PlannerBudget;
import java.time.Duration;
import org.jspecify.annotations.NullMarked;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * The planner's budget ({@link PlannerBudget}) and its one opt-in rewrite, as deployment
 * configuration.
 *
 * <p>Shaped like {@link PlacementConfig} for the same reason: the number is declared here, its
 * justification lives with the tests that pin it ({@code PerfGateTest}: no corpus entry trips it,
 * a six-hop chain over two-source classes plans under it at the default heap), and
 * {@code build/perf/report.md} carries the per-rule counts that would justify moving it.
 */
@NullMarked
@Component
public class PlannerConfig {

    private final PlannerBudget budget;
    private final boolean joinElimination;

    public PlannerConfig(
            // Rule productions, not seconds: a count is a function of the catalog and the query,
            // so the plan a query gets is the same on every machine. 0 disables the count.
            @Value("${aran.query.planner.production-budget:50000}") int productionBudget,
            // The second guard, for the pathological case the count did not foresee. When THIS
            // is the one that trips, the plan shape is machine-dependent — the report says so.
            @Value("${aran.query.planner.wall-clock-guard:20s}") Duration wallClockGuard,
            // Experimental, off unless asked for. Removing a join on a declared foreign key
            // trusts the key on lake copies taken at different times, which nothing checks; with
            // the copies out of step the rewrite returns rows the join would have dropped.
            @Value("${aran.query.planner.join-elimination:false}") boolean joinElimination) {
        this.budget = new PlannerBudget(productionBudget, wallClockGuard);
        this.joinElimination = joinElimination;
    }

    /** The shipped defaults — what the convenience constructors and tests wire. */
    public static PlannerConfig defaults() {
        return new PlannerConfig(PlannerBudget.DEFAULT.productionBudget(),
                PlannerBudget.DEFAULT.wallClockGuard(), false);
    }

    public PlannerBudget budget() {
        return budget;
    }

    /** Whether the planner may remove a join backed by a declared foreign key. */
    public boolean joinElimination() {
        return joinElimination;
    }
}
