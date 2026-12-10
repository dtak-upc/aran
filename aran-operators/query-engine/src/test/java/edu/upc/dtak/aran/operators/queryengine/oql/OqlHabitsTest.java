package edu.upc.dtak.aran.operators.queryengine.oql;

import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;

import java.util.Optional;
import java.util.stream.Stream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowableOfType;
import static org.junit.jupiter.params.provider.Arguments.arguments;

/**
 * Each habit has a row that names it and a row that looks like it and must get no hint: a wrong
 * hint sends a person the wrong way, which is worse than the parser's plain message.
 */
class OqlHabitsTest {

    private static final String OR_PRECEDENCE =
            " AND binds tighter than OR, so repeat any other condition in each alternative.";
    private static final String LIKE = ": it compares with =, <>, <, <=, > and >=. To match a pattern, use SQL mode.";
    private static final String SUBQUERY = "OQL has no subqueries. Run the inner query on its own and write its "
            + "answer as a literal, or use SQL mode.";
    private static final String JOIN = "OQL has no JOIN: follow a join property in FROM instead, as in "
            + "FROM Paper -[joinProperty]-> Author.";
    private static final String ALIAS = "OQL has no table aliases: write the class name Paper where the query writes p.";
    private static final String UNION = "OQL has no UNION, INTERSECT or EXCEPT; an integrated class already "
            + "combines its sources. To combine two queries, use SQL mode.";
    private static final String OFFSET = "OQL has no OFFSET: end the query with LIMIT alone. The workbench pages "
            + "through the result, and the run-oql operation takes an offset parameter.";
    private static final String SELECT = "SELECT Paper.title FROM Paper ";

    private static Optional<OqlHabits.Hint> hintFor(String oql) {
        OqlParser.OqlParseException e = catchThrowableOfType(OqlParser.OqlParseException.class,
                () -> OqlParser.parse(oql));
        assertThat(e).as("the parser refuses %s", oql).isNotNull();
        return OqlHabits.of(e);
    }

    static Stream<Arguments> habits() {
        return Stream.of(
                // The bare column, the commonest habit.
                arguments("SELECT title FROM Paper",
                        "OQL names every property with its class, as in Paper.title.", false),
                arguments(SELECT + "WHERE year > 2000", "OQL names every property with its class, as in Paper.year.", false),
                arguments("SELECT SUM(amount) FROM Paper", "OQL names every property with its class, as in Paper.amount.", false),
                arguments("SELECT title", null, false),                     // the end of the text: a word being typed
                arguments("SELECT DISTIN", null, false),                    // a keyword cut off is not a property
                arguments("SELECT Paper,title FROM Paper", null, false),    // a class: a comma typed for a dot
                arguments("SELECT Paper.venue, COUNT(*) AS n FROM Paper GROUP BY Paper.venue HAVING n > 2", null, false),
                // On a path the tokens cannot say which class owns the property, so the example does not guess.
                arguments("SELECT Paper.title FROM Paper -[hasAuthor]-> Author WHERE name = 'x'",
                        "OQL names every property with its class, as in Class.name.", false),
                // An aggregate's name without its parentheses is not a property.
                arguments("SELECT Paper.venue FROM Paper GROUP BY Paper.venue HAVING count > 1", null, false),

                arguments(SELECT + "JOIN Author ON Paper.author = Author.id", JOIN, false),
                arguments(SELECT + "LEFT OUTER JOIN Author ON Paper.author = Author.id", JOIN, false),
                arguments(SELECT + "LEFT JOIN Author ON Paper.author = Author.id", JOIN, false),
                arguments(SELECT + "LEFT", null, false),

                arguments("SELECT p.title FROM Paper p", ALIAS, false),
                arguments("SELECT Paper.title FROM Paper AS p", ALIAS, false),
                arguments("SELECT p.title FROM Paper p WHERE p.year > 2000", ALIAS, false),
                arguments("SELECT p.title FROM Paper p, Author a", ALIAS, false),
                arguments("SELECT p.title FROM Paper p JOIN Author ON p.author = Author.id", ALIAS, false),
                arguments(SELECT + "WHER Paper.year > 2000", null, false),  // a misspelled WHERE is not an alias
                arguments(SELECT + "WHER", null, false),
                // A misspelled keyword before a correctly spelled one is still a misspelled keyword.
                arguments(SELECT + "INNR JOIN Author ON Paper.a = Author.b", null, false),
                arguments(SELECT + "LEFFT JOIN Author ON Paper.a = Author.b", null, false),
                arguments(SELECT + "WHER LIMIT 10", null, false),
                arguments(SELECT + "ORDERBY LIMIT 10", null, false),
                arguments(SELECT + "ASC LIMIT 5", null, false),
                arguments("SELECT Paper.title FORM Paper", null, false),    // nor a misspelled FROM an output alias

                arguments("SELECT Paper.title t FROM Paper", "OQL names an output column with AS, as in Paper.title AS t.", false),
                arguments("SELECT COUNT(*) n FROM Paper", "OQL names an output column with AS: write AS n after the column.", false),
                arguments("SELECT Paper.title FR", null, false),

                arguments("SELECT Paper.title, Author.name FROM Paper, Author", "OQL has one path in FROM, not a list of "
                        + "classes: follow a join property from one class to the next, as in Paper -[joinProperty]-> Author.", false),
                arguments(SELECT.replace("FROM Paper ", "FROM Paper,"), null, false),
                // A stray comma before a clause is not a second class.
                arguments(SELECT.replace("FROM Paper ", "FROM Paper, ") + "WHERE Paper.year = 1", null, false),
                arguments(SELECT.replace("FROM Paper ", "FROM Paper, ") + "ORDER BY Paper.year", null, false),

                arguments(SELECT + "UNION SELECT Book.title FROM Book", UNION, true),
                arguments(SELECT + "EXCEPT SELECT Book.title FROM Book", UNION, true),
                arguments(SELECT + "UNION", null, false),

                arguments(SELECT + "LIMIT 10 OFFSET 20", OFFSET, false),
                arguments(SELECT + "LIMIT 20, 10", OFFSET, false),
                arguments(SELECT + "FETCH FIRST 10 ROWS ONLY", "OQL has no FETCH: end the query with LIMIT 10 instead.", false),
                arguments(SELECT + "LIMIT 10 OFSET 20", null, false),

                arguments(SELECT + "WHERE Paper.year = (SELECT MAX(Paper.year) FROM Paper)", SUBQUERY, true),
                arguments("SELECT t.title FROM (SELECT Paper.title FROM Paper) t", SUBQUERY, true),
                arguments(SELECT + "WHERE EXISTS (SELECT Author.name FROM Author)", SUBQUERY, true),
                arguments(SELECT + "WHERE Paper.year = (2020)", null, false),

                arguments(SELECT + "WHERE (Paper.year > 2020 OR Paper.year < 1990)", "OQL has no parentheses in WHERE. "
                        + "AND binds tighter than OR, so repeat a shared condition in each alternative: "
                        + "A AND (B OR C) is A AND B OR A AND C.", false),
                arguments(SELECT + "WHERE Paper.year > (", null, false),

                arguments(SELECT + "WHERE Paper.title LIKE '%data%'", "OQL has no LIKE" + LIKE, true),
                arguments(SELECT + "WHERE Paper.title NOT LIKE '%data%'", "OQL has no NOT LIKE" + LIKE, true),
                arguments(SELECT + "WHERE Paper.title ilike 'x'", "OQL has no ILIKE" + LIKE, true),
                arguments(SELECT + "WHERE Paper.title LIKES 'x'", null, false),

                arguments(SELECT + "WHERE Paper.year IN (2020, 2021)", "OQL has no IN: write one comparison per value, "
                        + "joined by OR, as in Paper.year = 2020 OR Paper.year = 2021." + OR_PRECEDENCE, false),
                arguments(SELECT + "WHERE Paper.venue NOT IN ('A', 'B')", "OQL has no NOT IN: write one <> comparison "
                        + "per value, joined by AND, as in Paper.venue <> 'A' AND Paper.venue <> 'B'.", false),
                // A longer list is not cut to its first two values without saying so.
                arguments(SELECT + "WHERE Paper.year IN (2020, 2021, 2022)", "OQL has no IN: write one comparison per "
                        + "value, joined by OR, as in Paper.year = 2020 OR Paper.year = 2021, and so on." + OR_PRECEDENCE, false),
                arguments(SELECT + "WHERE Paper.venue NOT IN ('A', 'B', 'C')", "OQL has no NOT IN: write one <> comparison "
                        + "per value, joined by AND, as in Paper.venue <> 'A' AND Paper.venue <> 'B', and so on.", false),
                arguments(SELECT + "WHERE Paper.year INN (2020)", null, false),
                arguments("SELECT Paper.year FROM Paper GROUP BY Paper.year HAVING Paper.year IN (2020)", null, false),

                arguments(SELECT + "WHERE Paper.year BETWEEN 2020 AND 2022",
                        "OQL has no BETWEEN: write two comparisons, as in Paper.year >= 2020 AND Paper.year <= 2022.", false),
                arguments(SELECT + "WHERE Paper.year NOT BETWEEN 2020 AND 2022",
                        "OQL has no NOT BETWEEN: write Paper.year < 2020 OR Paper.year > 2022." + OR_PRECEDENCE, false),
                arguments(SELECT + "WHERE Paper.year BETWEN 2020 AND 2022", null, false),

                arguments("SELECT LOWER(Paper.title) FROM Paper", "OQL has no function LOWER(): a column is a property, "
                        + "or COUNT, SUM, AVG, MIN or MAX over one. For other functions, use SQL mode.", true),
                arguments(SELECT + "ORDER BY round(Paper.score)", "OQL has no function round(): a column is a property, "
                        + "or COUNT, SUM, AVG, MIN or MAX over one. For other functions, use SQL mode.", true),
                arguments("SELECT Paper(title) FROM Paper", null, false),   // a typo for Paper.title, not a function

                arguments("SELECT Paper.title FROM Paper -[hasAuthor]-> Author WHERE Paper.year = Author.born",
                        "OQL compares a property with a literal only. To compare two properties, use SQL mode.", true),
                arguments(SELECT + "WHERE Paper.venue = VLDB", null, false),

                arguments(SELECT + "WHERE Paper.year == 2020", "OQL writes equality as a single =.", false),
                arguments(SELECT + "WHERE Paper.year => 2020", null, false),

                arguments(SELECT + "WHERE Paper.open IS TRUE", "IS takes only NULL in OQL: write = TRUE instead.", false),
                arguments(SELECT + "WHERE Paper.open IS NOT TRUE", null, false),

                arguments("WITH recent AS (SELECT Paper.title FROM Paper) SELECT recent.title FROM recent",
                        "OQL has no WITH. Write the query itself, or use SQL mode.", true),
                arguments("WITH Paper.title", null, false),
                arguments("SELCT Paper.title", null, false),

                arguments("SELECT TOP 10 Paper.title FROM Paper", "OQL has no TOP: end the query with LIMIT 10 instead.", false),
                arguments("SELECT Paper 10", null, false),

                arguments("SELECT CASE WHEN Paper.year > 2000 THEN 'new' END FROM Paper",
                        "OQL has no CASE expressions. Use SQL mode for them.", true),
                arguments("SELECT Case FROM Paper", null, false),

                arguments(SELECT + "WHERE Paper.published > DATE '2020-01-01'", "OQL has no typed literals: write the "
                        + "value as a plain string, '2020-01-01', and it converts to the column's type.", false),
                arguments(SELECT + "WHERE Paper.published > DATES '2020-01-01'", null, false),

                arguments("SELECT Paper.`first-name` FROM Paper", "OQL quotes a name with double quotes, as in \"first-name\".", false),
                arguments("SELECT [Paper].title FROM Paper", "OQL quotes a name with double quotes, as in \"Paper\".", false),
                arguments("SELECT Paper.title # x", null, false),

                arguments("SELECT DISTINCT(Paper.title) FROM Paper",
                        "DISTINCT applies to the whole row and takes no parentheses: write SELECT DISTINCT Paper.title.", false),
                arguments("SELECT (Paper.title) FROM Paper", null, false),

                arguments("SELECT COUNT(DISTINCT Paper.author) FROM Paper",
                        "OQL has no DISTINCT inside an aggregate. To count distinct values, use SQL mode.", true),
                arguments("SELECT COUNT(Paper title) FROM Paper", null, false),

                arguments(SELECT + "WHERE NOT Paper.year = 2020", "OQL has no NOT: write the opposite comparison instead, "
                        + "such as <> for = or >= for <, and IS NOT NULL for IS NULL.", false),
                arguments(SELECT + "WHERE Paper.year = 2020 AND NOT", null, false),

                arguments("SELECT graph.Paper.title FROM Paper",
                        "OQL names a class without a schema in front: write Paper.title, not graph.Paper.title.", false),
                arguments("SELECT Paper.title FROM graph.Paper",
                        "OQL names a class without a schema in front: write Paper, not graph.Paper.", false),
                arguments("SELECT Paper.author.name FROM Paper", null, false),

                arguments("SELECT COUNT(Paper.*) FROM Paper",
                        "Only COUNT takes *, as COUNT(*): to aggregate a property, name one property of Paper.", false),
                arguments(SELECT + "WHERE Paper.* = 1", null, false),

                arguments(SELECT + "-> Author", "A path step names its join property: write Paper -[joinProperty]-> Author.", false),
                arguments(SELECT + "-[hasAuthor]- Author", "A path step is written -[hasAuthor]-> Author.", false),
                arguments(SELECT + "-[hasAuthor]", null, false),

                // The editor's own refusal of a FROM left open: no habit, the message says it all.
                arguments("SELECT Paper.title\nFROM", null, false));
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("habits")
    @DisplayName("a refused SQL habit gets its sentence, and a near miss gets none")
    void habit(String oql, @Nullable String sentence, boolean sqlMode) {
        Optional<OqlHabits.Hint> hint = hintFor(oql);

        if (sentence == null) {
            assertThat(hint).isEmpty();
        } else {
            assertThat(hint).contains(new OqlHabits.Hint(sentence, sqlMode));
        }
    }

    static Stream<Arguments> order() {
        return Stream.of(
                // IN ( SELECT is a subquery first: one comparison per value would be no help.
                arguments(SELECT + "WHERE Paper.year IN (SELECT Author.born FROM Author)", SUBQUERY),
                // NOT EXISTS is a subquery first, not a NOT to turn into the opposite comparison.
                arguments(SELECT + "WHERE NOT EXISTS (SELECT Author.name FROM Author)", SUBQUERY));
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("order")
    @DisplayName("where two habits match one refusal, the one that comes first in the table wins")
    void order(String oql, String sentence) {
        assertThat(hintFor(oql).map(OqlHabits.Hint::sentence)).contains(sentence);
    }

    @Test
    @DisplayName("the message keeps the parser's words as an exact prefix and adds the hint as a sentence of its own")
    void messageOf() {
        OqlParser.OqlParseException like = catchThrowableOfType(OqlParser.OqlParseException.class,
                () -> OqlParser.parse(SELECT + "WHERE Paper.title LIKE 'a%'"));

        assertThat(OqlHabits.messageOf(like)).isEqualTo(
                "Expected a comparison operator at position 48, got 'LIKE'. OQL has no LIKE" + LIKE);
        assertThat(OqlHabits.withHint("Ends a sentence.", new OqlHabits.Hint("Then this.", false)))
                .isEqualTo("Ends a sentence. Then this.");

        OqlParser.OqlParseException plain = catchThrowableOfType(OqlParser.OqlParseException.class,
                () -> OqlParser.parse("SELECT Paper.title\nFROM"));
        assertThat(OqlHabits.messageOf(plain)).isEqualTo(plain.getMessage());
        assertThat(OqlHabits.messageOf(new IllegalStateException("a planner refusal")))
                .isEqualTo("a planner refusal");
    }
}
