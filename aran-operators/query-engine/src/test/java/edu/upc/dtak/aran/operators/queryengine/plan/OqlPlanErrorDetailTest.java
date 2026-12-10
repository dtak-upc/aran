package edu.upc.dtak.aran.operators.queryengine.plan;

import edu.upc.dtak.aran.operators.queryengine.MappingCatalog;
import edu.upc.dtak.aran.operators.queryengine.oql.OqlParser;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowableOfType;

/**
 * W-B2: a planner refusal names the token it is about and, where the model has an answer, the
 * names that would have resolved — as fields, beside a message that stays byte-identical (the
 * docs' error table and the e2e suite quote it).
 */
class OqlPlanErrorDetailTest {

    private static final String NS = "http://ex.com/";
    private static final String ARTWORKS = NS + "Artworks";
    private static final String IARTIST = NS + "IArtist";
    private static final String P_TITLE = NS + "title";
    private static final String P_YEAR = NS + "year";
    private static final String P_AID = NS + "artist_id";
    private static final String P_ID = NS + "id";
    private static final String P_NAME = NS + "name";

    private static MappingCatalog catalog() {
        var artworks = new MappingCatalog.IntegratedClass(ARTWORKS, List.of(
                new MappingCatalog.SourceView("ds1", "SELECT 1",
                        Map.of(P_TITLE, "title", P_YEAR, "year", P_AID, "artist_id"), 0L, List.of(), "",
                        Map.of(P_YEAR, "http://www.w3.org/2001/XMLSchema#integer"))));
        var iartist = new MappingCatalog.IntegratedClass(IARTIST, List.of(
                new MappingCatalog.SourceView("ds2", "SELECT 1", Map.of(P_ID, "id", P_NAME, "name"))));
        return new MappingCatalog(
                new java.util.LinkedHashMap<>(Map.of(ARTWORKS, artworks, IARTIST, iartist)),
                List.of(new MappingCatalog.JoinProperty(NS + "hasArtist", ARTWORKS, IARTIST, P_AID, P_ID)),
                List.of(), "v1");
    }

    private static OqlPlanner.OqlPlanException refusal(String oql) {
        return catchThrowableOfType(OqlPlanner.OqlPlanException.class,
                () -> new OqlPlanner(catalog()).lower(OqlParser.parse(oql)));
    }

    @Test
    @DisplayName("W-B2: an unknown class names itself and the classes that exist; the message is unchanged")
    void unknownClass() {
        OqlPlanner.OqlPlanException e = refusal("SELECT Artwork.title");

        assertThat(e.getMessage()).startsWith("Unknown class 'Artwork'. Available: ");
        assertThat(e.token()).isEqualTo("Artwork");
        assertThat(e.alternatives()).containsExactlyInAnyOrder("Artworks", "IArtist");
        assertThat(e.stage()).isEqualTo("plan");
    }

    @Test
    @DisplayName("W-B2: an unknown property names itself and the class's properties")
    void unknownProperty() {
        OqlPlanner.OqlPlanException e = refusal("SELECT Artworks.titel");

        assertThat(e.getMessage()).isEqualTo(
                "Class 'Artworks' has no property 'titel'. Available: artist_id, title, year");
        assertThat(e.token()).isEqualTo("titel");
        assertThat(e.alternatives()).containsExactly("artist_id", "title", "year");
    }

    @Test
    @DisplayName("W-B2: an unknown join property names itself and the join properties that exist")
    void unknownJoinProperty() {
        OqlPlanner.OqlPlanException e = refusal("SELECT Artworks.title FROM Artworks -[hasArtst]-> IArtist");

        assertThat(e.getMessage()).isEqualTo("Unknown join property 'hasArtst'. Available: hasArtist");
        assertThat(e.token()).isEqualTo("hasArtst");
        assertThat(e.alternatives()).containsExactly("hasArtist");
    }

    @Test
    @DisplayName("W-B2: a class outside FROM is the lowering's refusal, offering the classes in scope in path order")
    void classOutsideFrom() {
        OqlPlanner.OqlPlanException e = refusal("SELECT IArtist.name FROM Artworks");

        assertThat(e.getMessage()).isEqualTo(
                "class 'IArtist' referenced in SELECT is not in FROM; known classes: [Artworks]");
        assertThat(e.token()).isEqualTo("IArtist");
        assertThat(e.alternatives()).containsExactly("Artworks");
        assertThat(e.stage()).isEqualTo("lower");
    }

    @Test
    @DisplayName("W-B2: a literal that does not convert is the token, as the query wrote it")
    void literalThatDoesNotConvert() {
        OqlPlanner.OqlPlanException e = refusal("SELECT Artworks.title WHERE Artworks.year = 'soon'");

        assertThat(e.getMessage()).isEqualTo("Column 'Artworks.year': literal 'soon' is not a valid BIGINT value.");
        assertThat(e.token()).isEqualTo("'soon'");
        assertThat(e.alternatives()).isEmpty();
    }

    @Test
    @DisplayName("a HAVING aggregate is named Class.property as the query wrote it, never by the planner's alias")
    void havingAggregateNamesTheClass() {
        OqlPlanner.OqlPlanException literal = refusal("SELECT Artworks.title, SUM(Artworks.year) FROM Artworks"
                + " GROUP BY Artworks.title HAVING SUM(Artworks.year) > 'lots'");
        assertThat(literal.getMessage())
                .isEqualTo("Column 'SUM(Artworks.year)': literal 'lots' is not a valid BIGINT value.");

        OqlPlanner.OqlPlanException missing = refusal("SELECT Artworks.title, COUNT(*) FROM Artworks"
                + " GROUP BY Artworks.title HAVING AVG(Artworks.year) > 1");
        assertThat(missing.getMessage())
                .isEqualTo("HAVING references aggregate 'AVG(Artworks.year)' that is not in the SELECT list.");
    }

    @Test
    @DisplayName("W-B2: a bare ORDER BY alias that names no output offers the outputs that exist")
    void bareOrderByAlias() {
        OqlPlanner.OqlPlanException e = refusal(
                "SELECT Artworks.title, COUNT(*) AS n FROM Artworks GROUP BY Artworks.title ORDER BY m");

        assertThat(e.getMessage()).isEqualTo("ORDER BY 'm' does not name a SELECT output; available: [title, n]");
        assertThat(e.token()).isEqualTo("m");
        assertThat(e.alternatives()).containsExactly("title", "n");
    }

    @Test
    @DisplayName("W-B2: a refusal with nothing to name carries neither a token nor alternatives")
    void havingWithoutGroups() {
        OqlPlanner.OqlPlanException e = refusal("SELECT Artworks.title FROM Artworks HAVING COUNT(*) > 5");

        assertThat(e.token()).isNull();
        assertThat(e.alternatives()).isEmpty();
    }

    @Test
    @DisplayName("a name written as a quoted identifier is the token without its quotes; a string literal keeps its own")
    void quotedIdentifierTokenIsUnquoted() {
        // The docs and the client's did-you-mean both rely on this: the token is what the parser
        // handed the planner (a quoted identifier's text), not a slice of the source string.
        OqlPlanner.OqlPlanException e = refusal("SELECT \"Artwork\".title");

        assertThat(e.getMessage()).startsWith("Unknown class 'Artwork'. Available: ");
        assertThat(e.token()).isEqualTo("Artwork");
    }

    @Test
    @DisplayName("a path step with the same class at both ends is the lowering's refusal, stage lower")
    void selfJoinPathStepIsLower() {
        OqlPlanner.OqlPlanException e = refusal("SELECT Artworks.title FROM Artworks -[hasArtist]-> Artworks");

        assertThat(e.getMessage()).startsWith("self-join is not supported: class 'Artworks'");
        assertThat(e.stage()).isEqualTo("lower");
    }

    @Test
    @DisplayName("a join property that joins a class to itself is the planner's refusal, stage plan — not lower")
    void selfJoinPropertyIsPlan() {
        var artists = new MappingCatalog.IntegratedClass(IARTIST, List.of(
                new MappingCatalog.SourceView("ds2", "SELECT 1", Map.of(P_ID, "id", P_NAME, "name"))));
        var artworks = new MappingCatalog.IntegratedClass(ARTWORKS, List.of(
                new MappingCatalog.SourceView("ds1", "SELECT 1", Map.of(P_TITLE, "title", P_AID, "artist_id"))));
        MappingCatalog selfJoining = new MappingCatalog(
                new java.util.LinkedHashMap<>(Map.of(ARTWORKS, artworks, IARTIST, artists)),
                List.of(new MappingCatalog.JoinProperty(NS + "hasArtist", ARTWORKS, IARTIST, P_AID, P_ID),
                        new MappingCatalog.JoinProperty(NS + "mentors", IARTIST, IARTIST, P_ID, P_ID)),
                List.of(), "v1");

        OqlPlanner.OqlPlanException e = catchThrowableOfType(OqlPlanner.OqlPlanException.class,
                () -> new OqlPlanner(selfJoining).lower(
                        OqlParser.parse("SELECT Artworks.title FROM Artworks -[mentors]-> IArtist")));

        assertThat(e.getMessage()).isEqualTo(
                "Join property 'mentors' joins 'IArtist' to itself; OQL does not support self-joins.");
        assertThat(e.token()).isEqualTo("mentors");
        assertThat(e.stage()).isEqualTo("plan");
    }
}
