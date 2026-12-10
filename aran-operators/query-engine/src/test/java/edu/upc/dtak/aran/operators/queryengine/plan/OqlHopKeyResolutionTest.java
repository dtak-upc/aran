package edu.upc.dtak.aran.operators.queryengine.plan;

import edu.upc.dtak.aran.operators.queryengine.MappingCatalog;
import edu.upc.dtak.aran.operators.queryengine.oql.OqlParser;
import org.apache.calcite.rel.RelNode;
import org.apache.calcite.rel.core.Join;
import org.apache.calcite.rex.RexCall;
import org.apache.calcite.rex.RexInputRef;
import org.apache.calcite.rex.RexNode;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowableOfType;

/**
 * W-B8: a hop's join key binds against the alias of the class on the join property's other side —
 * by position in that alias's own columns, never by name over everything the path has accumulated.
 *
 * <p>Binding by name picked the first column in the accumulated row with the key's IRI. That was
 * right only when no earlier class carried the same IRI, and a join property whose other side was
 * not in the path at all bound to whatever earlier column happened to share its key's name — or,
 * when none did, failed with Calcite's "field not found" instead of an OQL error.
 *
 * <p>Catalog: {@code Paper -[hasAuthor]-> Author}, {@code Author -[affiliatedWith]-> Org},
 * {@code Paper -[publishedIn]-> Venue}, {@code Venue -[locatedIn]-> Country}. {@code Paper} also
 * carries the global property {@code orgId} that {@code affiliatedWith} keys on (two classes may
 * share a global property), which is what makes a by-name bind pick the wrong class.
 */
class OqlHopKeyResolutionTest {

    private static final String G = "http://ex.com/g/";
    private static final String PAPER = G + "Paper";
    private static final String AUTHOR = G + "Author";
    private static final String ORG = G + "Org";
    private static final String VENUE = G + "Venue";
    private static final String COUNTRY = G + "Country";

    private static MappingCatalog.IntegratedClass cls(String iri, String ds, String... props) {
        Map<String, String> columns = new LinkedHashMap<>();
        for (String p : props) {
            columns.put(G + p, p);
        }
        return new MappingCatalog.IntegratedClass(iri,
                List.of(new MappingCatalog.SourceView(ds, "SELECT 1", columns)));
    }

    private static MappingCatalog catalog() {
        Map<String, MappingCatalog.IntegratedClass> classes = new LinkedHashMap<>();
        classes.put(PAPER, cls(PAPER, "dsp", "title", "authorId", "venueId", "orgId"));
        classes.put(AUTHOR, cls(AUTHOR, "dsa", "authorKey", "name", "orgId"));
        classes.put(ORG, cls(ORG, "dso", "orgKey", "orgName"));
        classes.put(VENUE, cls(VENUE, "dsv", "venueKey", "venueName", "countryCode"));
        classes.put(COUNTRY, cls(COUNTRY, "dsc", "code", "countryName"));
        return new MappingCatalog(classes, List.of(
                new MappingCatalog.JoinProperty(G + "hasAuthor", PAPER, AUTHOR, G + "authorId", G + "authorKey"),
                new MappingCatalog.JoinProperty(G + "affiliatedWith", AUTHOR, ORG, G + "orgId", G + "orgKey"),
                new MappingCatalog.JoinProperty(G + "publishedIn", PAPER, VENUE, G + "venueId", G + "venueKey"),
                new MappingCatalog.JoinProperty(G + "locatedIn", VENUE, COUNTRY, G + "countryCode", G + "code")),
                List.of(), "v1");
    }

    private static RelNode lower(String oql) {
        return new OqlPlanner(catalog()).lower(OqlParser.parse(oql));
    }

    /**
     * Every join in the plan, outermost first, as "{left class}.{column} = {right class}.{column}",
     * each side attributed to the class whose scan contributes that input column — read off the
     * plan's own inputs, so the assertion checks which class a key came from, not just its name.
     */
    private static List<String> joinKeys(RelNode rel) {
        List<String> out = new ArrayList<>();
        collect(rel, out);
        return out;
    }

    private static void collect(RelNode rel, List<String> out) {
        if (rel instanceof Join join) {
            RexNode condition = join.getCondition();
            RexCall eq = (RexCall) condition;
            out.add(describe(join, (RexInputRef) eq.getOperands().get(0))
                    + " = " + describe(join, (RexInputRef) eq.getOperands().get(1)));
        }
        for (RelNode input : rel.getInputs()) {
            collect(input, out);
        }
    }

    private static String describe(Join join, RexInputRef ref) {
        List<String> owners = new ArrayList<>();
        owners.addAll(scanOwners(join.getLeft()));
        owners.addAll(scanOwners(join.getRight()));
        String column = join.getRowType().getFieldList().get(ref.getIndex()).getName();
        String name = column.substring(column.lastIndexOf('/') + 1).replaceAll("\\d+$", "");
        return owners.get(ref.getIndex()) + "." + name;
    }

    /** One entry per output column of {@code rel}: the class whose scan produced it. */
    private static List<String> scanOwners(RelNode rel) {
        if (rel instanceof org.apache.calcite.rel.core.TableScan scan) {
            List<String> q = scan.getTable().getQualifiedName();
            String view = q.get(q.size() - 1);          // u_<ds>_<Class>
            String owner = view.substring(view.lastIndexOf('_') + 1);
            return java.util.Collections.nCopies(scan.getRowType().getFieldCount(), owner);
        }
        List<String> owners = new ArrayList<>();
        for (RelNode input : rel.getInputs()) {
            owners.addAll(scanOwners(input));
        }
        return owners;
    }

    @Test
    @DisplayName("W-B8: a reversed hop binds the new class's key against the class already in the path")
    void reversedHop() {
        RelNode plan = lower("SELECT Author.name, Paper.title FROM Author -[hasAuthor]-> Paper");

        assertThat(joinKeys(plan)).containsExactly("Author.authorKey = Paper.authorId");
    }

    @Test
    @DisplayName("W-B8: a star hop — a join property from an earlier class, not the previous one — binds against that earlier class")
    void starHop() {
        // publishedIn joins Paper (t0) and Venue; the step is written after Author, and that is
        // fine: the hop is resolved against the other side's alias, wherever it sits in the path.
        RelNode plan = lower("SELECT Paper.title, Author.name, Venue.venueName "
                + "FROM Paper -[hasAuthor]-> Author -[publishedIn]-> Venue");

        assertThat(joinKeys(plan)).containsExactly(
                "Paper.venueId = Venue.venueKey",
                "Paper.authorId = Author.authorKey");
    }

    @Test
    @DisplayName("W-B8: a reversed star hop binds against the earlier class on the property's right side")
    void reversedStarHop() {
        RelNode plan = lower("SELECT Venue.venueName, Author.name "
                + "FROM Venue -[publishedIn]-> Paper -[hasAuthor]-> Author");

        assertThat(joinKeys(plan)).containsExactly(
                "Paper.authorId = Author.authorKey",
                "Venue.venueKey = Paper.venueId");
    }

    @Test
    @DisplayName("W-B8: a key an earlier class shares by IRI binds against the property's own class, not the first match")
    void sharedKeyIriBindsTheRightAlias() {
        // Paper (t0) and Author (t1) both carry orgId; affiliatedWith is Author's. A by-name bind
        // over the accumulated row found Paper's orgId first and joined papers to organisations.
        RelNode plan = lower("SELECT Paper.title, Org.orgName "
                + "FROM Paper -[hasAuthor]-> Author -[affiliatedWith]-> Org");

        assertThat(joinKeys(plan)).first().isEqualTo("Author.orgId = Org.orgKey");
    }

    @Test
    @DisplayName("W-B8: a hop whose other side is not in the path is refused by name, with the hops that would work")
    void outOfScopeClassIsRefused() {
        // locatedIn joins Venue and Country; Venue is not in this path.
        OqlPlanner.OqlPlanException e = catchThrowableOfType(OqlPlanner.OqlPlanException.class,
                () -> lower("SELECT Paper.title FROM Paper -[hasAuthor]-> Author -[locatedIn]-> Country"));

        assertThat(e).isNotNull();
        assertThat(e.getMessage()).isEqualTo("Join property 'locatedIn' connects Venue → Country,"
                + " but 'Venue' is not in the FROM path before 'Country'.");
        assertThat(e.token()).isEqualTo("locatedIn");
        assertThat(e.alternatives()).isEmpty(); // nothing in {Paper, Author} joins Country
    }

    @Test
    @DisplayName("W-B8: an out-of-scope class sharing the key's IRI with one in the path is refused, not silently joined")
    void outOfScopeClassSharingAnIriIsRefused() {
        // affiliatedWith keys Author.orgId; Paper also has orgId. With Author absent, a by-name
        // bind joined Paper.orgId to Org — a plan over the wrong relationship, returned as rows.
        OqlPlanner.OqlPlanException e = catchThrowableOfType(OqlPlanner.OqlPlanException.class,
                () -> lower("SELECT Paper.title FROM Paper -[affiliatedWith]-> Org"));

        assertThat(e).isNotNull();
        assertThat(e.getMessage()).isEqualTo("Join property 'affiliatedWith' connects Author → Org,"
                + " but 'Author' is not in the FROM path before 'Org'.");
    }

    @Test
    @DisplayName("W-B8: a class on neither side of the property is refused as before, now offering the hops that reach it")
    void neitherSideOffersTheHopsThatWork() {
        OqlPlanner.OqlPlanException e = catchThrowableOfType(OqlPlanner.OqlPlanException.class,
                () -> lower("SELECT Paper.title FROM Paper -[hasAuthor]-> Venue"));

        assertThat(e.getMessage()).isEqualTo(
                "Join property 'hasAuthor' connects Paper → Author but 'Venue' is on neither side.");
        assertThat(e.token()).isEqualTo("hasAuthor");
        assertThat(e.alternatives()).containsExactly("publishedIn");
    }
}
