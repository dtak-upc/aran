package edu.upc.dtak.aran.core.source;

import static org.assertj.core.api.Assertions.assertThat;

import edu.upc.dtak.aran.core.domain.DatasetRefresh;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("CopyServing — whether a lake copy may stand in for its live source")
class CopyServingTest {

    private static final Instant NOW = Instant.parse("2026-10-01T12:00:00Z");

    private static DatasetRefresh refresh(RefreshPolicy policy, Instant last) {
        UUID id = UUID.randomUUID();
        return new DatasetRefresh(id, id, id, id, id, "orders", policy, last,
                policy instanceof RefreshPolicy.Every ? NOW.plusSeconds(60) : null, null);
    }

    @Test
    @DisplayName("no refresh row, or a Manual one, never serves — a one-off import is not a mirror")
    void undeclaredBoundNeverServes() {
        assertThat(CopyServing.of(null, NOW, 2.0).legal()).isFalse();
        CopyServing manual = CopyServing.of(refresh(new RefreshPolicy.Manual(), NOW.minusSeconds(60)), NOW, 2.0);
        assertThat(manual.legal()).isFalse();
        assertThat(manual.reason()).contains("no declared staleness bound");
        assertThat(manual.verdict()).isEqualTo(CopyServing.Verdict.NO_SCHEDULE);
        assertThat(CopyServing.of(null, NOW, 2.0).verdict()).isEqualTo(CopyServing.Verdict.NO_SCHEDULE);
    }

    @Test
    @DisplayName("an Every copy serves within grace × interval, and not past it or before its first refresh")
    void everyServesWithinItsGrace() {
        RefreshPolicy.Every sixHours = new RefreshPolicy.Every(Duration.ofHours(6));
        CopyServing fresh = CopyServing.of(refresh(sixHours, NOW.minus(Duration.ofHours(11))), NOW, 2.0);
        assertThat(fresh.legal()).isTrue();
        assertThat(fresh.verdict()).isEqualTo(CopyServing.Verdict.SERVES);
        CopyServing stale = CopyServing.of(refresh(sixHours, NOW.minus(Duration.ofHours(13))), NOW, 2.0);
        assertThat(stale.legal()).isFalse();
        assertThat(stale.reason()).startsWith("copy stale:");
        assertThat(stale.verdict()).isEqualTo(CopyServing.Verdict.STALE);
        // The grace factor is configuration, not "twice": at 3x the same copy serves.
        assertThat(CopyServing.of(refresh(sixHours, NOW.minus(Duration.ofHours(13))), NOW, 3.0).legal()).isTrue();
        CopyServing never = CopyServing.of(refresh(sixHours, null), NOW, 2.0);
        assertThat(never.legal()).isFalse();
        assertThat(never.reason()).contains("no successful refresh recorded");
        assertThat(never.verdict()).isEqualTo(CopyServing.Verdict.NEVER_REFRESHED);
    }
}
