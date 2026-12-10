package edu.upc.dtak.aran.operators.queryengine.plan;

import edu.upc.dtak.aran.core.util.ConstraintRewriter;
import edu.upc.dtak.aran.core.util.Names;
import edu.upc.dtak.aran.operators.queryengine.MappingCatalog;
import edu.upc.dtak.aran.operators.queryengine.ViewNames;
import org.apache.calcite.rel.RelNode;
import org.apache.calcite.rel.core.Filter;
import org.apache.calcite.rex.RexNode;
import org.apache.calcite.schema.SchemaPlus;
import org.apache.calcite.tools.Planner;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * A class's enforced denial constraints, as the predicates {@link OqlPlanner} hands its schema
 * ({@link AranSchema#create(MappingCatalog, Map)}) so the metadata layer can reason with them.
 */
final class EnforcedConstraints {

    private static final Logger log = LoggerFactory.getLogger(EnforcedConstraints.class);

    private EnforcedConstraints() {
    }

    /**
     * Parses each class's enforced constraints into {@link RexNode}s the metadata layer can hand
     * to the planner ({@link AranRelMdPredicates}), keyed by integrated-class IRI.
     *
     * <p><b>How, and why this way.</b> A constraint is a SQL boolean expression written against
     * local property names; the planner needs it as a {@code RexNode} over a specific row type.
     * Rather than build one by hand — which would mean reimplementing operator resolution, type
     * coercion and literal parsing, and getting a slightly different answer than the SQL that
     * actually runs — each constraint is planned as a throwaway probe query,
     * {@code SELECT * FROM "int_<Class>" WHERE <rewritten>}, over a schema built from the same
     * catalog. The {@code LogicalFilter}'s condition <em>is</em> the answer, with the ordinals
     * already indexing the row type the real scan will have.
     *
     * <p>The probe runs against its own {@link AranSchema} because the real one cannot exist yet
     * — it is what these predicates are being attached to. That is safe: the two schemas are
     * built from the same catalog, so the row types are identical, and Calcite interns
     * {@code RelDataType} instances in a static cache shared by every type factory, so the types
     * inside the {@code RexNode} are the very objects the query's own cluster will use.
     *
     * <p><b>A constraint that cannot be parsed is dropped, never fatal.</b> Enforcement lives in
     * the view bodies and is untouched by anything here, so a dropped constraint costs estimate
     * quality and nothing else. The failures are real: a DuckDB-specific function Calcite's
     * parser does not know, a local name the catalog no longer has, or simply invalid SQL a user
     * saved. None of them is a reason to fail a query that would otherwise answer correctly, so
     * each is a WARN and one fewer predicate.
     */
    static Map<String, List<RexNode>> parse(
            MappingCatalog catalog, Map<String, List<String>> enforcedByClass) {
        if (enforcedByClass.isEmpty()) {
            return Map.of();
        }
        SchemaPlus probeSchema = AranSchema.create(catalog);
        Map<String, List<RexNode>> byClass = new LinkedHashMap<>();
        for (MappingCatalog.IntegratedClass cls : catalog.classes().values()) {
            List<String> expressions = enforcedByClass.getOrDefault(cls.iri(), List.of());
            List<String> columns = cls.globalColumns();
            if (expressions.isEmpty() || columns.isEmpty()) {
                continue;
            }
            Map<String, String> localToIri = ConstraintRewriter.localNameToIri(columns);
            String viewName = ViewNames.intView(cls.iri());
            List<RexNode> parsed = new ArrayList<>();
            for (String expression : expressions) {
                RexNode predicate = probeConstraint(probeSchema, viewName, expression, localToIri);
                if (predicate != null) {
                    parsed.add(predicate);
                }
            }
            if (!parsed.isEmpty()) {
                byClass.put(cls.iri(), List.copyOf(parsed));
            }
        }
        return Map.copyOf(byClass);
    }

    /**
     * One constraint through the probe. {@code null} — always logged — means "drop it".
     *
     * <p>One throwaway {@link Planner} per constraint rather than one per class: a class's
     * constraints could be ANDed into a single probe and split again with
     * {@code RelOptUtil.conjunctions}, but then one unparseable constraint would drop the
     * class's others with it. Per-constraint degradation is worth the extra parse.
     *
     * <p>Nothing here executes: the probe is parsed, validated and converted, never planned or
     * run. A constraint that reaches this method has already passed
     * {@code QueryEngineOperator.rejectConstraintExpression}, and anything that somehow had not
     * would fail validation against a schema holding nothing but this catalog's own views.
     */
    private static @Nullable RexNode probeConstraint(
            SchemaPlus probeSchema, String viewName, String expression,
            Map<String, String> localToIri) {
        String sql = "SELECT * FROM " + Names.sqlIdentifier(viewName) + " WHERE "
                + ConstraintRewriter.rewriteToIriColumns(expression, localToIri);
        try {
            // Calcite's default parser config quotes identifiers with `"` and leaves a quoted
            // identifier's case alone, which is what makes the rewritten IRI columns resolve:
            // they are quoted, so they match the row type's field names character for character.
            // (An identifier the rewriter left bare — a function name, or a local name this class
            // does not have — is upper-cased and resolved as SQL, which is the intent.)
            RexNode condition = firstFilterCondition(CalciteProbe.convert(probeSchema, sql));
            if (condition == null) {
                log.warn("Enforced constraint did not lower to a filter, so the planner will"
                        + " not reason with it (it is still enforced in the view bodies): {}",
                        expression);
                return null;
            }
            String unusable = unusablePart(condition);
            if (unusable != null) {
                log.warn("Enforced constraint lowers to a condition containing a {}, which"
                        + " cannot be carried as a guarantee, so the planner will not reason"
                        + " with it (it is still enforced in the view bodies): {}",
                        unusable, expression);
                return null;
            }
            return condition;
        } catch (Exception e) {
            // Every way Calcite reports "this text is not a predicate over this row type" —
            // parse, validation and conversion failures — is an Exception, and every one of them
            // means the same thing here: drop this constraint. An Error is deliberately not
            // caught: it is not a statement about the constraint.
            log.warn("Enforced constraint could not be parsed for planning, so the planner will"
                    + " not reason with it (it is still enforced in the view bodies): {}",
                    expression, e);
            return null;
        }
    }

    /**
     * Names the first thing in {@code condition} that stops it being a portable guarantee, or
     * {@code null} if there is nothing.
     *
     * <p><b>Catching a parse failure is not enough.</b> A constraint can lower cleanly and still
     * produce a condition this planner must not hold. {@code rejectConstraintExpression} screens
     * for readers and statement chaining, not for sub-queries, so an enforced
     * {@code year IN (SELECT …)} reaches the probe and — Calcite 1.41 leaves {@code IN} unexpanded
     * by default — comes back as a {@link org.apache.calcite.rex.RexSubQuery} wrapping a
     * {@code RelNode} built in the <em>probe's</em> cluster. Handing that to the query's planner
     * as a pulled-up guarantee puts a foreign rel tree inside its {@code RelOptPredicateList},
     * and anything that then throws throws where nothing is catching — a failed query, which is
     * exactly what the drop-on-failure contract promises cannot happen. A correlation variable
     * ({@code $cor0}) and a dynamic parameter ({@code ?}) are the same problem by a different
     * route: neither can be bound in the query's own cluster.
     *
     * <p>So the check is at the same site as the WARN, and its outcome is identical to an
     * unreadable constraint: drop the predicate, keep the query.
     *
     * <p>Package-private (not {@code private}) so {@link WrapperExpansion} can run the same
     * check on each Rex expression it pulls out of a wrapper's planned tree — the identical
     * three constructs are exactly as unusable there, and for the same reason: neither probe's
     * planner cluster can bind a sub-query/correlation variable/dynamic parameter belonging to
     * a different cluster.
     */
    static @Nullable String unusablePart(RexNode condition) {
        final String[] found = {null};
        condition.accept(new org.apache.calcite.rex.RexVisitorImpl<Void>(true) {
            @Override
            public Void visitSubQuery(org.apache.calcite.rex.RexSubQuery subQuery) {
                found[0] = "sub-query";
                return null;   // no need to descend: one is enough to drop the constraint
            }

            @Override
            public Void visitCorrelVariable(org.apache.calcite.rex.RexCorrelVariable variable) {
                found[0] = "correlation variable";
                return null;
            }

            @Override
            public Void visitDynamicParam(org.apache.calcite.rex.RexDynamicParam param) {
                found[0] = "dynamic parameter";
                return null;
            }
        });
        return found[0];
    }

    private static @Nullable RexNode firstFilterCondition(RelNode rel) {
        if (rel instanceof Filter filter) {
            return filter.getCondition();
        }
        for (RelNode input : rel.getInputs()) {
            RexNode found = firstFilterCondition(input);
            if (found != null) {
                return found;
            }
        }
        return null;
    }
}
