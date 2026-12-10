package edu.upc.dtak.aran.core.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.domain.DeploymentSettings;
import edu.upc.dtak.aran.core.source.SingerTapCatalog;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * UI audit J7-F15: what this deployment turns on, each value beside the property that sets it.
 */
@DisplayName("DeploymentSettingsService")
class DeploymentSettingsServiceTest {

    private static DeploymentSettingsService service(SingerTapCatalog taps) {
        return new DeploymentSettingsService("unlimited", true, taps, false, 25.0, 1.0, 2.0, 0L);
    }

    @Test
    @DisplayName("each value travels with its property and, where the YAML binds one, its environment variable")
    void eachValueNamesWhereItIsSet() {
        DeploymentSettings s = service(SingerTapCatalog.empty()).settings();

        assertThat(s.licensingMode().value()).isEqualTo("unlimited");
        assertThat(s.licensingMode().property()).isEqualTo("aran.licensing.mode");
        assertThat(s.licensingMode().env()).isEqualTo("ARAN_LICENSING_MODE");
        assertThat(s.cubes().value()).isTrue();
        assertThat(s.cubes().env()).isEqualTo("ARAN_CUBES_ENABLED");
        assertThat(s.placement().value()).isFalse();
        assertThat(s.placementLiveLambda().value()).isEqualTo(25.0);
        assertThat(s.wrapperCacheMaxBytes().value()).isZero();
        assertThat(s.wrapperCacheMaxBytes().property()).isEqualTo("aran.query.wrapper-cache.max-bytes");
        // A YAML list has no environment binding: the taps are set in the configuration file.
        assertThat(s.singerTaps().property()).isEqualTo("aran.singer.taps");
        assertThat(s.singerTaps().env()).isNull();
        assertThat(s.singerTaps().value()).isEmpty();
    }

    @Test
    @DisplayName("a tap is shown by id and label, sorted — never by the command line that runs it")
    void tapsCarryNoCommand() throws Exception {
        SingerTapCatalog taps = new SingerTapCatalog(List.of(
                new SingerTapCatalog.Tap("zeta", "Zeta API", List.of("/opt/taps/bin/tap-zeta"), Set.of("k"), Set.of("k")),
                new SingerTapCatalog.Tap("alpha", null, List.of("/opt/taps/bin/tap-alpha"), Set.of(), Set.of())));

        DeploymentSettings s = service(taps).settings();

        assertThat(s.singerTaps().value()).containsExactly(
                new DeploymentSettings.SingerTap("alpha", "alpha"),
                new DeploymentSettings.SingerTap("zeta", "Zeta API"));
        JsonNode json = new ObjectMapper().valueToTree(s);
        assertThat(json.toString()).doesNotContain("/opt/taps").doesNotContain("command");
        assertThat(json.path("singerTaps").path("value").get(0).path("id").asText()).isEqualTo("alpha");
        assertThat(json.path("cubes").path("value").asBoolean()).isTrue();
    }

    @Test
    @DisplayName("the licensing mode is what the licence summary reports as where its limits come from")
    void licensingModeIsExposed() {
        assertThat(service(SingerTapCatalog.empty()).licensingMode()).isEqualTo("unlimited");
    }
}
