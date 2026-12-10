package edu.upc.dtak.aran.operators.queryengine.plan;

import org.apache.calcite.rel.RelNode;
import org.apache.calcite.schema.SchemaPlus;
import org.apache.calcite.sql.SqlNode;
import org.apache.calcite.tools.Frameworks;
import org.apache.calcite.tools.Planner;

/**
 * Parses, validates and converts one statement on a throwaway default-config {@link Planner} —
 * what both the enforced-constraint probe and the wrapper-expansion probe do with their text.
 *
 * <p>Catches nothing and logs nothing: each probe decides what a failure means for its own input
 * and says so under its own logger. The returned tree outlives the closed planner, which only
 * releases the planner's own state.
 */
final class CalciteProbe {

    private CalciteProbe() {
    }

    /** The statement's syntax tree, on the same default parser {@link #convert} uses. */
    static SqlNode parse(String sql) throws Exception {
        Planner planner = Frameworks.getPlanner(Frameworks.newConfigBuilder().build());
        try {
            return planner.parse(sql);
        } finally {
            planner.close();
        }
    }

    static RelNode convert(SchemaPlus schema, String sql) throws Exception {
        Planner planner = Frameworks.getPlanner(
                Frameworks.newConfigBuilder().defaultSchema(schema).build());
        try {
            return planner.rel(planner.validate(planner.parse(sql))).rel;
        } finally {
            planner.close();
        }
    }
}
