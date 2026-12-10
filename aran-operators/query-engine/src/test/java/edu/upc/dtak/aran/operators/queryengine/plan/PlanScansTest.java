package edu.upc.dtak.aran.operators.queryengine.plan;

import edu.upc.dtak.aran.core.domain.ColumnProfile;
import edu.upc.dtak.aran.core.domain.ColumnProfiles;
import edu.upc.dtak.aran.operators.queryengine.MappingCatalog;
import edu.upc.dtak.aran.operators.queryengine.MappingCatalog.ReferentialEdge;
import edu.upc.dtak.aran.operators.queryengine.MappingCatalog.Tier;
import edu.upc.dtak.aran.operators.queryengine.oql.OqlParser;
import org.apache.calcite.rel.RelNode;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * W-B7: the relations an optimized plan reads, each with its class, dataset and access mode —
 * read from the leaves' catalog identity, never parsed out of a view name, with the access mode
 * the plan tree's own {@code access=} annotation carries.
 */
class PlanScansTest {

    private static final String NS = "http://ex.com/g/";
    private static final String XSD = "http://www.w3.org/2001/XMLSchema#";
    private static final String PAPER = NS + "Paper";
    private static final String AUTHOR = NS + "Author";

    private static RelNode optimize(MappingCatalog cat, String oql) {
        RelNode logical = new OqlPlanner(cat).lower(OqlParser.parse(oql));
        return PlanExecutor.optimize(logical, PlannerBudget.DEFAULT).plan();
    }

    /** The annotation map the operator builds: ds-live reads FEDERATED, everything else MATERIALIZED. */
    private static Map<String, String> annotations(MappingCatalog cat) {
        return PlanShape.accessAnnotations(cat, ds -> ds.equals("ds-live") ? "FEDERATED" : "MATERIALIZED");
    }

    private static MappingCatalog paperAndAuthor() {
        var paper = new MappingCatalog.IntegratedClass(PAPER, List.of(
                new MappingCatalog.SourceView("ds-acm", "SELECT 1",
                        Map.of(NS + "title", "title", NS + "authorId", "author_id")),
                new MappingCatalog.SourceView("ds-live", "SELECT 1",
                        Map.of(NS + "title", "title", NS + "authorId", "authors"))));
        var author = new MappingCatalog.IntegratedClass(AUTHOR, List.of(
                new MappingCatalog.SourceView("ds-people", "SELECT 1",
                        Map.of(NS + "id", "id", NS + "name", "name"))));
        Map<String, MappingCatalog.IntegratedClass> classes = new LinkedHashMap<>();
        classes.put(PAPER, paper);
        classes.put(AUTHOR, author);
        return new MappingCatalog(classes,
                List.of(new MappingCatalog.JoinProperty(NS + "hasAuthor", PAPER, AUTHOR, NS + "authorId", NS + "id")),
                List.of(), "v1");
    }

    @Test
    @DisplayName("W-B7: every member a query reads is listed with its class, dataset and the tree's access mode")
    void listsEveryMemberRead() {
        MappingCatalog cat = paperAndAuthor();
        RelNode plan = optimize(cat, "SELECT Paper.title, Author.name FROM Paper -[hasAuthor]-> Author");

        List<PlanScans.Scan> scans = PlanScans.of(plan, cat, annotations(cat));

        assertThat(scans).containsExactlyInAnyOrder(
                new PlanScans.Scan("u_ds_acm_Paper", PAPER, "ds-acm", "MATERIALIZED"),
                new PlanScans.Scan("u_ds_live_Paper", PAPER, "ds-live", "FEDERATED"),
                new PlanScans.Scan("u_ds_people_Author", AUTHOR, "ds-people", "MATERIALIZED"));
    }

    @Test
    @DisplayName("W-B7: a class the optimizer eliminated is absent — 'not read' is the difference, not a parse")
    void anEliminatedJoinIsNotListed() {
        // AranJoinRemoveRuleTest's case (a): a DECLARED FK onto an exact integer key, the
        // referenced side unprojected — IArtist's scan is removed from the plan.
        String xsdInteger = "http://www.w3.org/2001/XMLSchema#integer";
        String art = NS + "Artworks";
        String artist = NS + "IArtist";
        var artworks = new MappingCatalog.IntegratedClass(art, List.of(
                new MappingCatalog.SourceView("art", "SELECT * FROM ${SNAPSHOT}",
                        Map.of(NS + "title", "title", NS + "artist_id", "artist_id"), 1000L,
                        List.of(), "", Map.of(NS + "artist_id", xsdInteger))));
        var iartist = new MappingCatalog.IntegratedClass(artist, List.of(
                new MappingCatalog.SourceView("artist", "SELECT * FROM ${SNAPSHOT}",
                        Map.of(NS + "id", "id", NS + "name", "name"), 100L, List.of(exactKey("id")),
                        "", Map.of(NS + "id", xsdInteger))));
        Map<String, MappingCatalog.IntegratedClass> classes = new LinkedHashMap<>();
        classes.put(art, artworks);
        classes.put(artist, iartist);
        MappingCatalog cat = new MappingCatalog(classes,
                List.of(new MappingCatalog.JoinProperty(NS + "hasArtist", art, artist, NS + "artist_id", NS + "id")),
                List.of(),
                List.of(new ReferentialEdge(art, List.of(NS + "artist_id"), artist, List.of(NS + "id"), Tier.DECLARED)),
                "v1");

        RelNode logical = new OqlPlanner(cat).lower(OqlParser.parse(
                "SELECT Artworks.title FROM Artworks -[hasArtist]-> IArtist"));
        RelNode plan = PlanExecutor.optimize(logical, PlannerBudget.DEFAULT, true).plan();

        assertThat(PlanScans.of(plan, cat, annotations(cat)))
                .extracting(PlanScans.Scan::classIri)
                .containsExactly(art);
    }

    @Test
    @DisplayName("W-B7: an EXPANDED member's raw src_ relation is attributed to its class and dataset")
    void anExpandedMemberIsAttributed() {
        String s = "http://ex.com/src/art/";
        var sv = new MappingCatalog.SourceView(
                "art", "SELECT \"title\" AS \"" + s + "title\", \"year\" AS \"" + s + "year\" FROM ${SNAPSHOT}",
                Map.of(NS + "title", s + "title", NS + "year", s + "year"),
                100L, List.of(), "",
                Map.of(NS + "year", XSD + "integer"),
                Map.of("title", s + "title", "year", s + "year"),
                "EXPANDED");
        String art = NS + "Artworks";
        MappingCatalog cat = new MappingCatalog(
                Map.of(art, new MappingCatalog.IntegratedClass(art, List.of(sv))), List.of(), List.of(), "v1");

        List<PlanScans.Scan> scans = PlanScans.of(optimize(cat, "SELECT Artworks.title FROM Artworks"),
                cat, annotations(cat));

        assertThat(scans).containsExactly(new PlanScans.Scan("src_art", art, "art", "MATERIALIZED"));
    }

    @Test
    @DisplayName("W-B7: a relation the plan reads twice is listed once")
    void aRelationReadTwiceIsListedOnce() {
        MappingCatalog cat = paperAndAuthor();
        // Read Author twice by hand: a union over the same scan.
        org.apache.calcite.tools.RelBuilder b = org.apache.calcite.tools.RelBuilder.create(
                org.apache.calcite.tools.Frameworks.newConfigBuilder()
                        .defaultSchema(AranSchema.create(cat)).build());
        RelNode twice = b.scan("u_ds_people_Author").scan("u_ds_people_Author").union(true).build();

        assertThat(PlanScans.of(twice, cat, annotations(cat))).hasSize(1);
    }

    @Test
    @DisplayName("C1: leafDatasets lists every dataset the plan reads, in first-read order, once each")
    void leafDatasetsAreTheMembersRead() {
        MappingCatalog cat = paperAndAuthor();
        List<PlanScans.Scan> scans = PlanScans.of(
                optimize(cat, "SELECT Paper.title, Author.name FROM Paper -[hasAuthor]-> Author"),
                cat, annotations(cat));

        assertThat(PlanScans.leafDatasets(scans)).containsExactlyInAnyOrder("ds-acm", "ds-live", "ds-people");
    }

    @Test
    @DisplayName("C1: a dataset two scans read is one leaf, in first-read order; a relation with no catalog identity is none")
    void leafDatasetsAreDistinctAndIdentified() {
        List<PlanScans.Scan> scans = List.of(
                new PlanScans.Scan("u_ds_live_Paper", PAPER, "ds-live", "FEDERATED"),
                new PlanScans.Scan("odd_view", null, null, null),
                new PlanScans.Scan("u_ds_acm_Paper", PAPER, "ds-acm", "MATERIALIZED"),
                new PlanScans.Scan("u_ds_acm_Author", AUTHOR, "ds-acm", "MATERIALIZED"));

        assertThat(PlanScans.leafDatasets(scans)).containsExactly("ds-live", "ds-acm");
    }

    private static ColumnProfile exactKey(String column) {
        return ColumnProfiles.column(column).sourceType("BIGINT").cardinality(100L)
                .uniqueness(1.0).build();
    }
}
