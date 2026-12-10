package edu.upc.dtak.aran.operators.queryengine.oql;

import edu.upc.dtak.aran.core.util.Names;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.function.Supplier;

/**
 * Hand-written lexer + recursive-descent parser for OQL (Aran Query Language).
 *
 * <pre>
 *   query    := SELECT [DISTINCT] projList [FROM pathExpr] [WHERE conj]
 *               [GROUP BY groupList] [HAVING havingConj] [ORDER BY orderList] [LIMIT int]
 *
 *   projList := projItem (',' projItem)*
 *   projItem := '*'
 *             | ClassName '.' ('*' | ident) [AS ident]
 *             | COUNT '(' '*' ')' [AS ident]
 *             | aggFn '(' ClassName '.' ident ')' [AS ident]
 *   aggFn    := COUNT | SUM | AVG | MIN | MAX
 *
 *   pathExpr := ClassName ('-[' ident ']-&gt;' ClassName)*
 *
 *   conj     := andGroup ('OR' andGroup)*
 *   andGroup := filter ('AND' filter)*
 *   filter   := ClassName '.' ident (OP literal | 'IS' ['NOT'] 'NULL')
 *
 *   groupList    := ClassName '.' ident (',' ClassName '.' ident)*
 *   orderList    := orderItem (',' orderItem)*
 *   orderItem    := (ClassName '.' ident | ident) [ASC | DESC]
 *   havingConj   := havingPred ('AND' havingPred)*
 *   havingPred   := COUNT '(' '*' ')' OP literal
 *                 | aggFn '(' ClassName '.' ident ')' OP literal
 *                 | ClassName '.' ident OP literal
 *
 *   ident / ClassName := word | '"' chars '"'      ("" inside the quotes is one ")
 * </pre>
 *
 * <p><b>Keywords are contextual.</b> A word is a keyword only where the grammar expects one, so a
 * class called {@code Order} or a property called {@code count} is written bare like any other
 * name. Every class and property position is fixed by the grammar, so two lookaheads settle the
 * only places a word could be read two ways: an aggregate is its function name <em>followed by
 * {@code (}</em> ({@code count.x} is a class), and {@code DISTINCT} is the keyword unless a
 * {@code .} follows it. Classifying keywords in the lexer, as this parser once did, made every
 * such name unreachable (S6-1). A double-quoted identifier is never a keyword, and is how a name
 * outside the bare alphabet is written — the {@code first-name}, {@code price.usd} and
 * {@code 2024_total} that bootstrap mints from real headers (S6-2). Double quotes are free for
 * this because string literals are single-quoted.
 */
@NullMarked
public final class OqlParser {

    /**
     * A query the grammar does not accept.
     *
     * <p>{@link #position()} is the character offset (into the string handed to {@link #parse})
     * of the token the error is about — the same number the message spells as "at position n"
     * where it spells one (W-B2). It is a field so a client can move a caret or draw a squiggle
     * without scraping the message; the message itself is a contract of its own (the docs' error
     * table and the e2e suite quote it) and is never reworded to carry this. Null only when there
     * is nothing to point at — an empty query.
     */
    public static final class OqlParseException extends RuntimeException {
        private static final long serialVersionUID = 1L;
        private final @Nullable Integer position;
        // Transient: the refusal is read where the exception is caught, in the same request, and
        // its token lists are not worth making serializable.
        private final transient @Nullable Refusal refusal;

        public OqlParseException(String message) {
            super(message);
            this.position = null;
            this.refusal = null;
        }

        public OqlParseException(String message, int position) {
            this(message, position, null);
        }

        public OqlParseException(String message, int position, @Nullable Refusal refusal) {
            super(message);
            this.position = position;
            this.refusal = refusal;
        }

        public @Nullable Integer position() { return position; }

        /** What the grammar wanted and the tokens around what it got; null for an empty query. */
        public @Nullable Refusal refusal() { return refusal; }
    }

    /**
     * A refusal as data, so {@link OqlHabits} can name a habit from another query language from
     * the tokens alone, without reading the message back or lexing the text a second time.
     *
     * @param expected what the grammar wanted where it stopped
     * @param before   every token before {@code found}, in order
     * @param found    the token the grammar refused; for a lexer refusal, the character
     * @param after    every token after {@code found}, ending with the end of the query; empty
     *                 when {@code found} is the end, or after a lexer refusal (nothing was lexed)
     * @param clause   the clause being parsed; null for a lexer refusal
     */
    public record Refusal(Expected expected, List<Tok> before, Tok found, List<Tok> after,
                          @Nullable Clause clause) {
        public Refusal {
            before = List.copyOf(before);
            after = List.copyOf(after);
        }

        /** The token just before {@code found}, or null at the start of the query. */
        public @Nullable Tok previous() { return back(1); }

        /** The token {@code n} places before {@code found} (1 is the previous one), or null. */
        public @Nullable Tok back(int n) {
            return n <= before.size() ? before.get(before.size() - n) : null;
        }

        /** The token {@code n} places after {@code found} (1 is the next one); the end past the last. */
        public Tok ahead(int n) {
            return n <= after.size() ? after.get(n - 1) : new Tok(TokenKind.END, "");
        }
    }

    /** A token as a refusal shows it; {@code text} is a quoted name without its quotes. */
    public record Tok(TokenKind kind, String text) {
        /** Whether this is the bare word {@code word}, in any case; a quoted name never is. */
        public boolean is(String word) {
            return kind == TokenKind.WORD && text.equalsIgnoreCase(word);
        }

        /** Whether this is the punctuation or operator {@code symbol}. */
        public boolean isSymbol(String symbol) {
            return (kind == TokenKind.PUNCTUATION || kind == TokenKind.OPERATOR
                    || kind == TokenKind.ARROW) && text.equals(symbol);
        }

        public boolean isName() { return kind == TokenKind.WORD || kind == TokenKind.QUOTED; }
    }

    public enum TokenKind { WORD, QUOTED, NUMBER, STRING, OPERATOR, PUNCTUATION, ARROW, END, CHARACTER }

    /** What the grammar wanted where it refused. */
    public enum Expected {
        SELECT, PROJECTION, CLASS_NAME, PROPERTY_NAME, JOIN_PROPERTY_NAME, ALIAS_NAME, ORDER_KEY,
        DOT, PUNCTUATION, ARROW, OPERATOR, KNOWN_OPERATOR, LITERAL, NULL, BY, NUMBER, INTEGER,
        COUNT_ARGUMENT, AGGREGATE, END, CLOSED_QUOTE, KNOWN_CHARACTER
    }

    public enum Clause { SELECT, FROM, WHERE, GROUP_BY, HAVING, ORDER_BY, LIMIT }

    private enum Kind {
        WORD, QUOTED, NUMBER, STRING, OP, DOT, COMMA, STAR,
        LBRACKET, RBRACKET, LPAREN, RPAREN, DASH, ARROW, EOF
    }

    private record Token(Kind kind, String text, int pos) {}

    private static final Set<String> AGGREGATES = Set.of("count", "sum", "avg", "min", "max");

    private final List<Token> tokens;
    private int i = 0;
    private Clause clause = Clause.SELECT;

    private OqlParser(String src) { this.tokens = lex(src); }

    public static OqlQuery parse(String oql) {
        if (oql == null || oql.isBlank()) throw new OqlParseException("OQL query is empty.");
        return new OqlParser(oql).parseQuery();
    }

    // ── Lexer ─────────────────────────────────────────────────────────────────

    private static List<Token> lex(String s) {
        List<Token> out = new ArrayList<>();
        int p = 0, n = s.length();
        while (p < n) {
            char c = s.charAt(p);
            if (Character.isWhitespace(c)) { p++; continue; }
            if (c == ';')  { p++; continue; }
            if (c == ',')  { out.add(new Token(Kind.COMMA,    ",", p++)); continue; }
            if (c == '.')  { out.add(new Token(Kind.DOT,      ".", p++)); continue; }
            if (c == '*')  { out.add(new Token(Kind.STAR,     "*", p++)); continue; }
            if (c == '(')  { out.add(new Token(Kind.LPAREN,   "(", p++)); continue; }
            if (c == ')')  { out.add(new Token(Kind.RPAREN,   ")", p++)); continue; }
            if (c == '[')  { out.add(new Token(Kind.LBRACKET, "[", p++)); continue; }
            if (c == ']')  { out.add(new Token(Kind.RBRACKET, "]", p++)); continue; }
            if (c == '\'') {
                int start = p++;
                StringBuilder sb = new StringBuilder("'");
                while (p < n) {
                    char d = s.charAt(p);
                    if (d == '\'') {
                        if (p + 1 < n && s.charAt(p + 1) == '\'') { sb.append("''"); p += 2; continue; }
                        sb.append('\''); p++;
                        out.add(new Token(Kind.STRING, sb.toString(), start));
                        break;
                    }
                    sb.append(d); p++;
                    if (p >= n) throw lexError("Unterminated string at position " + start, start,
                            out, "'", Expected.CLOSED_QUOTE);
                }
                continue;
            }
            if (c == '"') {
                int start = p++;
                StringBuilder sb = new StringBuilder();
                boolean closed = false;
                while (p < n) {
                    char d = s.charAt(p);
                    if (d == '"') {
                        if (p + 1 < n && s.charAt(p + 1) == '"') { sb.append('"'); p += 2; continue; }
                        p++;
                        closed = true;
                        break;
                    }
                    sb.append(d); p++;
                }
                if (!closed) throw lexError("Unterminated quoted identifier at position " + start, start,
                        out, "\"", Expected.CLOSED_QUOTE);
                if (sb.isEmpty()) throw lexError("Empty quoted identifier at position " + start, start,
                        out, "\"\"", Expected.CLASS_NAME);
                out.add(new Token(Kind.QUOTED, sb.toString(), start));
                continue;
            }
            if (c == '-') {
                if (p + 1 < n && s.charAt(p + 1) == '>') {
                    out.add(new Token(Kind.ARROW, "->", p)); p += 2;
                } else if (p + 1 < n && Character.isDigit(s.charAt(p + 1))
                        && !out.isEmpty() && out.get(out.size() - 1).kind() == Kind.OP) {
                    int start = p++;
                    StringBuilder sb = new StringBuilder("-");
                    while (p < n && (Character.isDigit(s.charAt(p)) || s.charAt(p) == '.')) sb.append(s.charAt(p++));
                    out.add(new Token(Kind.NUMBER, sb.toString(), start));
                } else {
                    out.add(new Token(Kind.DASH, "-", p++));
                }
                continue;
            }
            if (c == '<' || c == '>' || c == '!' || c == '=') {
                int start = p;
                StringBuilder sb = new StringBuilder();
                sb.append(c); p++;
                if (p < n && (s.charAt(p) == '=' || s.charAt(p) == '>')) { sb.append(s.charAt(p++)); }
                out.add(new Token(Kind.OP, sb.toString(), start));
                continue;
            }
            if (Character.isDigit(c)) {
                int start = p;
                StringBuilder sb = new StringBuilder();
                while (p < n && (Character.isDigit(s.charAt(p)) || s.charAt(p) == '.')) sb.append(s.charAt(p++));
                out.add(new Token(Kind.NUMBER, sb.toString(), start));
                continue;
            }
            if (Character.isLetter(c) || c == '_') {
                int start = p;
                StringBuilder sb = new StringBuilder();
                while (p < n && (Character.isLetterOrDigit(s.charAt(p)) || s.charAt(p) == '_')) sb.append(s.charAt(p++));
                out.add(new Token(Kind.WORD, sb.toString(), start));
                continue;
            }
            throw lexError("Unexpected character '" + c + "' at position " + p, p,
                    out, String.valueOf(c), Expected.KNOWN_CHARACTER);
        }
        out.add(new Token(Kind.EOF, "", s.length()));
        return out;
    }

    private static OqlParseException lexError(String message, int position, List<Token> lexed,
                                              String found, Expected expected) {
        return new OqlParseException(message, position, new Refusal(expected,
                lexed.stream().map(OqlParser::tok).toList(), new Tok(TokenKind.CHARACTER, found),
                List.of(), null));
    }

    private static Tok tok(Token t) {
        TokenKind kind = switch (t.kind()) {
            case WORD -> TokenKind.WORD;
            case QUOTED -> TokenKind.QUOTED;
            case NUMBER -> TokenKind.NUMBER;
            case STRING -> TokenKind.STRING;
            case OP -> TokenKind.OPERATOR;
            case ARROW -> TokenKind.ARROW;
            case EOF -> TokenKind.END;
            default -> TokenKind.PUNCTUATION;
        };
        return new Tok(kind, t.text());
    }

    /** The parser's refusal at {@code at}, a token of this query, with the message it always had. */
    private OqlParseException refuse(String message, Token at, Expected expected) {
        int k = 0;
        while (k < tokens.size() - 1 && tokens.get(k) != at) k++;
        List<Tok> before = tokens.subList(0, k).stream().map(OqlParser::tok).toList();
        List<Tok> after = tokens.subList(k + 1, tokens.size()).stream().map(OqlParser::tok).toList();
        return new OqlParseException(message, at.pos(), new Refusal(expected, before, tok(at), after, clause));
    }

    // ── Parser ────────────────────────────────────────────────────────────────

    private OqlQuery parseQuery() {
        expectKeyword("select");
        boolean distinct = false;
        // `SELECT Distinct.x` projects from a class called Distinct.
        if (peekKeyword("distinct") && peekAt(1).kind() != Kind.DOT) { consume(); distinct = true; }
        List<OqlQuery.Projection> select = parseProjList();

        List<OqlQuery.PathStep> path = new ArrayList<>();
        @Nullable String explicitFrom = null;
        if (peekKeyword("from")) {
            consume();
            clause = Clause.FROM;
            String src = expectName("a class name", Expected.CLASS_NAME);
            explicitFrom = src;
            String current = src;
            while (peek().kind() == Kind.DASH) {
                consume();
                expect(Kind.LBRACKET);
                String joinProp = expectName("a join-property name", Expected.JOIN_PROPERTY_NAME);
                expect(Kind.RBRACKET);
                expect(Kind.ARROW);
                String tgt = expectName("a class name", Expected.CLASS_NAME);
                path.add(new OqlQuery.PathStep(current, joinProp, tgt));
                current = tgt;
            }
        }

        List<OqlQuery.Filter> where = new ArrayList<>();
        if (peekKeyword("where")) { consume(); clause = Clause.WHERE; where = parseConj(); }

        List<OqlQuery.GroupKey> groupBy = new ArrayList<>();
        if (peekKeyword("group")) {
            consume();
            clause = Clause.GROUP_BY;
            if (!peekKeyword("by")) throw refuse("Expected BY after GROUP", peek(), Expected.BY);
            consume();
            groupBy = parseGroupList();
        }

        List<OqlQuery.HavingPredicate> having = new ArrayList<>();
        if (peekKeyword("having")) { consume(); clause = Clause.HAVING; having = parseHavingConj(); }

        List<OqlQuery.OrderKey> orderBy = new ArrayList<>();
        if (peekKeyword("order")) {
            consume();
            clause = Clause.ORDER_BY;
            if (!peekKeyword("by")) throw refuse("Expected BY after ORDER", peek(), Expected.BY);
            consume();
            orderBy = parseOrderList();
        }

        @Nullable Integer limit = null;
        if (peekKeyword("limit")) {
            consume();
            clause = Clause.LIMIT;
            Token t = expect(Kind.NUMBER);
            try { limit = Integer.parseInt(t.text()); }
            catch (NumberFormatException e) {
                throw refuse("LIMIT must be an integer, got '" + t.text() + "'", t, Expected.INTEGER);
            }
        }

        expect(Kind.EOF);
        return new OqlQuery(distinct, select, path, explicitFrom, where, groupBy, having, orderBy, limit);
    }

    // ── SELECT ────────────────────────────────────────────────────────────────

    private List<OqlQuery.Projection> parseProjList() {
        return commaList(this::parseProjItem);
    }

    private OqlQuery.Projection parseProjItem() {
        if (atAggregate()) {
            return parseAggProjection();
        }
        // Bare star: SELECT * — expands to all columns of all FROM classes
        if (peek().kind() == Kind.STAR) {
            consume();
            return OqlQuery.Projection.globalStar();
        }
        // A class may be called `from`, but only `from.x` projects it. Without this, an empty or
        // comma-trailed SELECT list reads FROM as a class and the error points past the real gap.
        if (peekKeyword("from") && peekAt(1).kind() != Kind.DOT) {
            throw refuse("Expected a projection at position " + peek().pos()
                    + ", got " + describe(peek()) + ": the SELECT list is empty or ends in a comma",
                    peek(), Expected.PROJECTION);
        }
        String className = expectName("a class name", Expected.CLASS_NAME);
        expect(Kind.DOT);
        if (peek().kind() == Kind.STAR) { consume(); return OqlQuery.Projection.star(className); }
        String property = expectName("a property name", Expected.PROPERTY_NAME);
        return OqlQuery.Projection.of(className, property, optionalAlias());
    }

    private OqlQuery.Projection parseAggProjection() {
        AggCall call = parseAggCall();
        Qualified arg = call.arg();
        if (arg == null) return OqlQuery.Projection.countStar(optionalAlias());
        return OqlQuery.Projection.agg(call.fn(), arg.cls(), arg.prop(), optionalAlias());
    }

    /** {@code arg} is null for {@code COUNT(*)}, whose function is then {@code COUNT_STAR}. */
    private record AggCall(OqlQuery.AggFn fn, @Nullable Qualified arg) {}

    /**
     * {@code aggFn '(' ('*' | ClassName '.' ident) ')'}, for SELECT and HAVING alike. Only
     * {@code COUNT} takes a star, in both: reading {@code SUM(*)} as {@code COUNT(*)} would
     * filter or project a row count the query never asked for.
     */
    private AggCall parseAggCall() {
        Token fnToken = peek();
        OqlQuery.AggFn fn = consumeAggFn();
        expect(Kind.LPAREN);
        if (peek().kind() == Kind.STAR) {
            if (fn != OqlQuery.AggFn.COUNT) {
                throw refuse("Only COUNT(*) is allowed; " + fn.display() + "(*) is not valid",
                        fnToken, Expected.COUNT_ARGUMENT);
            }
            consume();
            expect(Kind.RPAREN);
            return new AggCall(OqlQuery.AggFn.COUNT_STAR, null);
        }
        Qualified arg = expectQualified();
        expect(Kind.RPAREN);
        return new AggCall(fn, arg);
    }

    // ── ORDER BY ──────────────────────────────────────────────────────────────

    private List<OqlQuery.OrderKey> parseOrderList() {
        return commaList(this::parseOrderKey);
    }

    /**
     * Parses {@code ClassName '.' ident} or a bare {@code ident}, each with an optional
     * ASC/DESC. The bare form is how an aggregate's output is ordered: {@code COUNT(*) AS n}
     * projects a column called {@code n} that belongs to no class, so there is nothing to
     * qualify it with.
     */
    private OqlQuery.OrderKey parseOrderKey() {
        String first = expectName("a class name or an output alias", Expected.ORDER_KEY);
        @Nullable String className = null;
        String property = first;
        if (peek().kind() == Kind.DOT) {
            consume();
            className = first;
            property = expectName("a property name", Expected.PROPERTY_NAME);
        }
        boolean desc = false;
        if (peekKeyword("desc")) { consume(); desc = true; }
        else if (peekKeyword("asc")) { consume(); }
        return new OqlQuery.OrderKey(className, property, desc);
    }

    // ── WHERE ─────────────────────────────────────────────────────────────────

    /**
     * Parses: andGroup ('OR' andGroup)*
     * Precedence: AND binds tighter than OR, matching standard SQL.
     * Filters that open a new OR group have {@code or=true}.
     */
    private List<OqlQuery.Filter> parseConj() {
        List<OqlQuery.Filter> list = new ArrayList<>();
        parseAndGroup(list, false);
        while (peekKeyword("or")) { consume(); parseAndGroup(list, true); }
        return list;
    }

    /** Parses: filter ('AND' filter)* and appends into list. */
    private void parseAndGroup(List<OqlQuery.Filter> list, boolean firstOr) {
        list.add(parseFilter(firstOr));
        while (peekKeyword("and")) { consume(); list.add(parseFilter(false)); }
    }

    private OqlQuery.Filter parseFilter(boolean or) {
        Qualified column = expectQualified();
        if (peekKeyword("is")) {
            consume();
            boolean notNull = false;
            if (peekKeyword("not")) { consume(); notNull = true; }
            if (!peekKeyword("null"))
                throw refuse("Expected NULL after IS" + (notNull ? " NOT" : "")
                        + " at position " + peek().pos(), peek(), Expected.NULL);
            consume();
            return new OqlQuery.Filter(column.cls(), column.prop(),
                    notNull ? OqlQuery.Op.IS_NOT_NULL : OqlQuery.Op.IS_NULL, "", or);
        }
        Token op  = expect(Kind.OP);
        Token lit = parseComparand(op, true);
        return new OqlQuery.Filter(column.cls(), column.prop(), toOp(op), lit.text(), or);
    }

    // ── GROUP BY ──────────────────────────────────────────────────────────────

    private List<OqlQuery.GroupKey> parseGroupList() {
        return commaList(this::parseGroupKey);
    }

    private OqlQuery.GroupKey parseGroupKey() {
        Qualified column = expectQualified();
        return new OqlQuery.GroupKey(column.cls(), column.prop());
    }

    // ── HAVING ────────────────────────────────────────────────────────────────

    private List<OqlQuery.HavingPredicate> parseHavingConj() {
        List<OqlQuery.HavingPredicate> list = new ArrayList<>();
        list.add(parseHavingPredicate());
        while (peekKeyword("and")) { consume(); list.add(parseHavingPredicate()); }
        return list;
    }

    private OqlQuery.HavingPredicate parseHavingPredicate() {
        if (atAggregate()) {
            AggCall call = parseAggCall();
            Token op  = expect(Kind.OP);
            Token lit = parseComparand(op, false);
            Qualified arg = call.arg();
            if (arg == null) {
                return OqlQuery.HavingPredicate.onAggregate(call.fn(), null, null, toOp(op), lit.text());
            }
            return OqlQuery.HavingPredicate.onAggregate(call.fn(), arg.cls(), arg.prop(), toOp(op), lit.text());
        }
        Qualified column = expectQualified();
        Token op   = expect(Kind.OP);
        Token lit  = parseComparand(op, false);
        return OqlQuery.HavingPredicate.onProperty(column.cls(), column.prop(), toOp(op), lit.text());
    }

    // ── Helpers ───────────────────────────────────────────────────────────────

    /**
     * The literal on the right of a comparison — refusing {@code NULL}.
     *
     * <p>{@code x = NULL} is unknown for every row, so it filters everything out; it used to
     * parse and lower to {@code = CAST(NULL AS VARCHAR)}, which returned an empty result with no
     * hint why. The two tests that do mean something are spelled {@code IS [NOT] NULL}, which
     * {@code WHERE} has and {@code HAVING} does not.
     */
    private Token parseComparand(Token op, boolean where) {
        Token t = peek();
        if (isKeyword(t, "null")) {
            String hint = !where
                    ? "HAVING has no null test"
                    : switch (op.text()) {
                        case "=" -> "write IS NULL instead";
                        case "<>", "!=" -> "write IS NOT NULL instead";
                        default -> "test for a missing value with IS NULL or IS NOT NULL";
                    };
            throw refuse("'" + op.text() + " NULL' at position " + op.pos()
                    + " is never true — a comparison with NULL is unknown for every row; "
                    + hint + ".", op, Expected.LITERAL);
        }
        return parseLiteral();
    }

    private Token parseLiteral() {
        Token t = peek();
        if (t.kind() == Kind.STRING || t.kind() == Kind.NUMBER) { consume(); return t; }
        if (isKeyword(t, "true") || isKeyword(t, "false")) {
            consume();
            return new Token(t.kind(), t.text().toUpperCase(Locale.ROOT), t.pos());
        }
        if (t.kind() == Kind.QUOTED) {
            throw refuse("Expected literal at position " + t.pos() + ", got the quoted"
                    + " identifier \"" + t.text() + "\" — string literals take single quotes: '"
                    + Names.sqlLiteral(t.text()) + "'", t, Expected.LITERAL);
        }
        throw refuse("Expected literal at position " + t.pos() + ", got '" + t.text() + "'",
                t, Expected.LITERAL);
    }

    private OqlQuery.Op toOp(Token t) {
        return switch (t.text()) {
            case "="       -> OqlQuery.Op.EQ;
            case "<>", "!="-> OqlQuery.Op.NE;
            case "<"       -> OqlQuery.Op.LT;
            case "<="      -> OqlQuery.Op.LE;
            case ">"       -> OqlQuery.Op.GT;
            case ">="      -> OqlQuery.Op.GE;
            default -> throw refuse(
                    "Unknown operator '" + t.text() + "' at position " + t.pos(), t, Expected.KNOWN_OPERATOR);
        };
    }

    /** An aggregate is its function name followed by {@code (}; {@code count.x} is a class. */
    private boolean atAggregate() {
        Token t = peek();
        return t.kind() == Kind.WORD
                && AGGREGATES.contains(t.text().toLowerCase(Locale.ROOT))
                && peekAt(1).kind() == Kind.LPAREN;
    }

    private OqlQuery.AggFn consumeAggFn() {
        Token t = consume();
        return switch (t.text().toUpperCase(Locale.ROOT)) {
            case "COUNT" -> OqlQuery.AggFn.COUNT;
            case "SUM"   -> OqlQuery.AggFn.SUM;
            case "AVG"   -> OqlQuery.AggFn.AVG;
            case "MIN"   -> OqlQuery.AggFn.MIN;
            case "MAX"   -> OqlQuery.AggFn.MAX;
            default -> throw refuse("Unknown aggregate function '" + t.text() + "'", t, Expected.AGGREGATE);
        };
    }

    private Token peek()    { return tokens.get(i); }
    private Token peekAt(int ahead) { return tokens.get(Math.min(i + ahead, tokens.size() - 1)); }
    private Token consume() { return tokens.get(i++); }

    /** A quoted word is a name, never a keyword — that is what quoting is for. */
    private static boolean isKeyword(Token t, String kw) {
        return t.kind() == Kind.WORD && t.text().equalsIgnoreCase(kw);
    }

    private boolean peekKeyword(String kw) {
        return isKeyword(peek(), kw);
    }

    private <T> List<T> commaList(Supplier<T> item) {
        List<T> list = new ArrayList<>();
        list.add(item.get());
        while (peek().kind() == Kind.COMMA) { consume(); list.add(item.get()); }
        return list;
    }

    private record Qualified(String cls, String prop) {}

    private Qualified expectQualified() {
        String cls = expectName("a class name", Expected.CLASS_NAME);
        expect(Kind.DOT);
        return new Qualified(cls, expectName("a property name", Expected.PROPERTY_NAME));
    }

    private @Nullable String optionalAlias() {
        if (!peekKeyword("as")) return null;
        consume();
        return expectName("an alias name", Expected.ALIAS_NAME);
    }

    /** A class, property, join-property or alias name: any word, keyword-spelled or not, or a quoted identifier. */
    private String expectName(String what, Expected expected) {
        Token t = consume();
        if (t.kind() != Kind.WORD && t.kind() != Kind.QUOTED)
            throw refuse("Expected " + what + " at position " + t.pos()
                    + ", got " + describe(t), t, expected);
        return t.text();
    }

    private void expectKeyword(String kw) {
        Token t = consume();
        if (!isKeyword(t, kw))
            throw refuse("Expected '" + kw.toUpperCase(Locale.ROOT)
                    + "' at position " + t.pos() + ", got " + describe(t), t, Expected.SELECT);
    }

    private Token expect(Kind kind) {
        Token t = consume();
        if (t.kind() != kind)
            throw refuse("Expected " + describe(kind) + " at position " + t.pos()
                    + ", got " + describe(t), t, expectedOf(kind));
        return t;
    }

    private static String describe(Token t) {
        return switch (t.kind()) {
            case EOF -> "the end of the query";
            case QUOTED -> "\"" + t.text().replace("\"", "\"\"") + "\"";
            default -> "'" + t.text() + "'";
        };
    }

    private static Expected expectedOf(Kind kind) {
        return switch (kind) {
            case DOT -> Expected.DOT;
            case OP -> Expected.OPERATOR;
            case ARROW -> Expected.ARROW;
            case NUMBER -> Expected.NUMBER;
            case EOF -> Expected.END;
            default -> Expected.PUNCTUATION;
        };
    }

    private static String describe(Kind kind) {
        return switch (kind) {
            case DOT -> "'.'";
            case COMMA -> "','";
            case STAR -> "'*'";
            case LBRACKET -> "'['";
            case RBRACKET -> "']'";
            case LPAREN -> "'('";
            case RPAREN -> "')'";
            case ARROW -> "'->'";
            case OP -> "a comparison operator";
            case NUMBER -> "a number";
            case EOF -> "the end of the query";
            default -> kind.name();
        };
    }
}
