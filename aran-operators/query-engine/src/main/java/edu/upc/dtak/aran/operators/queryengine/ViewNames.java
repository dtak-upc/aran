package edu.upc.dtak.aran.operators.queryengine;

import edu.upc.dtak.aran.core.util.Names;
import org.jspecify.annotations.NullMarked;

/**
 * The DuckDB names of the GAV view family — {@code src_}, {@code w_}, {@code u_}, {@code int_}
 * and {@code q_} — composed in one place.
 *
 * <p>The executor creates these views and the planner emits their names verbatim through
 * {@code RelToSqlConverter}; the wrapper-output cache keys its fills by the {@code w_} name and
 * finds them again in the DDL. A spelling that drifts on one side yields SQL over a view that does
 * not exist, or a cache that silently never hits. {@link Names#sqlName} stays the only
 * normaliser; this class only adds the prefixes.
 */
@NullMarked
public final class ViewNames {

    private ViewNames() {}

    /** The integrated class's view: the UNION ALL of its members, constraints applied. */
    public static String intView(String classIri) {
        return "int_" + Names.sqlName(classIri);
    }

    /** The rows the class's enforced constraints reject — the {@code int_} body, negated. */
    public static String quarantineView(String classIri) {
        return "q_" + Names.sqlName(classIri);
    }

    /** The dataset's raw read, which a wrapper's {@code ${SNAPSHOT}} binds to. */
    public static String srcView(String datasetId) {
        return "src_" + Names.sqlName(datasetId);
    }

    /** One source's wrapper SQL for one class, over its {@code src_} view. */
    public static String wrapperView(String datasetId, String classIri) {
        return "w_" + Names.sqlName(datasetId) + "_" + Names.sqlName(classIri);
    }

    /** One source's projected, constraint-filtered member of the class's union. */
    public static String unionMember(String datasetId, String classIri) {
        return "u_" + Names.sqlName(datasetId) + "_" + Names.sqlName(classIri);
    }
}
