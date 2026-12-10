package edu.upc.dtak.aran.operators.queryengine.oql;

import edu.upc.dtak.aran.operators.queryengine.oql.OqlParser.Clause;
import edu.upc.dtak.aran.operators.queryengine.oql.OqlParser.Expected;
import edu.upc.dtak.aran.operators.queryengine.oql.OqlParser.Refusal;
import edu.upc.dtak.aran.operators.queryengine.oql.OqlParser.Tok;
import edu.upc.dtak.aran.operators.queryengine.oql.OqlParser.TokenKind;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import java.util.function.Function;

/**
 * The one table that names a SQL habit behind a parse refusal and says what OQL writes instead.
 *
 * <p>A person who knows SQL writes JOIN, an alias, LIKE or a bare column, and the parser's
 * message ("Expected a comparison operator … got 'LIKE'") is correct and no help to them. Each
 * rule here reads the {@link Refusal}'s tokens only, never the query text, so a client of any
 * door gets the same sentence. <b>A wrong hint is worse than none</b>: every rule keys on what
 * the grammar expected <em>and</em> the tokens around what it got, and a near miss gets nothing
 * (a misspelled {@code FORM} is not an alias; a word cut off at the end of the text is not a
 * property). {@code sqlMode} is true only where the language has no form for what was written.
 *
 * <p>The rules are tried in order and the first match wins; {@code OqlHabitsTest} pins the
 * orders that matter (a subquery before IN or NOT).
 */
@NullMarked
public final class OqlHabits {

    private OqlHabits() {
    }

    public record Hint(String sentence, boolean sqlMode) {}

    private static final Set<String> JOIN_WORDS = Set.of("inner", "left", "right", "full", "cross", "natural");
    private static final Set<String> SET_OPERATORS = Set.of("union", "intersect", "except", "minus");
    private static final Set<String> PATTERN_WORDS = Set.of("like", "ilike", "glob", "similar", "regexp", "rlike");
    private static final Set<String> AGGREGATES = Set.of("count", "sum", "avg", "min", "max");
    private static final Set<String> SCHEMAS = Set.of("graph", "products", "sources", "main");
    private static final Set<String> CLAUSES = Set.of("where", "group", "order", "limit", "having");
    /** What can follow a bare column in SQL, where OQL wanted the '.' of Class.property. */
    private static final Set<String> AFTER_COLUMN = Set.of("from", "as", "is", "and", "or", "order", "group",
            "limit", "having", "where", "like", "in", "between", "not");
    /** Words that open an SQL construct a later rule names, so a bare-column hint would mislead. */
    private static final Set<String> NOT_A_COLUMN = Set.of("select", "distinct", "not", "exists", "case",
            "when", "top", "with", "count", "sum", "avg", "min", "max");
    /**
     * SQL functions people reach for. A closed list on purpose: {@code Paper(title)} is a typo for
     * {@code Paper.title}, not a function, and must not be told it is one.
     */
    private static final Set<String> FUNCTIONS = Set.of(
            "lower", "upper", "length", "char_length", "trim", "ltrim", "rtrim", "substring", "substr",
            "concat", "replace", "left", "right", "split_part", "starts_with", "contains", "regexp_matches",
            "round", "abs", "ceil", "ceiling", "floor", "cast", "try_cast", "coalesce", "ifnull", "nullif",
            "greatest", "least", "now", "current_date", "date_trunc", "date_part", "extract", "strftime",
            "strptime", "to_date", "to_char", "year", "month", "day", "median", "stddev", "variance",
            "string_agg", "array_agg", "list");

    private static final String OR_PRECEDENCE =
            " AND binds tighter than OR, so repeat any other condition in each alternative.";

    private static final List<Function<Refusal, @Nullable Hint>> RULES = List.of(
            OqlHabits::subquery,
            OqlHabits::join,
            OqlHabits::setOperator,
            OqlHabits::offset,
            OqlHabits::with,
            OqlHabits::tableAlias,
            OqlHabits::commaFrom,
            OqlHabits::outputAlias,
            OqlHabits::schemaQualified,
            OqlHabits::pathArrow,
            OqlHabits::top,
            OqlHabits::caseExpression,
            OqlHabits::distinctInAggregate,
            OqlHabits::distinctParentheses,
            OqlHabits::not,
            OqlHabits::function,
            OqlHabits::parentheses,
            OqlHabits::like,
            OqlHabits::in,
            OqlHabits::between,
            OqlHabits::twoProperties,
            OqlHabits::typedLiteral,
            OqlHabits::bareColumn,
            OqlHabits::doubleEquals,
            OqlHabits::isTrue,
            OqlHabits::quoting,
            OqlHabits::starInAggregate);

    /** The hint for a refusal, if it is a habit this table knows. */
    public static Optional<Hint> of(Refusal refusal) {
        for (Function<Refusal, @Nullable Hint> rule : RULES) {
            Hint hint = rule.apply(refusal);
            if (hint != null) return Optional.of(hint);
        }
        return Optional.empty();
    }

    /** The hint for a refused query: only a parse refusal carries the tokens a hint reads. */
    public static Optional<Hint> of(RuntimeException e) {
        if (e instanceof OqlParser.OqlParseException parse && parse.refusal() != null) {
            return of(parse.refusal());
        }
        return Optional.empty();
    }

    /**
     * The message a door shows: the refusal's own, then its hint. The original stays an exact
     * prefix, because tests, the docs' error table and the browser suite quote it.
     */
    public static String messageOf(RuntimeException e) {
        String message = e.getMessage() == null ? "the query does not resolve" : e.getMessage();
        return of(e).map(h -> withHint(message, h)).orElse(message);
    }

    static String withHint(String message, Hint hint) {
        boolean endsSentence = message.endsWith(".") || message.endsWith("?") || message.endsWith("!");
        return message + (endsSentence ? " " : ". ") + hint.sentence();
    }

    // ── The rules ────────────────────────────────────────────────────────────

    private static @Nullable Hint subquery(Refusal r) {
        Tok f = r.found();
        boolean selectAfterParen = f.isSymbol("(") && r.ahead(1).is("select");
        boolean match = (r.expected() == Expected.LITERAL && selectAfterParen)
                || (r.expected() == Expected.CLASS_NAME && selectAfterParen)
                || (r.expected() == Expected.DOT && is(r.previous(), "exists") && selectAfterParen)
                || (r.expected() == Expected.DOT && is(r.previous(), "not") && f.is("exists")
                        && r.ahead(1).isSymbol("("))
                || (r.expected() == Expected.OPERATOR && f.is("in")
                        && r.ahead(1).isSymbol("(") && r.ahead(2).is("select"))
                || (r.expected() == Expected.OPERATOR && f.is("not") && r.ahead(1).is("in")
                        && r.ahead(2).isSymbol("(") && r.ahead(3).is("select"));
        return match ? sql("OQL has no subqueries. Run the inner query on its own and write its answer as a "
                + "literal, or use SQL mode.") : null;
    }

    private static @Nullable Hint join(Refusal r) {
        if (r.expected() != Expected.END || r.clause() != Clause.FROM) return null;
        Tok f = r.found();
        int joinAt;
        if (f.is("join")) joinAt = 0;
        else if (isAny(f, JOIN_WORDS) && r.ahead(1).is("join")) joinAt = 1;
        else if (isAny(f, JOIN_WORDS) && r.ahead(1).is("outer") && r.ahead(2).is("join")) joinAt = 2;
        else return null;
        Tok left = r.previous();
        Tok right = r.ahead(joinAt + 1);
        String example = left != null && left.isName() && startsTable(r.back(2)) && right.isName()
                ? render(left) + " -[joinProperty]-> " + render(right)
                : "A -[joinProperty]-> B";
        return oql("OQL has no JOIN: follow a join property in FROM instead, as in FROM " + example + ".");
    }

    private static @Nullable Hint setOperator(Refusal r) {
        Tok next = r.ahead(1);
        if (r.expected() == Expected.END && isAny(r.found(), SET_OPERATORS)
                && (next.is("select") || next.is("all") || next.is("distinct"))) {
            return sql("OQL has no UNION, INTERSECT or EXCEPT; an integrated class already combines its "
                    + "sources. To combine two queries, use SQL mode.");
        }
        return null;
    }

    private static @Nullable Hint offset(Refusal r) {
        if (r.expected() != Expected.END) return null;
        Tok f = r.found();
        if (f.is("fetch") && (r.ahead(1).is("first") || r.ahead(1).is("next"))
                && r.ahead(2).kind() == TokenKind.NUMBER) {
            return oql("OQL has no FETCH: end the query with LIMIT " + r.ahead(2).text() + " instead.");
        }
        boolean offset = f.is("offset") && r.ahead(1).kind() == TokenKind.NUMBER;
        boolean mysqlLimit = r.clause() == Clause.LIMIT && f.isSymbol(",") && r.ahead(1).kind() == TokenKind.NUMBER;
        return offset || mysqlLimit
                ? oql("OQL has no OFFSET: end the query with LIMIT alone. The workbench pages through the "
                        + "result, and the run-oql operation takes an offset parameter.")
                : null;
    }

    private static @Nullable Hint with(Refusal r) {
        if (r.expected() == Expected.SELECT && r.found().is("with")
                && (r.ahead(1).is("recursive") || (r.ahead(1).isName()
                        && (r.ahead(2).is("as") || r.ahead(2).isSymbol("("))))) {
            return sql("OQL has no WITH. Write the query itself, or use SQL mode.");
        }
        return null;
    }

    /**
     * {@code FROM Paper p}. Recognized only when the word after the class is certainly an alias:
     * written after AS, or used as a qualifier earlier in the query. A word followed by a keyword
     * is not enough: {@code FROM Paper INNR JOIN} and {@code FROM Paper WHER LIMIT 10} are
     * misspelled keywords, and calling them aliases would send the person the wrong way.
     */
    private static @Nullable Hint tableAlias(Refusal r) {
        if (r.expected() != Expected.END || r.clause() != Clause.FROM) return null;
        Tok cls = r.previous();
        if (cls == null || !cls.isName() || !startsTable(r.back(2))) return null;
        Tok f = r.found();
        Tok alias;
        if (f.is("as") && r.ahead(1).isName()) {
            alias = r.ahead(1);
        } else if (f.isName() && usedAsQualifier(r.before(), f)) {
            alias = f;
        } else {
            return null;
        }
        return oql("OQL has no table aliases: write the class name " + render(cls)
                + " where the query writes " + render(alias) + ".");
    }

    private static @Nullable Hint commaFrom(Refusal r) {
        Tok prev = r.previous();
        if (r.expected() == Expected.END && r.clause() == Clause.FROM && r.found().isSymbol(",")
                && prev != null && prev.isName() && r.ahead(1).isName() && !isAny(r.ahead(1), CLAUSES)) {
            return oql("OQL has one path in FROM, not a list of classes: follow a join property from one "
                    + "class to the next, as in " + render(prev) + " -[joinProperty]-> " + render(r.ahead(1)) + ".");
        }
        return null;
    }

    /** {@code SELECT Paper.title t FROM …}: a word after a projection, before FROM or a comma. */
    private static @Nullable Hint outputAlias(Refusal r) {
        Tok f = r.found();
        if (r.expected() != Expected.END || r.clause() != Clause.SELECT || !f.isName()
                || !(r.ahead(1).is("from") || r.ahead(1).isSymbol(","))) {
            return null;
        }
        String column = column(r, 0);
        if (column != null) {
            return oql("OQL names an output column with AS, as in " + column + " AS " + render(f) + ".");
        }
        return symbol(r.previous(), ")")
                ? oql("OQL names an output column with AS: write AS " + render(f) + " after the column.")
                : null;
    }

    private static @Nullable Hint schemaQualified(Refusal r) {
        if (r.expected() != Expected.END || !r.found().isSymbol(".") || !r.ahead(1).isName()) return null;
        Tok prev = r.previous();
        if (r.clause() == Clause.SELECT && prev != null && prev.isName() && symbol(r.back(2), ".")
                && isAny(r.back(3), SCHEMAS)) {
            return oql("OQL names a class without a schema in front: write " + render(prev) + "."
                    + render(r.ahead(1)) + ", not " + render(r.back(3)) + "." + render(prev) + "."
                    + render(r.ahead(1)) + ".");
        }
        if (r.clause() == Clause.FROM && isAny(prev, SCHEMAS) && is(r.back(2), "from")) {
            return oql("OQL names a class without a schema in front: write " + render(r.ahead(1))
                    + ", not " + render(prev) + "." + render(r.ahead(1)) + ".");
        }
        return null;
    }

    private static @Nullable Hint pathArrow(Refusal r) {
        Tok f = r.found();
        Tok prev = r.previous();
        if (r.expected() == Expected.END && r.clause() == Clause.FROM && f.kind() == TokenKind.ARROW
                && prev != null && prev.isName() && r.ahead(1).isName()) {
            return oql("A path step names its join property: write " + render(prev)
                    + " -[joinProperty]-> " + render(r.ahead(1)) + ".");
        }
        Tok joinProperty = r.back(2);
        if (r.expected() == Expected.ARROW && symbol(prev, "]") && joinProperty != null && joinProperty.isName()
                && (f.isSymbol("-") || f.isSymbol(">")) && r.ahead(1).isName()) {
            return oql("A path step is written -[" + render(joinProperty) + "]-> " + render(r.ahead(1)) + ".");
        }
        return null;
    }

    private static @Nullable Hint top(Refusal r) {
        if (r.expected() == Expected.DOT && r.clause() == Clause.SELECT && is(r.previous(), "top")
                && r.found().kind() == TokenKind.NUMBER
                && (is(r.back(2), "select") || is(r.back(2), "distinct"))) {
            return oql("OQL has no TOP: end the query with LIMIT " + r.found().text() + " instead.");
        }
        return null;
    }

    private static @Nullable Hint caseExpression(Refusal r) {
        if (r.expected() == Expected.DOT && is(r.previous(), "case")
                && (r.found().is("when") || (r.found().isName() && r.ahead(1).isSymbol(".")))) {
            return sql("OQL has no CASE expressions. Use SQL mode for them.");
        }
        return null;
    }

    /** {@code COUNT(DISTINCT x)}: DISTINCT read as a class inside an aggregate's parentheses. */
    private static @Nullable Hint distinctInAggregate(Refusal r) {
        if (r.expected() == Expected.DOT && is(r.previous(), "distinct") && symbol(r.back(2), "(")
                && isAny(r.back(3), AGGREGATES)) {
            return sql("OQL has no DISTINCT inside an aggregate. To count distinct values, use SQL mode.");
        }
        return null;
    }

    /** {@code SELECT DISTINCT(Paper.title)}. */
    private static @Nullable Hint distinctParentheses(Refusal r) {
        if (r.expected() != Expected.CLASS_NAME || r.clause() != Clause.SELECT || !r.found().isSymbol("(")
                || !is(r.previous(), "distinct") || !is(r.back(2), "select")) {
            return null;
        }
        String column = r.ahead(1).isName() && r.ahead(2).isSymbol(".") && r.ahead(3).isName()
                ? render(r.ahead(1)) + "." + render(r.ahead(3))
                : null;
        return oql("DISTINCT applies to the whole row and takes no parentheses: write SELECT DISTINCT "
                + (column == null ? "and the columns." : column + "."));
    }

    /** {@code WHERE NOT Paper.year = 2020}: NOT read as a class. */
    private static @Nullable Hint not(Refusal r) {
        Tok back2 = r.back(2);
        if (r.expected() == Expected.DOT && r.clause() == Clause.WHERE && is(r.previous(), "not")
                && (is(back2, "where") || is(back2, "and") || is(back2, "or"))
                && (r.found().isName() || r.found().isSymbol("("))) {
            return oql("OQL has no NOT: write the opposite comparison instead, such as <> for = or >= for <, "
                    + "and IS NOT NULL for IS NULL.");
        }
        return null;
    }

    private static @Nullable Hint function(Refusal r) {
        Tok fn = r.previous();
        boolean wanted = r.expected() == Expected.DOT
                || (r.expected() == Expected.END && r.clause() == Clause.ORDER_BY);
        if (wanted && r.found().isSymbol("(")
                && fn != null && isAny(fn, FUNCTIONS)) {
            return sql("OQL has no function " + fn.text() + "(): a column is a property, or COUNT, SUM, AVG, "
                    + "MIN or MAX over one. For other functions, use SQL mode.");
        }
        return null;
    }

    private static @Nullable Hint parentheses(Refusal r) {
        Tok prev = r.previous();
        if (r.expected() == Expected.CLASS_NAME && r.clause() == Clause.WHERE && r.found().isSymbol("(")
                && (is(prev, "where") || is(prev, "and") || is(prev, "or"))) {
            return oql("OQL has no parentheses in WHERE. AND binds tighter than OR, so repeat a shared "
                    + "condition in each alternative: A AND (B OR C) is A AND B OR A AND C.");
        }
        return null;
    }

    private static @Nullable Hint like(Refusal r) {
        if (r.expected() != Expected.OPERATOR) return null;
        Tok f = r.found();
        String word;
        if (isAny(f, PATTERN_WORDS)) word = f.text();
        else if (f.is("not") && isAny(r.ahead(1), PATTERN_WORDS)) word = f.text() + " " + r.ahead(1).text();
        else return null;
        return sql("OQL has no " + word.toUpperCase(Locale.ROOT) + ": it compares with =, <>, <, <=, > and >=. "
                + "To match a pattern, use SQL mode.");
    }

    private static @Nullable Hint in(Refusal r) {
        if (r.expected() != Expected.OPERATOR || r.clause() != Clause.WHERE) return null;
        boolean negated = r.found().is("not") && r.ahead(1).is("in");
        if (!r.found().is("in") && !negated) return null;
        int open = negated ? 2 : 1;
        String column = column(r, 0);
        List<String> values = new ArrayList<>();
        if (r.ahead(open).isSymbol("(") && isLiteral(r.ahead(open + 1))) {
            values.add(r.ahead(open + 1).text());
            if (r.ahead(open + 2).isSymbol(",") && isLiteral(r.ahead(open + 3))) values.add(r.ahead(open + 3).text());
        }
        // The example writes two values; a person copying it must not lose the third.
        boolean more = values.size() == 2 && r.ahead(open + 4).isSymbol(",");
        String op = negated ? " <> " : " = ";
        String example = column == null || values.isEmpty() ? ""
                : ", as in " + String.join(negated ? " AND " : " OR ",
                        values.stream().map(v -> column + op + v).toList()) + (more ? ", and so on" : "");
        return negated
                ? oql("OQL has no NOT IN: write one <> comparison per value, joined by AND" + example + ".")
                : oql("OQL has no IN: write one comparison per value, joined by OR" + example + "." + OR_PRECEDENCE);
    }

    private static @Nullable Hint between(Refusal r) {
        if (r.expected() != Expected.OPERATOR || r.clause() != Clause.WHERE) return null;
        boolean negated = r.found().is("not") && r.ahead(1).is("between");
        if (!r.found().is("between") && !negated) return null;
        int at = negated ? 2 : 1;
        String column = column(r, 0);
        boolean bounds = isLiteral(r.ahead(at)) && r.ahead(at + 1).is("and") && isLiteral(r.ahead(at + 2));
        if (column == null || !bounds) {
            return negated
                    ? oql("OQL has no NOT BETWEEN: write two comparisons joined by OR." + OR_PRECEDENCE)
                    : oql("OQL has no BETWEEN: write two comparisons joined by AND.");
        }
        String low = r.ahead(at).text();
        String high = r.ahead(at + 2).text();
        return negated
                ? oql("OQL has no NOT BETWEEN: write " + column + " < " + low + " OR " + column + " > " + high
                        + "." + OR_PRECEDENCE)
                : oql("OQL has no BETWEEN: write two comparisons, as in " + column + " >= " + low + " AND "
                        + column + " <= " + high + ".");
    }

    private static @Nullable Hint twoProperties(Refusal r) {
        if (r.expected() == Expected.LITERAL && r.found().isName() && !isLiteral(r.found())
                && r.ahead(1).isSymbol(".") && r.ahead(2).isName()) {
            return sql("OQL compares a property with a literal only. To compare two properties, use SQL mode.");
        }
        return null;
    }

    private static @Nullable Hint typedLiteral(Refusal r) {
        Tok f = r.found();
        if (r.expected() == Expected.LITERAL && (f.is("date") || f.is("timestamp"))
                && r.ahead(1).kind() == TokenKind.STRING) {
            return oql("OQL has no typed literals: write the value as a plain string, " + r.ahead(1).text()
                    + ", and it converts to the column's type.");
        }
        return null;
    }

    /**
     * {@code SELECT title FROM Paper}: a name where OQL wanted the '.' of {@code Class.property}.
     * Not at the end of the text (a word being typed), not for a name the query uses as a class
     * ({@code SELECT Paper,title} is a typo for a dot) or as an output alias (HAVING on {@code n}).
     */
    private static @Nullable Hint bareColumn(Refusal r) {
        Tok name = r.previous();
        Tok f = r.found();
        if (r.expected() != Expected.DOT || name == null || !name.isName() || isAny(name, NOT_A_COLUMN)) {
            return null;
        }
        boolean aggregateArgument = f.isSymbol(")") && symbol(r.back(2), "(") && isAny(r.back(3), AGGREGATES);
        if (!(f.isSymbol(",") || f.kind() == TokenKind.OPERATOR || isAny(f, AFTER_COLUMN) || aggregateArgument)) {
            return null;
        }
        List<Tok> all = allTokens(r);
        List<String> classes = classes(all);
        if (classes.contains(name.text()) || isOutputAlias(all, name)) return null;
        // On a path the tokens cannot tell which class owns the property: naming one would guess.
        String cls = classes.size() == 1 ? classes.get(0) : "Class";
        return oql("OQL names every property with its class, as in " + cls + "." + render(name) + ".");
    }

    private static @Nullable Hint doubleEquals(Refusal r) {
        return r.expected() == Expected.KNOWN_OPERATOR && r.found().text().equals("==")
                ? oql("OQL writes equality as a single =.")
                : null;
    }

    private static @Nullable Hint isTrue(Refusal r) {
        Tok f = r.found();
        if (r.expected() == Expected.NULL && is(r.previous(), "is") && (f.is("true") || f.is("false"))) {
            return oql("IS takes only NULL in OQL: write = " + f.text().toUpperCase(Locale.ROOT) + " instead.");
        }
        return null;
    }

    private static @Nullable Hint quoting(Refusal r) {
        if (r.expected() == Expected.KNOWN_CHARACTER && r.found().text().equals("`")) {
            return oql("OQL quotes a name with double quotes, as in \"first-name\".");
        }
        boolean nameWanted = r.expected() == Expected.CLASS_NAME || r.expected() == Expected.PROPERTY_NAME;
        if (nameWanted && r.found().isSymbol("[") && r.ahead(1).kind() == TokenKind.WORD
                && r.ahead(2).isSymbol("]")) {
            return oql("OQL quotes a name with double quotes, as in \"" + r.ahead(1).text() + "\".");
        }
        return null;
    }

    /** {@code COUNT(Paper.*)}. */
    private static @Nullable Hint starInAggregate(Refusal r) {
        Tok cls = r.back(2);
        if (r.expected() == Expected.PROPERTY_NAME && r.found().isSymbol("*") && symbol(r.previous(), ".")
                && cls != null && cls.isName() && symbol(r.back(3), "(") && isAny(r.back(4), AGGREGATES)) {
            return oql("Only COUNT takes *, as COUNT(*): to aggregate a property, name one property of "
                    + render(cls) + ".");
        }
        return null;
    }

    // ── Reading tokens ───────────────────────────────────────────────────────

    private static Hint oql(String sentence) { return new Hint(sentence, false); }

    private static Hint sql(String sentence) { return new Hint(sentence, true); }

    private static boolean is(@Nullable Tok t, String word) { return t != null && t.is(word); }

    private static boolean symbol(@Nullable Tok t, String s) { return t != null && t.isSymbol(s); }

    private static boolean isAny(@Nullable Tok t, Set<String> words) {
        return t != null && t.kind() == TokenKind.WORD && words.contains(t.text().toLowerCase(Locale.ROOT));
    }

    private static boolean isLiteral(Tok t) {
        return t.kind() == TokenKind.NUMBER || t.kind() == TokenKind.STRING || t.is("true") || t.is("false");
    }

    /** A table reference starts after FROM, or after a path step's arrow. */
    private static boolean startsTable(@Nullable Tok t) {
        return is(t, "from") || (t != null && t.kind() == TokenKind.ARROW);
    }

    /** How the query wrote the name: a quoted one keeps its double quotes. */
    private static String render(Tok t) {
        return t.kind() == TokenKind.QUOTED ? "\"" + t.text().replace("\"", "\"\"") + "\"" : t.text();
    }

    /** {@code Class.property} ending {@code skip} tokens before {@code found}, as written; else null. */
    private static @Nullable String column(Refusal r, int skip) {
        Tok prop = r.back(skip + 1);
        Tok cls = r.back(skip + 3);
        return prop != null && prop.isName() && symbol(r.back(skip + 2), ".") && cls != null && cls.isName()
                ? render(cls) + "." + render(prop)
                : null;
    }

    private static List<Tok> allTokens(Refusal r) {
        List<Tok> all = new ArrayList<>(r.before());
        all.add(r.found());
        all.addAll(r.after());
        return all;
    }

    /** The names written after FROM or a path arrow: the classes the query reads. */
    private static List<String> classes(List<Tok> all) {
        List<String> out = new ArrayList<>();
        for (int k = 1; k < all.size(); k++) {
            if (all.get(k).isName() && startsTable(all.get(k - 1))) out.add(all.get(k).text());
        }
        return out;
    }

    private static boolean isOutputAlias(List<Tok> all, Tok name) {
        for (int k = 1; k < all.size(); k++) {
            if (all.get(k - 1).is("as") && all.get(k).isName() && all.get(k).text().equals(name.text())) return true;
        }
        return false;
    }

    private static boolean usedAsQualifier(List<Tok> before, Tok name) {
        for (int k = 0; k + 1 < before.size(); k++) {
            if (before.get(k).isName() && before.get(k).text().equals(name.text()) && before.get(k + 1).isSymbol(".")) {
                return true;
            }
        }
        return false;
    }
}
