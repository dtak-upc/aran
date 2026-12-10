package edu.upc.dtak.aran.core.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * The stored build-provenance document as the products API reads it (UI Tier D6): exactly what the
 * query engine wrote, nothing it did not, and never an exception.
 */
@DisplayName("BuildProvenance.parse — the stored document, read defensively")
class BuildProvenanceTest {

    private static final String DOC = """
            {"planning":{"productions":120000,"budget":100000,"elapsedMillis":4200,
              "degradation":"BEST_SO_FAR","tripped":"PRODUCTION_BUDGET","productionsByRule":{}},
             "leaves":[
              {"datasetId":"d1","datasetName":"people","repositoryName":"warehouse","read":"COPY",
               "snapshotId":"row-snap-2","copyAt":"2026-09-30T06:30:00Z","reason":"snapshot wins on cost: 20 <= 10"},
              {"datasetId":"d2","datasetName":"orders","repositoryName":"warehouse","read":"LIVE",
               "snapshotId":null,"copyAt":null,"reason":null}]}
            """;

    @Test
    @DisplayName("reads each leaf as live or a named copy with its age, and the planner's account with its degraded flag")
    void readsWhatTheEngineWrote() {
        BuildProvenance b = BuildProvenance.parse(DOC);

        assertThat(b).isNotNull();
        assertThat(b.leaves()).hasSize(2);
        BuildProvenance.Leaf copy = b.leaves().get(0);
        assertThat(copy.read()).isEqualTo(BuildProvenance.COPY);
        assertThat(copy.snapshotId()).isEqualTo("row-snap-2");
        assertThat(copy.copyAt()).isEqualTo(Instant.parse("2026-09-30T06:30:00Z"));
        assertThat(copy.reason()).startsWith("snapshot wins");
        BuildProvenance.Leaf live = b.leaves().get(1);
        assertThat(live.read()).isEqualTo(BuildProvenance.LIVE);
        assertThat(live.snapshotId()).isNull();
        assertThat(live.copyAt()).isNull();
        assertThat(b.planning()).isEqualTo(new BuildProvenance.Planning(
                true, "BEST_SO_FAR", "PRODUCTION_BUDGET", 120_000, 100_000));
    }

    @Test
    @DisplayName("a fully costed plan is not degraded")
    void aFullyCostedPlanIsNotDegraded() {
        BuildProvenance b = BuildProvenance.parse(
                "{\"planning\":{\"degradation\":\"NONE\",\"tripped\":null,\"productions\":7,\"budget\":5000},\"leaves\":[]}");

        assertThat(b).isNotNull();
        assertThat(b.planning().degraded()).isFalse();
        assertThat(b.planning().tripped()).isNull();
    }

    @Test
    @DisplayName("a document without a planning account says nothing about the plan rather than claiming a good one")
    void noPlanningIsNoClaim() {
        BuildProvenance b = BuildProvenance.parse("{\"leaves\":[]}");

        assertThat(b).isNotNull();
        assertThat(b.planning()).isNull();
    }

    @Test
    @DisplayName("a leaf with no 'read' is unknown, a malformed time is no time, a leaf with no dataset is dropped")
    void absentFieldsStayAbsent() {
        BuildProvenance b = BuildProvenance.parse(
                "{\"leaves\":[{\"datasetId\":\"d1\",\"copyAt\":\"yesterday-ish\"},{\"read\":\"LIVE\"}]}");

        assertThat(b).isNotNull();
        assertThat(b.leaves()).hasSize(1);
        assertThat(b.leaves().get(0).read()).isEqualTo("UNKNOWN");
        assertThat(b.leaves().get(0).copyAt()).isNull();
    }

    @Test
    @DisplayName("write → read: what the engine builds and stores comes back as the same records, field for field")
    void writtenDocumentReadsBackEqual() {
        BuildProvenance written = new BuildProvenance(
                BuildProvenance.Planning.of("BEST_SO_FAR", "PRODUCTION_BUDGET", 120_000, 100_000),
                java.util.List.of(
                        new BuildProvenance.Leaf("d1", "people", "warehouse", BuildProvenance.COPY, "row-snap-2",
                                Instant.parse("2026-09-30T06:30:00Z"), "snapshot wins on cost: 20 <= 10"),
                        new BuildProvenance.Leaf("d2", "orders", "warehouse", BuildProvenance.LIVE, null, null, null),
                        BuildProvenance.Leaf.unknown("d3")));

        assertThat(BuildProvenance.parse(written.toJson())).isEqualTo(written);
        assertThat(BuildProvenance.parse(written.toJson()).planning().degraded()).isTrue();
    }

    @Test
    @DisplayName("write → read: an absent planning account stays absent, a fully costed one is not degraded, an empty plan has no leaves")
    void writtenDocumentKeepsAbsence() {
        BuildProvenance bare = new BuildProvenance(null, java.util.List.of());
        assertThat(BuildProvenance.parse(bare.toJson())).isEqualTo(bare);

        BuildProvenance costed = new BuildProvenance(
                BuildProvenance.Planning.of("NONE", null, 7, 5_000), java.util.List.of());
        BuildProvenance back = BuildProvenance.parse(costed.toJson());
        assertThat(back).isEqualTo(costed);
        assertThat(back.planning().degraded()).isFalse();
    }

    @Test
    @DisplayName("the unavailable marker is no account (not an empty one), is recognised as unavailable, and a real account is not")
    void theUnavailableMarker() {
        String marker = BuildProvenance.unavailableDocument("the lookup failed");

        assertThat(BuildProvenance.isUnavailable(marker)).isTrue();
        assertThat(BuildProvenance.parse(marker)).as("an empty account would claim the build read nothing").isNull();
        assertThat(marker).contains("\"unavailable\":true").contains("the lookup failed");

        assertThat(BuildProvenance.isUnavailable(DOC)).isFalse();
        assertThat(BuildProvenance.isUnavailable(new BuildProvenance(null, java.util.List.of()).toJson())).isFalse();
        assertThat(BuildProvenance.isUnavailable(null)).isFalse();
        assertThat(BuildProvenance.isUnavailable("")).isFalse();
        assertThat(BuildProvenance.isUnavailable("{not json")).isFalse();
    }

    @Test
    @DisplayName("no document, a blank one, or one that is not an object is no provenance — never an exception")
    void unreadableIsNone() {
        assertThat(BuildProvenance.parse(null)).isNull();
        assertThat(BuildProvenance.parse("  ")).isNull();
        assertThat(BuildProvenance.parse("[1,2]")).isNull();
        assertThat(BuildProvenance.parse("{not json")).isNull();
    }
}
