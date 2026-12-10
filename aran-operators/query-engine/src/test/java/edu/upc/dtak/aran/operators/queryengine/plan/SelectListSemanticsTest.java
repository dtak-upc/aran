package edu.upc.dtak.aran.operators.queryengine.plan;

import edu.upc.dtak.aran.operators.queryengine.DuckDbExecutor;
import edu.upc.dtak.aran.operators.queryengine.MappingCatalog;
import edu.upc.dtak.aran.operators.queryengine.oql.OqlParser;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * The result of a query is what its SELECT list and ORDER BY say, checked on rows.
 *
 * <p>Two defects lived here. ORDER BY resolved a key to an output <em>name</em>, so with two
 * columns called {@code name} a sort by the second sorted by the first, and under a LIMIT returned
 * the wrong rows. And a grouped query answered {@code [group keys…, aggregates…]} with each key
 * under its full property IRI, whatever the SELECT list asked for.
 *
 * <p>The fixture makes a wrong sort visible: the two {@code name} columns run in opposite orders.
 */
class SelectListSemanticsTest {

    private static final String NS = "http://x/integration/";
    private static final String PAPER = NS + "Paper";
    private static final String AUTHOR = NS + "Author";
    private static final String P_NAME = NS + "paper/name";
    private static final String P_YEAR = NS + "paper/year";
    private static final String P_VENUE = NS + "venue";
    private static final String P_AUTHOR = NS + "author_id";
    private static final String A_NAME = NS + "author/name";
    private static final String A_ID = NS + "id";
    private static final String WROTE = NS + "writtenBy";

    private static Path papers;
    private static Path authors;

    @BeforeAll
    static void writeSnapshots() throws Exception {
        papers = Files.createTempFile("aran-select-papers", ".json");
        Files.writeString(papers, "["
                + "{\"name\":\"p1\",\"year\":\"2001\",\"venue\":\"VLDB\",\"author_id\":\"a1\"},"
                + "{\"name\":\"p2\",\"year\":\"2002\",\"venue\":\"VLDB\",\"author_id\":\"a2\"},"
                + "{\"name\":\"p3\",\"year\":\"2003\",\"venue\":\"SIGMOD\",\"author_id\":\"a3\"}]");
        authors = Files.createTempFile("aran-select-authors", ".json");
        Files.writeString(authors, "["
                + "{\"id\":\"a1\",\"name\":\"zoe\"},"
                + "{\"id\":\"a2\",\"name\":\"yan\"},"
                + "{\"id\":\"a3\",\"name\":\"xia\"}]");
    }

    private static MappingCatalog catalog() {
        var paper = new MappingCatalog.IntegratedClass(PAPER, List.of(
                new MappingCatalog.SourceView("papers", "SELECT * FROM ${SNAPSHOT}",
                        Map.of(P_NAME, "name", P_YEAR, "year", P_VENUE, "venue", P_AUTHOR, "author_id"),
                        3L)));
        var author = new MappingCatalog.IntegratedClass(AUTHOR, List.of(
                new MappingCatalog.SourceView("authors", "SELECT * FROM ${SNAPSHOT}",
                        Map.of(A_ID, "id", A_NAME, "name"), 3L)));
        var join = new MappingCatalog.JoinProperty(WROTE, PAPER, AUTHOR, P_AUTHOR, A_ID);
        return new MappingCatalog(Map.of(PAPER, paper, AUTHOR, author), List.of(join), List.of(), "v1");
    }

    private static DuckDbExecutor.QueryResult run(String oql) throws Exception {
        MappingCatalog catalog = catalog();
        String sql = PlanExecutor.toSqlFromOptimized(PlanExecutor.optimize(
                new OqlPlanner(catalog, Map.of()).lower(OqlParser.parse(oql))));
        try (DuckDbExecutor exec = new DuckDbExecutor(catalog,
                ds -> "read_json_auto('" + ("papers".equals(ds) ? papers : authors) + "')", Map.of())) {
            exec.prepare();
            return exec.run(sql);
        }
    }

    private static OqlPlanner lowered(String oql) {
        OqlPlanner planner = new OqlPlanner(catalog(), Map.of());
        planner.lower(OqlParser.parse(oql));
        return planner;
    }

    // ── ORDER BY names a column, not a name ───────────────────────────────────

    @Test
    @DisplayName("ORDER BY the second of two same-named columns sorts by that column")
    void orderByTheSecondSameNamedColumn() throws Exception {
        DuckDbExecutor.QueryResult result = run("SELECT Paper.name, Author.name "
                + "FROM Paper -[writtenBy]-> Author ORDER BY Author.name LIMIT 1");

        // Sorted by Paper.name the first row would be (p1, zoe).
        assertThat(result.rows()).containsExactly(List.of("p3", "xia"));
        // The documented names of two columns that share a local name.
        assertThat(result.headers()).containsExactly("name", "name0");
    }

    @Test
    @DisplayName("ORDER BY the first of two same-named columns still sorts by the first")
    void orderByTheFirstSameNamedColumn() throws Exception {
        DuckDbExecutor.QueryResult result = run("SELECT Paper.name, Author.name "
                + "FROM Paper -[writtenBy]-> Author ORDER BY Paper.name DESC LIMIT 1");

        assertThat(result.rows()).containsExactly(List.of("p3", "xia"));
    }

    @Test
    @DisplayName("ORDER BY a renamed column, by its class and property")
    void orderByARenamedColumn() throws Exception {
        DuckDbExecutor.QueryResult result = run("SELECT Paper.name AS paper, Author.name AS author "
                + "FROM Paper -[writtenBy]-> Author ORDER BY Author.name LIMIT 1");

        assertThat(result.headers()).containsExactly("paper", "author");
        assertThat(result.rows()).containsExactly(List.of("p3", "xia"));
    }

    @Test
    @DisplayName("ORDER BY a column the query does not project is refused, not bound to a namesake")
    void orderByAnUnprojectedColumnIsRefused() {
        // Paper.name is not projected; Author.name is. The key used to bind to Author.name.
        assertThatThrownBy(() -> lowered("SELECT Paper.year, Author.name "
                + "FROM Paper -[writtenBy]-> Author ORDER BY Paper.name"))
                .isInstanceOf(OqlPlanner.OqlPlanException.class)
                .hasMessageContaining("ORDER BY field 'name' not found in SELECT output");
    }

    @Test
    @DisplayName("a bare ORDER BY name that two different columns carry is refused")
    void ambiguousBareNameIsRefused() {
        assertThatThrownBy(() -> lowered("SELECT Paper.name, Author.name "
                + "FROM Paper -[writtenBy]-> Author ORDER BY name"))
                .isInstanceOf(OqlPlanner.OqlPlanException.class)
                .hasMessageContaining("names more than one SELECT output");
    }

    @Test
    @DisplayName("a bare ORDER BY name is fine when the same column is projected twice")
    void bareNameOfOneColumnProjectedTwice() throws Exception {
        DuckDbExecutor.QueryResult result = run("SELECT Paper.name, Paper.name FROM Paper ORDER BY name DESC LIMIT 1");

        assertThat(result.rows()).containsExactly(List.of("p3", "p3"));
    }

    @Test
    @DisplayName("ORDER BY Class.alias is refused: an aggregate's column belongs to no class")
    void qualifiedAggregateAliasIsRefused() {
        assertThatThrownBy(() -> lowered("SELECT Paper.venue, COUNT(*) AS n FROM Paper "
                + "GROUP BY Paper.venue ORDER BY Paper.n"))
                .isInstanceOf(OqlPlanner.OqlPlanException.class)
                .hasMessageContaining("ORDER BY field 'n' not found in SELECT output");
    }

    // ── A grouped query answers its SELECT list ───────────────────────────────

    @Test
    @DisplayName("a group key is named by its AS alias, else by its property, never by an IRI")
    void groupKeyNames() throws Exception {
        assertThat(run("SELECT Paper.venue AS v, COUNT(*) AS n FROM Paper GROUP BY Paper.venue").headers())
                .containsExactly("v", "n");
        assertThat(run("SELECT Paper.venue, COUNT(*) AS n FROM Paper GROUP BY Paper.venue").headers())
                .containsExactly("venue", "n");
    }

    @Test
    @DisplayName("a grouped query returns its columns in SELECT order, each holding its own values")
    void groupedColumnsFollowSelectOrder() throws Exception {
        DuckDbExecutor.QueryResult result =
                run("SELECT COUNT(*) AS n, Paper.venue FROM Paper GROUP BY Paper.venue");

        assertThat(result.headers()).containsExactly("n", "venue");
        assertThat(result.rows()).containsExactlyInAnyOrder(List.of(2L, "VLDB"), List.of(1L, "SIGMOD"));
        assertThat(lowered("SELECT COUNT(*) AS n, Paper.venue FROM Paper GROUP BY Paper.venue").columnRoles())
                .containsExactly(OqlPlanner.ColumnRole.MEASURE, OqlPlanner.ColumnRole.KEY);
    }

    @Test
    @DisplayName("a GROUP BY key the SELECT list leaves out is not returned")
    void unselectedGroupKeyIsNotReturned() throws Exception {
        DuckDbExecutor.QueryResult result = run("SELECT COUNT(*) AS n FROM Paper GROUP BY Paper.venue");

        assertThat(result.headers()).containsExactly("n");
        assertThat(result.rows()).containsExactlyInAnyOrder(List.of(2L), List.of(1L));
    }

    @Test
    @DisplayName("ORDER BY and HAVING on a grouped query bind to the right columns after the reorder")
    void groupedOrderByAndHaving() throws Exception {
        DuckDbExecutor.QueryResult byKey = run("SELECT COUNT(*) AS n, Paper.venue AS v FROM Paper "
                + "GROUP BY Paper.venue ORDER BY Paper.venue");
        assertThat(byKey.rows()).containsExactly(List.of(1L, "SIGMOD"), List.of(2L, "VLDB"));

        DuckDbExecutor.QueryResult byCount = run("SELECT Paper.venue, COUNT(*) AS n FROM Paper "
                + "GROUP BY Paper.venue ORDER BY n DESC LIMIT 1");
        assertThat(byCount.rows()).containsExactly(List.of("VLDB", 2L));

        DuckDbExecutor.QueryResult having = run("SELECT COUNT(*) AS n, Paper.venue FROM Paper "
                + "GROUP BY Paper.venue HAVING COUNT(*) > 1");
        assertThat(having.rows()).containsExactly(List.of(2L, "VLDB"));
    }

    @Test
    @DisplayName("ORDER BY a GROUP BY key the SELECT list leaves out is refused")
    void orderByAnUnselectedGroupKeyIsRefused() {
        assertThatThrownBy(() -> lowered("SELECT COUNT(*) AS n FROM Paper "
                + "GROUP BY Paper.venue ORDER BY Paper.venue"))
                .isInstanceOf(OqlPlanner.OqlPlanException.class)
                .hasMessageContaining("ORDER BY field 'venue' not found in SELECT output");
    }

    // ── Several GROUP BY keys: the aggregate emits them in input order, not as written ──

    @Test
    @DisplayName("two GROUP BY keys written against the input's column order keep their own values")
    void twoGroupKeysWrittenAgainstInputOrder() throws Exception {
        // venue sorts after paper/name in the class's column vector, so the aggregate emits
        // [name, venue]; reading the keys at their GROUP BY positions swapped the two columns.
        DuckDbExecutor.QueryResult result = run("SELECT Paper.venue, Paper.name, COUNT(*) AS n "
                + "FROM Paper GROUP BY Paper.venue, Paper.name ORDER BY Paper.name");

        assertThat(result.headers()).containsExactly("venue", "name", "n");
        assertThat(result.rows()).containsExactly(
                List.of("VLDB", "p1", 1L), List.of("VLDB", "p2", 1L), List.of("SIGMOD", "p3", 1L));
    }

    @Test
    @DisplayName("GROUP BY keys of two classes, written right class first, keep their own values")
    void groupKeysOfTwoClassesWrittenRightClassFirst() throws Exception {
        DuckDbExecutor.QueryResult result = run("SELECT Paper.name, Author.name AS au, COUNT(*) AS n "
                + "FROM Paper -[writtenBy]-> Author GROUP BY Author.name, Paper.name ORDER BY au");

        assertThat(result.rows()).containsExactly(
                List.of("p3", "xia", 1L), List.of("p2", "yan", 1L), List.of("p1", "zoe", 1L));

        DuckDbExecutor.QueryResult unnamed = run("SELECT Paper.name, Author.name, COUNT(*) "
                + "FROM Paper -[writtenBy]-> Author GROUP BY Author.name, Paper.name ORDER BY Author.name");
        assertThat(unnamed.headers()).containsExactly("name", "name0", "COUNT(*)");
        assertThat(unnamed.rows()).containsExactly(
                List.of("p3", "xia", 1L), List.of("p2", "yan", 1L), List.of("p1", "zoe", 1L));
    }

    @Test
    @DisplayName("a selected key that is not the first GROUP BY key holds its own values")
    void aLoneSelectedKeyAmongSeveral() throws Exception {
        DuckDbExecutor.QueryResult result = run("SELECT Paper.name FROM Paper "
                + "GROUP BY Paper.venue, Paper.name ORDER BY Paper.name");

        assertThat(result.rows()).containsExactly(List.of("p1"), List.of("p2"), List.of("p3"));
    }

    @Test
    @DisplayName("HAVING on a GROUP BY key filters that key, wherever the aggregate put it")
    void havingOnAKeyAmongSeveral() throws Exception {
        DuckDbExecutor.QueryResult result = run("SELECT Paper.venue, Paper.name, COUNT(*) AS n "
                + "FROM Paper GROUP BY Paper.venue, Paper.name "
                + "HAVING Paper.venue = 'VLDB' ORDER BY Paper.name");

        assertThat(result.rows()).containsExactly(
                List.of("VLDB", "p1", 1L), List.of("VLDB", "p2", 1L));
    }

    @Test
    @DisplayName("a GROUP BY key written twice groups once, and the aggregates stay where they are")
    void aRepeatedGroupKey() throws Exception {
        DuckDbExecutor.QueryResult counted = run("SELECT Paper.venue, COUNT(*) AS n FROM Paper "
                + "GROUP BY Paper.venue, Paper.venue ORDER BY n DESC");
        assertThat(counted.rows()).containsExactly(List.of("VLDB", 2L), List.of("SIGMOD", 1L));

        DuckDbExecutor.QueryResult filtered = run("SELECT Paper.venue, COUNT(*) AS n FROM Paper "
                + "GROUP BY Paper.venue, Paper.venue, Paper.venue HAVING COUNT(*) > 1");
        assertThat(filtered.rows()).containsExactly(List.of("VLDB", 2L));
    }
}
