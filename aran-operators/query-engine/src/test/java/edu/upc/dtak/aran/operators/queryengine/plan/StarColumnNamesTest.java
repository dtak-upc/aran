package edu.upc.dtak.aran.operators.queryengine.plan;

import edu.upc.dtak.aran.operators.queryengine.DuckDbExecutor;
import edu.upc.dtak.aran.operators.queryengine.MappingCatalog;
import edu.upc.dtak.aran.operators.queryengine.oql.OqlParser;
import org.apache.calcite.rel.RelNode;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * D8 (audit J5-F10): a star across a join names each column {@code <Class>_<property>}, the class
 * as the query wrote it. It used to name them by the lowering's synthetic alias — {@code t0_title},
 * {@code t1_full_name} — so a CSV export, a product's recorded columns and a JDBC client all
 * carried a position in the FROM path instead of the class the value came from.
 *
 * <p>A star over a lone class names each column by the property's local name, the name
 * {@code SELECT C.prop} gives it. It used to answer under the full property IRI, so a product
 * saved from {@code SELECT * FROM C} recorded IRIs as its columns, and a JDBC client, a CSV export
 * and an Iceberg reader had to quote one.
 */
class StarColumnNamesTest {

    private static final String NS = "http://x/integration/";
    private static final String PAPER = NS + "Paper";
    private static final String AUTHOR = NS + "Author";
    private static final String TITLE = NS + "title";
    private static final String AUTHOR_ID = NS + "author_id";
    private static final String ID = NS + "id";
    private static final String FULL_NAME = NS + "full_name";
    private static final String WROTE = NS + "writtenBy";

    private static Path papers;
    private static Path authors;

    @BeforeAll
    static void writeSnapshots() throws Exception {
        papers = Files.createTempFile("aran-star-papers", ".json");
        Files.writeString(papers, "[{\"title\":\"Dataspaces\",\"author_id\":\"a1\"},"
                + "{\"title\":\"Wrappers\",\"author_id\":\"a2\"}]");
        authors = Files.createTempFile("aran-star-authors", ".json");
        Files.writeString(authors, "[{\"id\":\"a1\",\"full_name\":\"Ada\"},"
                + "{\"id\":\"a2\",\"full_name\":\"Grace\"}]");
    }

    private static MappingCatalog catalog() {
        var paper = new MappingCatalog.IntegratedClass(PAPER, List.of(
                new MappingCatalog.SourceView("papers", "SELECT * FROM ${SNAPSHOT}",
                        Map.of(TITLE, "title", AUTHOR_ID, "author_id"), 2L)));
        var author = new MappingCatalog.IntegratedClass(AUTHOR, List.of(
                new MappingCatalog.SourceView("authors", "SELECT * FROM ${SNAPSHOT}",
                        Map.of(ID, "id", FULL_NAME, "full_name"), 2L)));
        var join = new MappingCatalog.JoinProperty(WROTE, PAPER, AUTHOR, AUTHOR_ID, ID);
        return new MappingCatalog(Map.of(PAPER, paper, AUTHOR, author), List.of(join), List.of(), "v1");
    }

    private static List<String> plannedNames(String oql) {
        RelNode rel = new OqlPlanner(catalog(), Map.of()).lower(OqlParser.parse(oql));
        return rel.getRowType().getFieldNames();
    }

    private static DuckDbExecutor.QueryResult run(String oql) throws Exception {
        return runOver(papers, oql);
    }

    /** Three papers whose titles sort in the opposite order to their author ids. */
    private static Path uncorrelatedPapers() throws Exception {
        Path file = Files.createTempFile("aran-star-uncorrelated", ".json");
        Files.writeString(file, "[{\"title\":\"Calculus\",\"author_id\":\"a1\"},"
                + "{\"title\":\"Basics\",\"author_id\":\"a2\"},"
                + "{\"title\":\"Algebra\",\"author_id\":\"a3\"}]");
        return file;
    }

    private static DuckDbExecutor.QueryResult runOver(Path paperRows, String oql) throws Exception {
        MappingCatalog catalog = catalog();
        String sql = PlanExecutor.toSqlFromOptimized(PlanExecutor.optimize(
                new OqlPlanner(catalog, Map.of()).lower(OqlParser.parse(oql))));
        try (DuckDbExecutor exec = new DuckDbExecutor(catalog,
                ds -> "read_json_auto('" + ("papers".equals(ds) ? paperRows : authors) + "')", Map.of())) {
            exec.prepare();
            return exec.run(sql);
        }
    }

    @Test
    @DisplayName("SELECT * across a join names each column <Class>_<property>, never t0_/t1_")
    void starAcrossAJoinIsClassQualified() throws Exception {
        DuckDbExecutor.QueryResult result = run("SELECT * FROM Paper -[writtenBy]-> Author");

        assertThat(result.headers())
                .containsExactly("Paper_author_id", "Paper_title", "Author_full_name", "Author_id");
        assertThat(result.rows()).containsExactlyInAnyOrder(
                List.of("a1", "Dataspaces", "Ada", "a1"),
                List.of("a2", "Wrappers", "Grace", "a2"));
    }

    @Test
    @DisplayName("a class star beside a named property: the star is class-qualified, the property keeps its name")
    void classStarBesideANamedProperty() {
        assertThat(plannedNames("SELECT Paper.*, Author.full_name FROM Paper -[writtenBy]-> Author"))
                .containsExactly("Paper_author_id", "Paper_title", "full_name");
    }

    @Test
    @DisplayName("the second class's star is named after that class, wherever it sits in the path")
    void secondClassStarIsNamedAfterItsClass() {
        assertThat(plannedNames("SELECT Author.* FROM Paper -[writtenBy]-> Author"))
                .containsExactly("Author_full_name", "Author_id");
    }

    @Test
    @DisplayName("ORDER BY a property a multi-class star projected finds its class-qualified column")
    void orderByOverAMultiClassStar() throws Exception {
        DuckDbExecutor.QueryResult result =
                run("SELECT * FROM Paper -[writtenBy]-> Author ORDER BY Author.full_name DESC");

        assertThat(result.headers()).contains("Author_full_name");
        assertThat(result.rows()).extracting(row -> row.get(2)).containsExactly("Grace", "Ada");
    }

    /**
     * The one shape the class name does not keep apart: a class whose name ends where another
     * class's property begins ({@code A_b.c} beside {@code A.b_c}) — both spell {@code A_b_c}.
     * The later one takes the first free {@code _2}, {@code _3}… in projection order (UD3.B1), so
     * the names are predictable and ORDER BY can ask for the column it means.
     */
    private static MappingCatalog collisionCatalog() {
        String a = NS + "A";
        String ab = NS + "A_b";
        var clsA = new MappingCatalog.IntegratedClass(a, List.of(
                new MappingCatalog.SourceView("da", "SELECT * FROM ${SNAPSHOT}",
                        Map.of(NS + "b_c", "b_c", NS + "k", "k"), 3L)));
        var clsAb = new MappingCatalog.IntegratedClass(ab, List.of(
                new MappingCatalog.SourceView("dab", "SELECT * FROM ${SNAPSHOT}",
                        Map.of(NS + "c", "c", NS + "k2", "k2"), 3L)));
        var join = new MappingCatalog.JoinProperty(NS + "j", a, ab, NS + "k", NS + "k2");
        return new MappingCatalog(Map.of(a, clsA, ab, clsAb), List.of(join), List.of(), "v1");
    }

    @Test
    @DisplayName("two star columns the class name cannot keep apart are both kept, the later one suffixed _2")
    void collidingQualifiedNamesAreBothKept() {
        RelNode rel = new OqlPlanner(collisionCatalog(), Map.of()).lower(OqlParser.parse("SELECT * FROM A -[j]-> A_b"));

        assertThat(rel.getRowType().getFieldNames()).containsExactly("A_b_c", "A_k", "A_b_c_2", "A_b_k2");
    }

    @Test
    @DisplayName("a suffixed name that is itself taken is skipped: the first free one, in projection order")
    void theSuffixSkipsATakenName() {
        String a = NS + "A";
        String ab = NS + "A_b";
        // A.b_c -> A_b_c; A.b_c_2 -> A_b_c_2 (taken before A_b.c arrives); A_b.c -> A_b_c_3.
        var clsA = new MappingCatalog.IntegratedClass(a, List.of(
                new MappingCatalog.SourceView("da", "SELECT * FROM ${SNAPSHOT}",
                        Map.of(NS + "b_c", "b_c", NS + "b_c_2", "b_c_2", NS + "k", "k"), 3L)));
        var clsAb = new MappingCatalog.IntegratedClass(ab, List.of(
                new MappingCatalog.SourceView("dab", "SELECT * FROM ${SNAPSHOT}",
                        Map.of(NS + "c", "c", NS + "k2", "k2"), 3L)));
        var join = new MappingCatalog.JoinProperty(NS + "j", a, ab, NS + "k", NS + "k2");
        var cat = new MappingCatalog(Map.of(a, clsA, ab, clsAb), List.of(join), List.of(), "v1");

        RelNode rel = new OqlPlanner(cat, Map.of()).lower(OqlParser.parse("SELECT * FROM A -[j]-> A_b"));

        assertThat(rel.getRowType().getFieldNames())
                .containsExactly("A_b_c", "A_b_c_2", "A_k", "A_b_c_3", "A_b_k2");
    }

    /** The collision catalog over three rows whose two same-named columns sort in opposite orders. */
    private static DuckDbExecutor.QueryResult runCollision(String oql) throws Exception {
        Path left = Files.createTempFile("aran-collide-a", ".json");
        Files.writeString(left, "[{\"b_c\":\"1\",\"k\":\"x\"},{\"b_c\":\"2\",\"k\":\"y\"},"
                + "{\"b_c\":\"3\",\"k\":\"z\"}]");
        Path right = Files.createTempFile("aran-collide-ab", ".json");
        Files.writeString(right, "[{\"c\":\"c-z\",\"k2\":\"x\"},{\"c\":\"c-a\",\"k2\":\"y\"},"
                + "{\"c\":\"c-m\",\"k2\":\"z\"}]");
        MappingCatalog catalog = collisionCatalog();
        String sql = PlanExecutor.toSqlFromOptimized(PlanExecutor.optimize(
                new OqlPlanner(catalog, Map.of()).lower(OqlParser.parse(oql))));
        try (DuckDbExecutor exec = new DuckDbExecutor(catalog,
                ds -> "read_json_auto('" + ("da".equals(ds) ? left : right) + "')", Map.of())) {
            exec.prepare();
            return exec.run(sql);
        }
    }

    @Test
    @DisplayName("ORDER BY the SECOND of two colliding star columns sorts by it, not by the first that spells the same name")
    void orderByTheSecondCollidingColumnSortsByIt() throws Exception {
        // A.b_c is 1,2,3 in row order; A_b.c is c-z, c-a, c-m. Sorting by the wrong column would
        // return c-z, c-a, c-m untouched.
        DuckDbExecutor.QueryResult asc = runCollision("SELECT * FROM A -[j]-> A_b ORDER BY A_b.c");
        assertThat(asc.headers()).containsExactly("A_b_c", "A_k", "A_b_c_2", "A_b_k2");
        assertThat(asc.rows()).extracting(row -> row.get(2)).containsExactly("c-a", "c-m", "c-z");

        DuckDbExecutor.QueryResult desc = runCollision("SELECT * FROM A -[j]-> A_b ORDER BY A_b.c DESC");
        assertThat(desc.rows()).extracting(row -> row.get(2)).containsExactly("c-z", "c-m", "c-a");
    }

    @Test
    @DisplayName("ORDER BY the FIRST colliding column still sorts by it")
    void orderByTheFirstCollidingColumnStillSortsByIt() throws Exception {
        DuckDbExecutor.QueryResult result = runCollision("SELECT * FROM A -[j]-> A_b ORDER BY A.b_c DESC");

        assertThat(result.rows()).extracting(row -> row.get(0)).containsExactly("3", "2", "1");
    }

    @ParameterizedTest(name = "{0}")
    @ValueSource(strings = {
            "SELECT * FROM Paper",
            "SELECT Paper.* FROM Paper",
            "SELECT * FROM Paper WHERE Paper.title <> 'x'",
            "SELECT Paper.* FROM Paper ORDER BY Paper.title LIMIT 5"})
    @DisplayName("a lone class's star names each column by the property's local name, as SELECT Paper.title does")
    void loneClassStarUsesLocalNames(String oql) throws Exception {
        DuckDbExecutor.QueryResult result = run(oql);

        assertThat(result.headers()).containsExactly("author_id", "title");
        assertThat(result.rows()).containsExactlyInAnyOrder(
                List.of("a1", "Dataspaces"), List.of("a2", "Wrappers"));
        assertThat(plannedNames(oql)).containsExactly("author_id", "title");
    }

    @Test
    @DisplayName("a lone class's star and an explicit projection give the same name to one column")
    void loneStarMatchesTheExplicitName() {
        assertThat(plannedNames("SELECT Paper.title FROM Paper"))
                .containsExactly(plannedNames("SELECT * FROM Paper").get(1));
    }

    @Test
    @DisplayName("ORDER BY a property a lone star projected sorts by that column")
    void orderByOverALoneStar() throws Exception {
        DuckDbExecutor.QueryResult result = run("SELECT * FROM Paper ORDER BY Paper.title DESC");

        assertThat(result.headers()).containsExactly("author_id", "title");
        assertThat(result.rows()).extracting(row -> row.get(1)).containsExactly("Wrappers", "Dataspaces");
    }

    @Test
    @DisplayName("an explicit column before a lone star keeps its name; the star's column of that name takes _2")
    void explicitColumnBeforeALoneStar() throws Exception {
        String oql = "SELECT Paper.title, Paper.* FROM Paper ORDER BY Paper.title DESC";
        DuckDbExecutor.QueryResult result = run(oql);

        assertThat(plannedNames(oql)).containsExactly("title", "author_id", "title_2");
        assertThat(result.headers()).containsExactly("title", "author_id", "title_2");
        assertThat(result.rows()).containsExactly(
                List.of("Wrappers", "a2", "Wrappers"), List.of("Dataspaces", "a1", "Dataspaces"));
    }

    @Test
    @DisplayName("an explicit AS alias before a lone star keeps its name; the star's column of that name takes _2")
    void explicitAliasBeforeALoneStar() {
        assertThat(plannedNames("SELECT Paper.author_id AS title, Paper.* FROM Paper"))
                .containsExactly("title", "author_id", "title_2");
    }

    @Test
    @DisplayName("an explicit column after a lone star keeps its name; the star's column of that name takes _2")
    void explicitColumnAfterALoneStar() throws Exception {
        String oql = "SELECT Paper.*, Paper.title FROM Paper ORDER BY title DESC";
        DuckDbExecutor.QueryResult result = run(oql);

        assertThat(plannedNames(oql)).containsExactly("author_id", "title_2", "title");
        assertThat(result.headers()).containsExactly("author_id", "title_2", "title");
        assertThat(result.rows()).extracting(row -> row.get(2)).containsExactly("Wrappers", "Dataspaces");
    }

    @Test
    @DisplayName("an explicit AS alias after a lone star keeps its name; the star's column of that name takes _2")
    void explicitAliasAfterALoneStar() {
        assertThat(plannedNames("SELECT Paper.*, Paper.author_id AS title FROM Paper"))
                .containsExactly("author_id", "title_2", "title");
    }

    @Test
    @DisplayName("ORDER BY an AS alias written after a lone star sorts the column that carries that name")
    void orderByAnAliasAfterALoneStarSortsTheNamedColumn() throws Exception {
        // Titles and author ids sort in opposite orders here, so sorting by the wrong column shows.
        DuckDbExecutor.QueryResult result = runOver(uncorrelatedPapers(),
                "SELECT Paper.*, Paper.author_id AS title FROM Paper ORDER BY title DESC");

        assertThat(result.headers()).containsExactly("author_id", "title_2", "title");
        assertThat(result.rows()).extracting(row -> row.get(2)).containsExactly("a3", "a2", "a1");
        assertThat(result.rows()).extracting(row -> row.get(1)).containsExactly("Algebra", "Basics", "Calculus");
    }

    @Test
    @DisplayName("a bare ORDER BY key names a lone star's column by the name the result shows")
    void bareOrderByOverALoneStar() throws Exception {
        DuckDbExecutor.QueryResult result = runOver(uncorrelatedPapers(),
                "SELECT * FROM Paper ORDER BY title");

        assertThat(result.headers()).containsExactly("author_id", "title");
        assertThat(result.rows()).extracting(row -> row.get(1)).containsExactly("Algebra", "Basics", "Calculus");
    }

    @Test
    @DisplayName("a bare ORDER BY key names a join star's column by its <Class>_<property> name")
    void bareOrderByOverAJoinStar() throws Exception {
        DuckDbExecutor.QueryResult result = run("SELECT * FROM Paper -[writtenBy]-> Author ORDER BY Author_full_name DESC");

        assertThat(result.rows()).extracting(row -> row.get(2)).containsExactly("Grace", "Ada");
    }

    @Test
    @DisplayName("a bare ORDER BY key that names no column lists the star's columns as the ones available")
    void bareOrderByRefusalListsStarColumns() {
        assertThatThrownBy(() -> plannedNames("SELECT * FROM Paper ORDER BY name"))
                .isInstanceOf(OqlPlanner.OqlPlanException.class)
                .hasMessage("ORDER BY 'name' does not name a SELECT output; available: [author_id, title]");
    }

    @Test
    @DisplayName("a lone class's star written twice: the second copy of each column takes _2")
    void loneStarTwice() {
        assertThat(plannedNames("SELECT *, Paper.* FROM Paper"))
                .containsExactly("author_id", "title", "author_id_2", "title_2");
    }

    @Test
    @DisplayName("a lone class's star beside an aggregate is refused, as across a join")
    void loneStarBesideAnAggregateIsRefused() {
        assertThatThrownBy(() -> plannedNames("SELECT Paper.*, COUNT(*) AS n FROM Paper"))
                .isInstanceOf(OqlPlanner.OqlPlanException.class)
                .hasMessageContaining("is neither aggregated nor in the GROUP BY list");
    }
}
