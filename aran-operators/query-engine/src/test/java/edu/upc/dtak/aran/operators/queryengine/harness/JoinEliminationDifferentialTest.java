package edu.upc.dtak.aran.operators.queryengine.harness;

import edu.upc.dtak.aran.core.domain.ColumnProfile;
import edu.upc.dtak.aran.core.domain.ColumnProfiles;
import edu.upc.dtak.aran.operators.queryengine.DuckDbExecutor;
import edu.upc.dtak.aran.operators.queryengine.MappingCatalog;
import edu.upc.dtak.aran.operators.queryengine.MappingCatalog.ReferentialEdge;
import edu.upc.dtak.aran.operators.queryengine.MappingCatalog.Tier;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.nio.file.Path;
import java.util.List;
import java.util.Map;

import static edu.upc.dtak.aran.operators.queryengine.fixtures.RunningExample.ARTWORKS;
import static edu.upc.dtak.aran.operators.queryengine.fixtures.RunningExample.HAS_ARTIST;
import static edu.upc.dtak.aran.operators.queryengine.fixtures.RunningExample.IARTIST;
import static edu.upc.dtak.aran.operators.queryengine.fixtures.RunningExample.P_AID;
import static edu.upc.dtak.aran.operators.queryengine.fixtures.RunningExample.P_ID;
import static edu.upc.dtak.aran.operators.queryengine.fixtures.RunningExample.P_NAME;
import static edu.upc.dtak.aran.operators.queryengine.fixtures.RunningExample.P_TITLE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * Join elimination against the join it replaces: one query over one catalog and one pair of
 * snapshots, planned and run with the rule installed and without it. The rule may only change
 * the plan; a row that differs is a wrong answer.
 *
 * <p>The catalog always carries what the rule's first gates ask for — a DECLARED edge
 * {@code Artworks.artist_id → IArtist.id} and an exact profiled key on {@code id} — so each
 * case isolates what the wrappers, the column types or the constraints do to the join.
 * {@code AranJoinRemoveRuleTest} covers the tier and key gates.
 */
class JoinEliminationDifferentialTest {

    private static final String IDENTITY = "SELECT * FROM ${SNAPSHOT}";
    private static final String TITLES =
            "SELECT Artworks.title FROM Artworks -[hasArtist]-> IArtist";
    private static final String XSD = "http://www.w3.org/2001/XMLSchema#";
    private static final Map<String, String> INTEGER_FK = Map.of(P_AID, XSD + "integer");
    private static final Map<String, String> INTEGER_KEY = Map.of(P_ID, XSD + "integer");

    /** Every artwork's key has a partner in the artist snapshot, or is NULL: the key holds. */
    private static final String ARTWORKS_ROWS =
            "[{\"title\":\"Guernica\",\"artist_id\":1},"
            + " {\"title\":\"Convergence\",\"artist_id\":2},"
            + " {\"title\":\"Orphan\",\"artist_id\":null}]";
    private static final String ARTIST_ROWS =
            "[{\"id\":1,\"name\":\"Picasso\"}, {\"id\":2,\"name\":\"Pollock\"}]";

    /** The same two tables with text keys {@code 1} and {@code second}, for the typed cases. */
    private static String artworksKeyed(String second) {
        return "[{\"title\":\"Guernica\",\"artist_id\":\"1\"},"
                + " {\"title\":\"Convergence\",\"artist_id\":\"" + second + "\"}]";
    }

    private static String artistsKeyed(String second) {
        return "[{\"id\":\"1\",\"name\":\"Picasso\"}, {\"id\":\"" + second
                + "\",\"name\":\"Pollock\"}]";
    }

    /** One differential: what the rule did to the plan, and the rows with and without it. */
    private record Differential(boolean eliminated, List<List<Object>> rows,
                                List<List<Object>> joinRows, String plan) {

        Differential returnsTheJoinsRows() {
            assertThat(rows).as(plan).containsExactlyInAnyOrderElementsOf(joinRows);
            return this;
        }

        Differential keepsTheJoin() {
            assertThat(eliminated).as("the join must stay:%n%s", plan).isFalse();
            return this;
        }

        Differential removesTheJoin() {
            assertThat(eliminated).as("the join should go:%n%s", plan).isTrue();
            return this;
        }
    }

    /** The two source views a case varies; everything else in the catalog is fixed. */
    private record Sides(MappingCatalog.SourceView artworks, MappingCatalog.SourceView artist) {

        /** Integer keys under raw column names: the wrapper publishes {@code id} as {@code id}. */
        static Sides of(String artworksWrapper, String artistWrapper) {
            return typed(artworksWrapper, artistWrapper, INTEGER_FK, INTEGER_KEY);
        }

        /** The key profiled over a BIGINT column, so a case about types isolates the types. */
        static Sides typed(String artworksWrapper, String artistWrapper,
                           Map<String, String> artworksTypes, Map<String, String> artistTypes) {
            return typed(artworksWrapper, artistWrapper, artworksTypes, artistTypes, "BIGINT");
        }

        static Sides typed(String artworksWrapper, String artistWrapper,
                           Map<String, String> artworksTypes, Map<String, String> artistTypes,
                           String keyStoredAs) {
            return new Sides(
                    new MappingCatalog.SourceView("art", artworksWrapper,
                            Map.of(P_TITLE, "title", P_AID, "artist_id"), 1000L, List.of(), "",
                            artworksTypes),
                    new MappingCatalog.SourceView("artist", artistWrapper,
                            Map.of(P_ID, "id", P_NAME, "name"), 100L,
                            List.of(exactKey("id", keyStoredAs)), "", artistTypes));
        }

        /**
         * As bootstrap writes a flat source: the wrapper publishes each snapshot column under
         * its property IRI, and {@code nx:sourceRef} ({@code artistRefs}) records which column
         * that is.
         */
        static Sides bootstrapped(String artistWrapper, Map<String, String> artistRefs) {
            return new Sides(
                    new MappingCatalog.SourceView("art",
                            "SELECT \"title\" AS \"" + P_TITLE + "\", \"artist_id\" AS \"" + P_AID
                                    + "\" FROM ${SNAPSHOT}",
                            Map.of(P_TITLE, P_TITLE, P_AID, P_AID), 1000L, List.of(), "",
                            INTEGER_FK, Map.of("title", P_TITLE, "artist_id", P_AID), null),
                    new MappingCatalog.SourceView("artist", artistWrapper,
                            Map.of(P_ID, P_ID, P_NAME, P_NAME), 100L,
                            List.of(exactKey(P_ID, "BIGINT")), "",
                            INTEGER_KEY, artistRefs, null));
        }

        MappingCatalog catalog() {
            return new MappingCatalog(
                    Map.of(ARTWORKS, new MappingCatalog.IntegratedClass(ARTWORKS, List.of(artworks)),
                            IARTIST, new MappingCatalog.IntegratedClass(IARTIST, List.of(artist))),
                    List.of(new MappingCatalog.JoinProperty(HAS_ARTIST, ARTWORKS, IARTIST, P_AID, P_ID)),
                    List.of(),
                    List.of(new ReferentialEdge(ARTWORKS, List.of(P_AID), IARTIST, List.of(P_ID),
                            Tier.DECLARED)),
                    "v1");
        }
    }

    private static final Map<String, String> ARTIST_REFS = Map.of("id", P_ID, "name", P_NAME);
    private static final String BOOTSTRAPPED_ARTIST =
            "SELECT \"id\" AS \"" + P_ID + "\", \"name\" AS \"" + P_NAME + "\" FROM ${SNAPSHOT}";

    /** Exact key evidence over a column the copy stores as {@code storedAs}. */
    private static ColumnProfile exactKey(String column, String storedAs) {
        return ColumnProfiles.column(column).sourceType(storedAs).cardinality(100L)
                .uniqueness(1.0).subject("SNAPSHOT").build();
    }

    private static Differential run(Sides sides) throws Exception {
        return run(sides, ARTWORKS_ROWS, ARTIST_ROWS, Map.of(), TITLES);
    }

    private static Differential run(Sides sides, String artworksRows, String artistRows,
                                    Map<String, List<String>> enforced, String oql)
            throws Exception {
        MappingCatalog catalog = sides.catalog();
        try (QueryHarness with = QueryHarness.withJoinElimination();
             QueryHarness without = new QueryHarness()) {
            DuckDbExecutor.SnapshotResolver resolver = resolver(with, artworksRows, artistRows);
            QueryHarness.Outcome rewritten = with.run(catalog, resolver, enforced, oql);
            QueryHarness.Outcome joined = without.run(catalog, resolver, enforced, oql);
            assertThat(eliminated(joined)).as("the shipped planner keeps the join").isFalse();
            return new Differential(eliminated(rewritten), rewritten.result().rows(),
                    joined.result().rows(), rewritten.optimizedPlan());
        }
    }

    private static DuckDbExecutor.SnapshotResolver resolver(QueryHarness h, String artworksRows,
                                                            String artistRows) throws Exception {
        Path artworks = h.writeJson("art", artworksRows);
        Path artist = h.writeJson("artist", artistRows);
        return ds -> switch (ds) {
            case "art" -> "read_json_auto('" + artworks.toAbsolutePath() + "')";
            case "artist" -> "read_json_auto('" + artist.toAbsolutePath() + "')";
            default -> throw new IllegalArgumentException("Unknown dataset: " + ds);
        };
    }

    private static boolean eliminated(QueryHarness.Outcome outcome) {
        String shape = outcome.shape().toCompactString();
        return !shape.contains("JOIN[") && !shape.contains("u_artist_IArtist");
    }

    // ── What the rule is for ────────────────────────────────────────────────────

    @Test
    @DisplayName("wrappers that hand the snapshot over lose the join, NULL keys and all")
    void identityWrappersLoseTheJoin() throws Exception {
        Differential d = run(Sides.of(IDENTITY, IDENTITY)).removesTheJoin().returnsTheJoinsRows();
        assertThat(d.rows()).containsExactlyInAnyOrder(
                List.<Object>of("Guernica"), List.<Object>of("Convergence"));
    }

    @Test
    @DisplayName("a bootstrapped source, each column published under its property IRI, loses the join")
    void bootstrappedWrappersLoseTheJoin() throws Exception {
        run(Sides.bootstrapped(BOOTSTRAPPED_ARTIST, ARTIST_REFS))
                .removesTheJoin().returnsTheJoinsRows();
    }

    @Test
    @DisplayName("the referenced class named first loses the join all the same")
    void theCommutedJoinIsRemovedToo() throws Exception {
        run(Sides.of(IDENTITY, IDENTITY), ARTWORKS_ROWS, ARTIST_ROWS, Map.of(),
                "SELECT Artworks.title FROM IArtist -[hasArtist]-> Artworks")
                .removesTheJoin().returnsTheJoinsRows();
    }

    @Test
    @DisplayName("a referencing wrapper that filters still loses the join: its dropped rows are gone from both plans")
    void aFilterOnTheReferencingSideIsHarmless() throws Exception {
        run(Sides.of("SELECT * FROM ${SNAPSHOT} WHERE \"title\" <> 'Guernica'", IDENTITY))
                .removesTheJoin().returnsTheJoinsRows();
    }

    @Test
    @DisplayName("an enforced constraint on the referencing class still loses the join")
    void aConstraintOnTheReferencingSideIsHarmless() throws Exception {
        run(Sides.of(IDENTITY, IDENTITY), ARTWORKS_ROWS, ARTIST_ROWS,
                Map.of(ARTWORKS, List.of("title <> 'Guernica'")), TITLES)
                .removesTheJoin().returnsTheJoinsRows();
    }

    // ── The referenced side drops or merges rows ────────────────────────────────

    @ParameterizedTest(name = "{0}")
    @DisplayName("a referenced wrapper that can drop, merge or repeat rows keeps the join")
    @ValueSource(strings = {
        "SELECT * FROM ${SNAPSHOT} WHERE \"name\" <> 'Pollock'",
        "SELECT * FROM ${SNAPSHOT} LIMIT 1",
        "SELECT \"id\", \"name\" FROM ${SNAPSHOT} ORDER BY \"id\" LIMIT 1",
        "SELECT \"id\", MIN(\"name\") AS \"name\" FROM ${SNAPSHOT} GROUP BY \"id\""
                + " HAVING MIN(\"name\") <> 'Pollock'",
        "SELECT \"id\", \"name\" FROM ${SNAPSHOT} UNION ALL SELECT \"id\", \"name\" FROM ${SNAPSHOT}",
        "SELECT s.\"id\", s.\"name\" FROM ${SNAPSHOT} s JOIN ${SNAPSHOT} t"
                + " ON s.\"id\" = t.\"id\" AND t.\"name\" <> 'Pollock'",
        "SELECT \"id\", \"name\" FROM (SELECT * FROM ${SNAPSHOT} WHERE \"name\" <> 'Pollock') x",
    })
    void aReferencedWrapperThatChangesTheRowsKeepsTheJoin(String artistWrapper) throws Exception {
        run(Sides.of(IDENTITY, artistWrapper)).keepsTheJoin().returnsTheJoinsRows();
    }

    @Test
    @DisplayName("a constraint that looks always true on a nullable referenced column keeps the join: it drops the NULL rows")
    void aTautologyOnANullableReferencedColumnKeepsTheJoin() throws Exception {
        run(Sides.of(IDENTITY, IDENTITY), ARTWORKS_ROWS,
                "[{\"id\":1,\"name\":\"Picasso\"}, {\"id\":2,\"name\":null}]",
                Map.of(IARTIST, List.of("name = name")), TITLES)
                .keepsTheJoin().returnsTheJoinsRows();
    }

    // ── A key column that is not the snapshot's own ─────────────────────────────

    @ParameterizedTest(name = "{0}")
    @DisplayName("a referenced wrapper that computes its key, or publishes another column under its name, keeps the join")
    @ValueSource(strings = {
        "SELECT \"id\" + 1 AS \"id\", \"name\" FROM ${SNAPSHOT}",
        "SELECT CASE WHEN \"name\" = 'Pollock' THEN NULL ELSE \"id\" END AS \"id\", \"name\""
                + " FROM ${SNAPSHOT}",
        "SELECT 99 AS \"id\", \"name\" FROM ${SNAPSHOT}",
        // The exact-key profile is on snapshot column "id"; this hands "name" over as id.
        "SELECT \"name\" AS \"id\", \"id\" AS \"name\" FROM ${SNAPSHOT}",
        // DuckDB matches names without regard to case and binds the first: the view above
        // asks for "id" and gets the column published as "ID", which is name.
        "SELECT \"name\" AS \"ID\", \"id\", \"name\" FROM ${SNAPSHOT}",
    })
    void aReferencedKeyThatIsNotTheSnapshotsOwnKeepsTheJoin(String artistWrapper) throws Exception {
        run(Sides.of(IDENTITY, artistWrapper)).keepsTheJoin().returnsTheJoinsRows();
    }

    @ParameterizedTest(name = "{0}")
    @DisplayName("a referencing wrapper that computes its key, or renames columns by position, keeps the join")
    @ValueSource(strings = {
        "SELECT \"title\", \"artist_id\" + 1 AS \"artist_id\" FROM ${SNAPSHOT}",
        "SELECT \"title\", \"artist_id\" + 1 AS \"ARTIST_ID\", \"artist_id\" FROM ${SNAPSHOT}",
        // The snapshot's columns are (title, artist_id): this names title "artist_id". The
        // planner's own relation lists its columns in sorted order, where it reads as no change.
        "SELECT t.\"title\", t.\"artist_id\" FROM ${SNAPSHOT} AS t(\"artist_id\", \"title\")",
    })
    void aReferencingKeyThatIsNotTheSnapshotsOwnKeepsTheJoin(String artworksWrapper) throws Exception {
        run(Sides.of(artworksWrapper, IDENTITY)).keepsTheJoin().returnsTheJoinsRows();
    }

    @ParameterizedTest(name = "{0}")
    @DisplayName("only a SELECT straight off the snapshot is read: a sub-query or a CTE keeps the join, harmless or not")
    @ValueSource(strings = {
        "SELECT \"id\", \"name\" FROM (SELECT * FROM ${SNAPSHOT}) x",
        "WITH x AS (SELECT * FROM ${SNAPSHOT}) SELECT \"id\", \"name\" FROM x",
    })
    void aWrapperThatIsNotAFlatSelectKeepsTheJoin(String artistWrapper) throws Exception {
        run(Sides.of(IDENTITY, artistWrapper)).keepsTheJoin().returnsTheJoinsRows();
    }

    @Test
    @DisplayName("a bootstrapped wrapper edited to publish another column under the key's property keeps the join")
    void aBootstrappedWrapperPublishingAnotherColumnAsTheKeyKeepsTheJoin() throws Exception {
        run(Sides.bootstrapped("SELECT \"name\" AS \"" + P_ID + "\", \"id\" AS \"" + P_NAME
                + "\" FROM ${SNAPSHOT}", ARTIST_REFS)).keepsTheJoin().returnsTheJoinsRows();
    }

    @Test
    @DisplayName("a property the schema records two snapshot columns for keeps the join: the key evidence is about one of them")
    void aPropertyWithTwoRecordedColumnsKeepsTheJoin() throws Exception {
        run(Sides.bootstrapped(BOOTSTRAPPED_ARTIST, Map.of("id", P_ID, "name", P_ID)))
                .keepsTheJoin().returnsTheJoinsRows();
    }

    @Test
    @DisplayName("a referenced wrapper without its key column fails the same way with the rule and without it")
    void aWrapperWithoutItsKeyFailsEitherWay() {
        Sides sides = Sides.of(IDENTITY, "SELECT \"name\" FROM ${SNAPSHOT}");
        assertThatThrownBy(() -> run(sides)).hasMessageContaining("\"id\" not found");
        assertThatThrownBy(() -> {
            try (QueryHarness without = new QueryHarness()) {
                without.run(sides.catalog(), resolver(without, ARTWORKS_ROWS, ARTIST_ROWS), TITLES);
            }
        }).hasMessageContaining("\"id\" not found");
    }

    // ── Key types: only integers keep the source's equality in the copy and the cast ──

    @Test
    @DisplayName("text keys keep the join: the copy of a numeric key is text, where 1.50 is not 1.5")
    void textKeysKeepTheJoin() throws Exception {
        // In the source the reference 1.50 has its row, 1.5. As text in the copy it has none.
        Differential d = run(Sides.typed(IDENTITY, IDENTITY, Map.of(), Map.of()),
                artworksKeyed("1.50"), artistsKeyed("1.5"), Map.of(), TITLES)
                .keepsTheJoin().returnsTheJoinsRows();
        assertThat(d.rows()).containsExactly(List.<Object>of("Guernica"));
    }

    @Test
    @DisplayName("decimal keys keep the join: the view's cast rounds two keys that differ past the ninth digit into one")
    void decimalKeysKeepTheJoin() throws Exception {
        Differential d = run(Sides.typed(IDENTITY, IDENTITY,
                        Map.of(P_AID, XSD + "decimal"), Map.of(P_ID, XSD + "decimal")),
                "[{\"title\":\"Guernica\",\"artist_id\":\"1.0000000001\"}]",
                "[{\"id\":\"1.0000000001\",\"name\":\"Picasso\"},"
                        + " {\"id\":\"1.0000000002\",\"name\":\"Pollock\"}]",
                Map.of(), TITLES)
                .keepsTheJoin().returnsTheJoinsRows();
        assertThat(d.rows()).hasSize(2);
    }

    @Test
    @DisplayName("a decimal key against an integer key keeps the join: 2.5 stays 2.5 under one cast and becomes 3 under the other")
    void keysOfDifferentNumericTypesKeepTheJoin() throws Exception {
        run(Sides.typed(IDENTITY, IDENTITY, Map.of(P_AID, XSD + "decimal"), INTEGER_KEY),
                artworksKeyed("2.5"), artistsKeyed("2.5"), Map.of(), TITLES)
                .keepsTheJoin().returnsTheJoinsRows();
    }

    @Test
    @DisplayName("an integer key against a text one keeps the join, whichever side is the integer")
    void anIntegerKeyAgainstATextOneKeepsTheJoin() throws Exception {
        // Planned, not run: DuckDB refuses to compare the two columns in either plan.
        for (Sides sides : List.of(
                Sides.typed(IDENTITY, IDENTITY, Map.of(), INTEGER_KEY),
                Sides.typed(IDENTITY, IDENTITY, INTEGER_FK, Map.of()))) {
            try (QueryHarness with = QueryHarness.withJoinElimination()) {
                QueryHarness.Outcome planned = with.plan(sides.catalog(), TITLES);
                assertThat(eliminated(planned)).as(planned.optimizedPlan()).isFalse();
            }
        }
    }

    @Test
    @DisplayName("an integer key stored as text keeps the join: 1 and 01 are two keys to the profile and one to the join")
    void anIntegerKeyStoredAsTextKeepsTheJoin() throws Exception {
        Differential d = run(Sides.typed(IDENTITY, IDENTITY, INTEGER_FK, INTEGER_KEY, "VARCHAR"),
                "[{\"title\":\"Guernica\",\"artist_id\":\"1\"}]", artistsKeyed("01"),
                Map.of(), TITLES)
                .keepsTheJoin().returnsTheJoinsRows();
        assertThat(d.rows()).containsExactly(List.<Object>of("Guernica"), List.<Object>of("Guernica"));
    }

    @Test
    @DisplayName("a referencing cell that does not cast is NULL in both plans, and the join still goes")
    void aDirtyReferencingCellLosesTheJoin() throws Exception {
        Differential d = run(Sides.of(IDENTITY, IDENTITY), artworksKeyed("x2"), ARTIST_ROWS,
                Map.of(), TITLES)
                .removesTheJoin().returnsTheJoinsRows();
        assertThat(d.rows()).containsExactly(List.<Object>of("Guernica"));
    }

    // ── What no gate can see ────────────────────────────────────────────────────

    @Test
    @DisplayName("a declared key the copies do not obey returns a row the join drops: why the rule is opt-in")
    void aKeyTheCopiesDoNotObeyIsTheAcceptedRisk() throws Exception {
        String withGhost = ARTWORKS_ROWS.replace("]", ", {\"title\":\"Ghost\",\"artist_id\":9}]");
        Differential d = run(Sides.of(IDENTITY, IDENTITY), withGhost, ARTIST_ROWS, Map.of(), TITLES)
                .removesTheJoin();
        assertThat(d.rows()).contains(List.<Object>of("Ghost"));
        assertThat(d.joinRows()).doesNotContain(List.<Object>of("Ghost"));
    }
}
