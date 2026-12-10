package edu.upc.dtak.aran.operators.queryengine.plan;

import edu.upc.dtak.aran.operators.queryengine.plan.OqlPlanner.OqlPlanException;
import org.apache.calcite.rel.type.RelDataType;
import org.apache.calcite.rex.RexBuilder;
import org.apache.calcite.rex.RexNode;
import org.apache.calcite.tools.RelBuilder;
import org.apache.calcite.util.DateString;
import org.apache.calcite.util.TimestampString;

import java.math.BigDecimal;
import java.util.List;

/**
 * An OQL comparison's literal, typed against the column it is compared with — the right-hand
 * side {@link OqlPlanner} builds for every WHERE and HAVING comparison.
 */
final class OqlLiterals {

    private OqlLiterals() {
    }

    /** Every whole number below this magnitude is exact as a DOUBLE; see {@link #literal}. */
    private static final BigDecimal TWO_POW_53 = new BigDecimal("9007199254740992");

    /**
     * S6-4: an unquoted number stays a number except against a DATE or TIMESTAMP column, where
     * {@link #typedTextLiteral} turns it into a plan-time error naming the column — DuckDB refuses
     * {@code date > 2015} anyway, so the only change is a clearer message.
     *
     * <p>It is deliberately <em>not</em> typed as text against a VARCHAR column. A Calcite VARCHAR
     * says nothing about the DuckDB type: the {@code u_} view projects a VARCHAR column uncast, and
     * CsvBootstrap types every CSV column {@code xsd:string}, so a CSV column of numbers is
     * whatever {@code read_csv_auto} sniffed — BIGINT, DOUBLE. As text, {@code n > 9.5} reaches
     * DuckDB as {@code n > '9.5'}, the string is cast to BIGINT and rounds to 10, and the query
     * returns wrong rows with no error. Casting the column instead is ruled out by D6: it would
     * hide the column's input ref from selectivity estimation.
     *
     * <p>Against a VARCHAR column the number is a DOUBLE rather than Calcite's exact literal.
     * DuckDB compares a column that really holds text with a number by casting the text to the
     * number's type, and an exact {@code 2016} is an INTEGER: {@code '2016.4'} rounds to 2016, so
     * {@code = 2016} matches it and {@code <> 2016} drops it, with no error; an exact {@code 9.99}
     * is a DECIMAL(3,2) that {@code '10'} overflows. Cast to DOUBLE, each cell compares at its own
     * value. Against a column DuckDB reads as BIGINT or DOUBLE the answer is the exact one. A cell
     * that is not a number at all ({@code 'n/a'}) still fails the query, since D6's typing work is
     * what will let the plan know the physical type. The DOUBLE is used only below 2^53, where
     * every whole number is exact: past it a DOUBLE would equate neighbouring BIGINT ids, so the
     * exact literal stays and a fractional string that large still rounds to its scale.
     *
     * <p>BOOLEAN keeps the bare number too: DuckDB reads {@code flag = 1} as
     * {@code flag = true}, and {@link #typedTextLiteral}'s BOOLEAN branch would refuse it.
     */
    static RexNode literal(RelBuilder builder, RelDataType fieldType, String columnLabel, String text) {
        if (text.startsWith("'") && text.endsWith("'")) {
            String value = text.substring(1, text.length() - 1).replace("''", "'");
            return typedTextLiteral(builder, fieldType, columnLabel, text, value);
        }
        if (text.equalsIgnoreCase("TRUE"))  return builder.literal(true);
        if (text.equalsIgnoreCase("FALSE")) return builder.literal(false);
        BigDecimal number;
        try { number = new BigDecimal(text); }
        catch (NumberFormatException e) {
            throw new OqlPlanException("Unparseable numeric literal: " + text, text, List.of());
        }
        return switch (fieldType.getSqlTypeName()) {
            case DATE, TIMESTAMP -> typedTextLiteral(builder, fieldType, columnLabel, text, text);
            case VARCHAR, CHAR -> number.abs().compareTo(TWO_POW_53) < 0
                    ? builder.getRexBuilder().makeApproxLiteral(number)
                    : builder.literal(number);
            default -> builder.literal(number);
        };
    }

    /**
     * V38: a WHERE literal that arrived quoted used to become an untyped CHAR {@link RexNode}
     * regardless of the column it is compared against — harmless on its own (DuckDB coerces
     * {@code WHERE year = '30'} against a numeric column at execution time), but once a denial
     * constraint is enforced on the same class, {@code RexSimplify.simplifyUsingPredicates}
     * merges the WHERE literal into a numeric range built from the constraint's own literal and
     * casts the {@code NlsString} straight to {@code BigDecimal} — a rule crash, not a bind
     * error (register V38).
     *
     * <p>The fix types the literal against {@code fieldType} instead: for a numeric, DATE or
     * TIMESTAMP field — every non-VARCHAR type {@link XsdTypes#widenedType} can produce — a
     * parseable literal becomes the same properly typed {@link RexNode} the unquoted branches
     * above already build, so it survives predicate simplification like any other typed literal.
     * A literal that does not parse for that type is a clear {@link OqlPlanException} naming the
     * column, the literal and the expected type: never a crash, and never silently wrong (a
     * quietly-mistyped comparison would fail on some rows and not others depending on whether the
     * class happens to carry an enforced constraint). Every other field type — VARCHAR foremost —
     * keeps exactly today's untyped-CHAR behaviour.
     */
    private static RexNode typedTextLiteral(RelBuilder builder, RelDataType fieldType,
                                            String columnLabel, String originalText, String value) {
        RexBuilder rexBuilder = builder.getRexBuilder();
        switch (fieldType.getSqlTypeName()) {
            case BIGINT, INTEGER, SMALLINT, TINYINT, DECIMAL, DOUBLE, FLOAT, REAL -> {
                try {
                    return builder.literal(new BigDecimal(value));
                } catch (NumberFormatException e) {
                    throw new OqlPlanException("Column '" + columnLabel + "': literal " + originalText
                            + " is not a valid " + fieldType.getSqlTypeName() + " value.",
                            originalText, List.of());
                }
            }
            case DATE -> {
                // DateString's constructor validates via Guava Preconditions.checkArgument
                // (confirmed by reading the decompiled bytecode), which throws
                // IllegalArgumentException — narrowed from RuntimeException so an unrelated bug
                // elsewhere in Calcite's own DateString/RexBuilder code cannot be silently
                // reclassified as a user-facing "bad literal" plan error.
                try {
                    return rexBuilder.makeDateLiteral(new DateString(value));
                } catch (IllegalArgumentException e) {
                    throw new OqlPlanException("Column '" + columnLabel + "': literal " + originalText
                            + " is not a valid DATE value (expected yyyy-MM-dd).",
                            originalText, List.of());
                }
            }
            case TIMESTAMP -> {
                // Same narrowing as DATE above — TimestampString's format validation also throws
                // IllegalArgumentException via Preconditions.checkArgument, confirmed the same way.
                TimestampString timestamp;
                try {
                    // TimestampString refuses a fraction that ends in a zero, so '10:00:00.000' —
                    // what most exports write — was reported as not a timestamp at all.
                    timestamp = new TimestampString(withoutTrailingFractionZeros(value));
                } catch (IllegalArgumentException e) {
                    throw new OqlPlanException("Column '" + columnLabel + "': literal " + originalText
                            + " is not a valid TIMESTAMP value (expected yyyy-MM-dd HH:mm:ss).",
                            originalText, List.of());
                }
                // The column's type carries no precision, which Calcite reads as whole seconds,
                // and a literal built at that precision loses its fraction: a filter on
                // '10:00:00.500' compared against '10:00:00' and returned the wrong rows. The
                // literal keeps the digits it was written with instead. Six is what the engine's
                // TIMESTAMP holds; a finer literal could never equal a stored value.
                int fraction = fractionDigits(timestamp.toString());
                if (fraction > 6) {
                    throw new OqlPlanException("Column '" + columnLabel + "': literal " + originalText
                            + " is finer than a microsecond, which a TIMESTAMP cannot hold.",
                            originalText, List.of());
                }
                return rexBuilder.makeTimestampLiteral(timestamp,
                        Math.max(fieldType.getPrecision(), fraction));
            }
            case BOOLEAN -> {
                if (value.equalsIgnoreCase("true"))  return builder.literal(true);
                if (value.equalsIgnoreCase("false")) return builder.literal(false);
                throw new OqlPlanException("Column '" + columnLabel + "': literal " + originalText
                        + " is not a valid BOOLEAN value (expected true or false).",
                        originalText, List.of());
            }
            default -> {
                return builder.literal(value);
            }
        }
    }

    /** How many digits follow the decimal point of a valid timestamp's seconds; 0 when none. */
    private static int fractionDigits(String timestamp) {
        int dot = timestamp.lastIndexOf('.');
        return dot < 0 ? 0 : timestamp.length() - dot - 1;
    }

    /**
     * {@code value} without the zeros that end its fraction of a second, and without the dot when
     * nothing is left after it. The result is still validated: this only removes digits that do
     * not change the instant.
     */
    private static String withoutTrailingFractionZeros(String value) {
        int dot = value.lastIndexOf('.');
        if (dot < 0) {
            return value;
        }
        int end = value.length();
        while (end > dot + 1 && value.charAt(end - 1) == '0') {
            end--;
        }
        return value.substring(0, end == dot + 1 ? dot : end);
    }
}
