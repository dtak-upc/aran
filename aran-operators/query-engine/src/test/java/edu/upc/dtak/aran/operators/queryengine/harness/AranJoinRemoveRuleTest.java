package edu.upc.dtak.aran.operators.queryengine.harness;

import edu.upc.dtak.aran.core.domain.ColumnProfile;
import edu.upc.dtak.aran.core.domain.ColumnProfiles;
import edu.upc.dtak.aran.core.source.HarvestedColumnProfiles;
import edu.upc.dtak.aran.operators.queryengine.DuckDbExecutor;
import edu.upc.dtak.aran.operators.queryengine.MappingCatalog;
import edu.upc.dtak.aran.operators.queryengine.MappingCatalog.ReferentialEdge;
import edu.upc.dtak.aran.operators.queryengine.MappingCatalog.Tier;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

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

/**
 * The differentials that prove {@link edu.upc.dtak.aran.operators.queryengine.plan.AranRules}'
 * trust-tier-gated join elimination — Phase 4B's payoff and its correctness spine.
 *
 * <p>The rule is a deployment's opt-in, so every test but the one that pins the shipped default
 * plans with it installed ({@link QueryHarness#withJoinElimination()}).
 *
 * <p>Every test uses one query shape, {@code SELECT Artworks.title FROM Artworks -[hasArtist]->
 * IArtist} (IArtist projection-unused), over one two-class model, and flips exactly one fact:
 *
 * <ol>
 *   <li>(a) a DECLARED FK + IArtist.id exact-verified key → the join is eliminated (IArtist's scan
 *       is dropped) and the executed rows are identical to the non-eliminated plan;</li>
 *   <li>(b) the SAME shape but the edge is only HYPOTHESIS (an accepted join, no declared FK) → no
 *       elimination — the trust-tier proof;</li>
 *   <li>(c) DECLARED, but an IArtist column IS projected → no elimination;</li>
 *   <li>(d) DECLARED, but IArtist.id is not an exact key (only a HARVESTED/pg_stats-approximate one)
 *       → no elimination — the exact-key gate and the Task-3 HARVESTED exclusion, end to end;</li>
 *   <li>(e) DECLARED and an exact key, but IArtist drops rows — an enforced denial constraint,
 *       or a wrapper that filters — → no elimination: the join against the view loses the
 *       artworks whose artist the view dropped, and a plan without it would return them.</li>
 * </ol>
 *
 * <p>The gates on the key columns themselves — computed or renamed by a wrapper, or of two
 * types — are in {@code JoinEliminationDifferentialTest}, which runs every case with the rule
 * and without it.
 */
class AranJoinRemoveRuleTest {

    private static final String PROJECT_A_ONLY =
            "SELECT Artworks.title FROM Artworks -[hasArtist]-> IArtist";
    /** Both key columns are integers: the only keys the rule removes a join over. */
    private static final String XSD_INTEGER = "http://www.w3.org/2001/XMLSchema#integer";
    private static final String PROJECT_B_TOO =
            "SELECT Artworks.title, IArtist.name AS artist FROM Artworks -[hasArtist]-> IArtist";

    // ── Knobs ──────────────────────────────────────────────────────────────────

    private enum KeyKind {
        /** IArtist.id is an exact freyja unique key (SNAPSHOT, uniqueness 1.0). */
        EXACT,
        /** IArtist.id looks unique but only via pg_stats (HARVESTED) — never a verified key. */
        HARVESTED_APPROX,
        /** IArtist.id is not profiled at all. */
        NONE
    }

    /**
     * Artworks(art) 1000 rows, referencing IArtist(artist) 100 rows via hasArtist
     * (artist_id → id). The HYPOTHESIS edge always exists (the accepted join the OQL needs to
     * plan); {@code declared} adds the same edge again at {@code DECLARED} tier.
     */
    private static MappingCatalog catalog(boolean declared, KeyKind key) {
        return catalog(declared, key, "SELECT * FROM ${SNAPSHOT}");
    }

    private static MappingCatalog catalog(boolean declared, KeyKind key, String artistWrapper) {
        var artworks = new MappingCatalog.IntegratedClass(ARTWORKS, List.of(
                new MappingCatalog.SourceView("art", "SELECT * FROM ${SNAPSHOT}",
                        Map.of(P_TITLE, "title", P_AID, "artist_id"), 1000L, List.of(), "",
                        Map.of(P_AID, XSD_INTEGER))));
        List<ColumnProfile> artistProfiles = switch (key) {
            case EXACT -> List.of(profile("id", 1.0, "SNAPSHOT"));
            case HARVESTED_APPROX -> List.of(profile("id", 1.0, HarvestedColumnProfiles.SUBJECT));
            case NONE -> List.of();
        };
        var iartist = new MappingCatalog.IntegratedClass(IARTIST, List.of(
                new MappingCatalog.SourceView("artist", artistWrapper,
                        Map.of(P_ID, "id", P_NAME, "name"), 100L, artistProfiles, "",
                        Map.of(P_ID, XSD_INTEGER))));
        var hasArtist = new MappingCatalog.JoinProperty(HAS_ARTIST, ARTWORKS, IARTIST, P_AID, P_ID);
        List<ReferentialEdge> declaredEdges = declared
                ? List.of(new ReferentialEdge(ARTWORKS, List.of(P_AID), IARTIST, List.of(P_ID), Tier.DECLARED))
                : List.of();
        return new MappingCatalog(
                Map.of(ARTWORKS, artworks, IARTIST, iartist),
                List.of(hasArtist), List.of(), declaredEdges, "v1");
    }

    private static ColumnProfile profile(String column, double uniqueness, String subject) {
        return ColumnProfiles.column(column).sourceType("BIGINT").cardinality(100L)
                .uniqueness(uniqueness).subject(subject).build();
    }

    private static boolean eliminated(PlanShapeText shape) {
        return !shape.text.contains("JOIN[") && !shape.text.contains("u_artist_IArtist");
    }

    /** Small wrapper so the assertion messages carry the whole shape, not a boolean. */
    private record PlanShapeText(String text) {}

    private static PlanShapeText shapeOf(MappingCatalog catalog, String oql) throws Exception {
        try (QueryHarness h = QueryHarness.withJoinElimination()) {
            return new PlanShapeText(h.plan(catalog, oql).shape().toCompactString());
        }
    }

    // ── The shipped default: the rule is not installed ───────────────────────────

    @Test
    @DisplayName("as shipped, a declared FK with an exact key keeps its join: elimination is opt-in")
    void theShippedPlannerKeepsTheJoin() throws Exception {
        try (QueryHarness h = new QueryHarness()) {
            PlanShapeText shape = new PlanShapeText(
                    h.plan(catalog(true, KeyKind.EXACT), PROJECT_A_ONLY).shape().toCompactString());
            assertThat(eliminated(shape))
                    .as("every gate passes, and the join must still be there:%n%s", shape.text)
                    .isFalse();
        }
    }

    // ── (a) DECLARED FK + exact key + B unprojected → eliminated ─────────────────

    @Test
    @DisplayName("(a) a declared FK with an exact key and an unprojected referenced side eliminates the join")
    void declaredFkExactKeyUnprojectedEliminatesTheJoin() throws Exception {
        PlanShapeText shape = shapeOf(catalog(true, KeyKind.EXACT), PROJECT_A_ONLY);
        assertThat(eliminated(shape))
                .as("the join and IArtist's scan must be gone:%n%s", shape.text)
                .isTrue();
        // The rewrite is σ(fk IS NOT NULL)(Artworks), not a bare scan — the NULL-rejecting filter
        // is what preserves the inner join's row-dropping semantics.
        assertThat(shape.text).contains("FILTER[").contains("u_art_Artworks");
    }

    @Test
    @DisplayName("(a) the eliminated plan returns exactly the rows the non-eliminated plan does")
    void declaredEliminationIsRowIdenticalToTheJoin() throws Exception {
        try (QueryHarness h = QueryHarness.withJoinElimination()) {
            // "Orphan" has a NULL artist_id: the inner join drops it, so the eliminated plan's
            // IS NOT NULL filter must drop it too — otherwise the rows would diverge.
            Path art = h.writeJson("art",
                    "[{\"title\":\"Guernica\",\"artist_id\":1},"
                    + " {\"title\":\"Convergence\",\"artist_id\":2},"
                    + " {\"title\":\"Orphan\",\"artist_id\":null}]");
            Path artist = h.writeJson("artist",
                    "[{\"id\":1,\"name\":\"Picasso\"}, {\"id\":2,\"name\":\"Pollock\"}]");
            DuckDbExecutor.SnapshotResolver resolver = ds -> switch (ds) {
                case "art" -> "read_json_auto('" + art.toAbsolutePath() + "')";
                case "artist" -> "read_json_auto('" + artist.toAbsolutePath() + "')";
                default -> throw new IllegalArgumentException("Unknown dataset: " + ds);
            };

            QueryHarness.Outcome declared = h.run(catalog(true, KeyKind.EXACT), resolver, PROJECT_A_ONLY);
            QueryHarness.Outcome hypothesis = h.run(catalog(false, KeyKind.EXACT), resolver, PROJECT_A_ONLY);

            // The differential only proves something if the two plans genuinely differ in shape.
            assertThat(eliminated(new PlanShapeText(declared.shape().toCompactString())))
                    .as("DECLARED plan eliminated:%n%s", declared.optimizedPlan()).isTrue();
            assertThat(eliminated(new PlanShapeText(hypothesis.shape().toCompactString())))
                    .as("HYPOTHESIS plan kept the join:%n%s", hypothesis.optimizedPlan()).isFalse();
            assertThat(declared.sql()).doesNotContain("u_artist_IArtist");
            assertThat(hypothesis.sql()).contains("u_artist_IArtist");

            // Identical rows — and the right ones: Orphan (NULL fk) is dropped by both.
            assertThat(declared.result().rows())
                    .containsExactlyInAnyOrderElementsOf(hypothesis.result().rows());
            assertThat(declared.result().rows())
                    .containsExactlyInAnyOrder(List.<Object>of("Guernica"), List.<Object>of("Convergence"));
        }
    }

    // ── (b) same shape, HYPOTHESIS edge → never eliminated (the spine) ────────────

    @Test
    @DisplayName("(b) a HYPOTHESIS edge (accepted join, no declared FK) is never eliminated")
    void hypothesisEdgeIsNeverEliminated() throws Exception {
        PlanShapeText hypothesis = shapeOf(catalog(false, KeyKind.EXACT), PROJECT_A_ONLY);
        assertThat(eliminated(hypothesis))
                .as("an accepted join is a guess and must keep its join:%n%s", hypothesis.text)
                .isFalse();
        // Byte-identical to the plan a catalog with no referential machinery at all produces: the
        // hypothesis edge changed nothing. (Same query, key present either way.)
        assertThat(hypothesis.text).contains("JOIN[inner").contains("u_art_Artworks").contains("u_artist_IArtist");
    }

    @Test
    @DisplayName("(b) the ONLY difference between eliminated and not is the tier — same catalog otherwise")
    void tierIsTheOnlyThingThatDecidesElimination() throws Exception {
        // catalog(true,…) and catalog(false,…) are identical but for the DECLARED edge: same
        // classes, same profiles, same accepted join. So a divergence in the plan can only be the
        // tier gate — this is the structural heart of the "never on a hypothesis" guarantee.
        PlanShapeText declared = shapeOf(catalog(true, KeyKind.EXACT), PROJECT_A_ONLY);
        PlanShapeText hypothesis = shapeOf(catalog(false, KeyKind.EXACT), PROJECT_A_ONLY);
        assertThat(eliminated(declared)).isTrue();
        assertThat(eliminated(hypothesis)).isFalse();
    }

    // ── (c) DECLARED but the referenced side is projected → not eliminated ────────

    @Test
    @DisplayName("(c) a declared FK does not eliminate the join when a referenced-side column is projected")
    void declaredButReferencedColumnProjectedKeepsTheJoin() throws Exception {
        PlanShapeText shape = shapeOf(catalog(true, KeyKind.EXACT), PROJECT_B_TOO);
        assertThat(eliminated(shape))
                .as("IArtist.name is selected, so IArtist cannot be dropped:%n%s", shape.text)
                .isFalse();
        assertThat(shape.text).contains("JOIN[inner").contains("u_artist_IArtist");
    }

    // ── (d) DECLARED but not an exact key → not eliminated ────────────────────────

    @Test
    @DisplayName("(d) a declared FK does not eliminate the join when the referenced side is only a HARVESTED-approximate key")
    void declaredButHarvestedApproxKeyKeepsTheJoin() throws Exception {
        PlanShapeText shape = shapeOf(catalog(true, KeyKind.HARVESTED_APPROX), PROJECT_A_ONLY);
        assertThat(eliminated(shape))
                .as("a pg_stats-approximate key is not exact, so the join must stay:%n%s", shape.text)
                .isFalse();
        assertThat(shape.text).contains("JOIN[inner").contains("u_artist_IArtist");
    }

    @Test
    @DisplayName("(d) a declared FK does not eliminate the join when the referenced side has no key at all")
    void declaredButNoKeyKeepsTheJoin() throws Exception {
        PlanShapeText shape = shapeOf(catalog(true, KeyKind.NONE), PROJECT_A_ONLY);
        assertThat(eliminated(shape))
                .as("no verified key on IArtist.id, so the join must stay:%n%s", shape.text)
                .isFalse();
        assertThat(shape.text).contains("JOIN[inner").contains("u_artist_IArtist");
    }

    // ── (e) DECLARED + exact key, but the referenced side drops rows → not eliminated ──

    private static final String ART_ROWS =
            "[{\"title\":\"Guernica\",\"artist_id\":1},"
            + " {\"title\":\"Convergence\",\"artist_id\":2},"
            + " {\"title\":\"Orphan\",\"artist_id\":null}]";
    private static final String ARTIST_ROWS =
            "[{\"id\":1,\"name\":\"Picasso\"}, {\"id\":2,\"name\":\"Pollock\"}]";

    private static DuckDbExecutor.SnapshotResolver artResolver(QueryHarness h) throws Exception {
        Path art = h.writeJson("art", ART_ROWS);
        Path artist = h.writeJson("artist", ARTIST_ROWS);
        return ds -> switch (ds) {
            case "art" -> "read_json_auto('" + art.toAbsolutePath() + "')";
            case "artist" -> "read_json_auto('" + artist.toAbsolutePath() + "')";
            default -> throw new IllegalArgumentException("Unknown dataset: " + ds);
        };
    }

    @Test
    @DisplayName("(e) an enforced constraint on the referenced class keeps the join: its quarantined rows take their artworks with them")
    void anEnforcedConstraintOnTheReferencedClassKeepsTheJoin() throws Exception {
        try (QueryHarness h = QueryHarness.withJoinElimination()) {
            DuckDbExecutor.SnapshotResolver resolver = artResolver(h);
            // Pollock is quarantined, so the join has no partner for Convergence and drops it.
            Map<String, List<String>> enforced = Map.of(IARTIST, List.of("name <> 'Pollock'"));

            QueryHarness.Outcome declared =
                    h.run(catalog(true, KeyKind.EXACT), resolver, enforced, PROJECT_A_ONLY);
            QueryHarness.Outcome hypothesis =
                    h.run(catalog(false, KeyKind.EXACT), resolver, enforced, PROJECT_A_ONLY);

            assertThat(eliminated(new PlanShapeText(declared.shape().toCompactString())))
                    .as("the referenced class drops rows, so its join must stay:%n%s",
                            declared.optimizedPlan())
                    .isFalse();
            assertThat(declared.result().rows())
                    .containsExactlyInAnyOrderElementsOf(hypothesis.result().rows());
            assertThat(declared.result().rows()).containsExactly(List.<Object>of("Guernica"));
        }
    }

    @Test
    @DisplayName("(e) an enforced constraint the planner cannot parse still keeps the join: it is enforced in the view all the same")
    void anUnparsedEnforcedConstraintStillKeepsTheJoin() throws Exception {
        // A scalar sub-query is one of the constructs the constraint probe refuses, so the class
        // gets no pulled-up predicate. The count as written is what the gate must read.
        Map<String, List<String>> enforced = Map.of(IARTIST,
                List.of("name <> (SELECT 'Pollock')"));
        try (QueryHarness h = QueryHarness.withJoinElimination()) {
            PlanShapeText shape = new PlanShapeText(h.plan(catalog(true, KeyKind.EXACT), enforced,
                    PROJECT_A_ONLY).shape().toCompactString());
            assertThat(eliminated(shape))
                    .as("an enforced constraint, parsed or not, keeps the join:%n%s", shape.text)
                    .isFalse();
        }
    }

    @Test
    @DisplayName("(e) a wrapper that filters the referenced class keeps the join, and the rows are the join's")
    void aFilteringWrapperOnTheReferencedClassKeepsTheJoin() throws Exception {
        String filtering = "SELECT * FROM ${SNAPSHOT} WHERE name <> 'Pollock'";
        try (QueryHarness h = QueryHarness.withJoinElimination()) {
            DuckDbExecutor.SnapshotResolver resolver = artResolver(h);

            QueryHarness.Outcome declared =
                    h.run(catalog(true, KeyKind.EXACT, filtering), resolver, PROJECT_A_ONLY);
            QueryHarness.Outcome hypothesis =
                    h.run(catalog(false, KeyKind.EXACT, filtering), resolver, PROJECT_A_ONLY);

            assertThat(eliminated(new PlanShapeText(declared.shape().toCompactString())))
                    .as("the wrapper drops Pollock, so the join must stay:%n%s",
                            declared.optimizedPlan())
                    .isFalse();
            assertThat(declared.result().rows())
                    .containsExactlyInAnyOrderElementsOf(hypothesis.result().rows());
            assertThat(declared.result().rows()).containsExactly(List.<Object>of("Guernica"));
        }
    }

    @Test
    @DisplayName("(e) a wrapper that limits, de-duplicates or cannot be planned keeps the join; one that selects the snapshot's columns does not")
    void onlyAPlainProjectionWrapperLetsTheJoinGo() throws Exception {
        for (String notProvablyAllRows : List.of(
                "SELECT * FROM ${SNAPSHOT} LIMIT 10",
                "SELECT DISTINCT \"id\", \"name\" FROM ${SNAPSHOT}",
                // DuckDB-only syntax: the probe cannot plan it, so it cannot vouch for it.
                "SELECT \"id\", \"name\" FROM ${SNAPSHOT} QUALIFY row_number() OVER () = 1")) {
            PlanShapeText shape = shapeOf(
                    catalog(true, KeyKind.EXACT, notProvablyAllRows), PROJECT_A_ONLY);
            assertThat(eliminated(shape)).as("%s%n%s", notProvablyAllRows, shape.text).isFalse();
        }
        PlanShapeText projection = shapeOf(catalog(true, KeyKind.EXACT,
                "SELECT \"id\", \"name\" FROM ${SNAPSHOT}"), PROJECT_A_ONLY);
        assertThat(eliminated(projection)).as(projection.text).isTrue();
    }
}
