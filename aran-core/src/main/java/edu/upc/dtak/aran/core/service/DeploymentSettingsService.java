package edu.upc.dtak.aran.core.service;

import edu.upc.dtak.aran.core.domain.DeploymentSettings;
import edu.upc.dtak.aran.core.domain.DeploymentSettings.Setting;
import edu.upc.dtak.aran.core.domain.DeploymentSettings.SingerTap;
import edu.upc.dtak.aran.core.source.SingerTapCatalog;
import java.util.Comparator;
import java.util.List;
import org.jspecify.annotations.NullMarked;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

/**
 * The one reader of the deployment settings an owner is shown (UI audit J7-F15) and of the
 * licensing mode the licence summary reports as where its limits come from (J7-F12).
 *
 * <p>The values are read as their consumers read them — the same properties with the same
 * defaults (the query engine's {@code PlacementConfig} and {@code WrapperOutputCache}, which this
 * module cannot see, {@code CubeController}'s condition, the licensing providers' conditions).
 * {@code DeploymentSettingsDefaultsTest} in the application module fails the build if a default
 * here drifts from the one the engine binds, and {@code application.yml}'s environment names are
 * checked the same way, so the page cannot describe a deployment other than the one running.
 */
@Service
@NullMarked
public class DeploymentSettingsService {

    private final DeploymentSettings settings;

    public DeploymentSettingsService(
            @Value("${aran.licensing.mode:database}") String licensingMode,
            @Value("${aran.cubes.enabled:false}") boolean cubes,
            SingerTapCatalog singerTaps,
            @Value("${aran.query.placement.enabled:true}") boolean placement,
            @Value("${aran.query.placement.live-lambda:25.0}") double liveLambda,
            @Value("${aran.query.placement.local-lambda:1.0}") double localLambda,
            @Value("${aran.query.placement.stale-grace-factor:2.0}") double staleGraceFactor,
            @Value("${aran.query.wrapper-cache.max-bytes:1073741824}") long wrapperCacheMaxBytes) {
        List<SingerTap> taps = singerTaps.all().stream()
                .map(t -> new SingerTap(t.id(), t.label()))
                .sorted(Comparator.comparing(SingerTap::id))
                .toList();
        this.settings = new DeploymentSettings(
                new Setting<>("aran.licensing.mode", "ARAN_LICENSING_MODE", licensingMode),
                new Setting<>("aran.cubes.enabled", "ARAN_CUBES_ENABLED", cubes),
                new Setting<>("aran.singer.taps", null, taps),
                new Setting<>("aran.query.placement.enabled", "ARAN_PLACEMENT_ENABLED", placement),
                new Setting<>("aran.query.placement.live-lambda", "ARAN_PLACEMENT_LIVE_LAMBDA", liveLambda),
                new Setting<>("aran.query.placement.local-lambda", "ARAN_PLACEMENT_LOCAL_LAMBDA", localLambda),
                new Setting<>("aran.query.placement.stale-grace-factor", "ARAN_PLACEMENT_STALE_GRACE_FACTOR",
                        staleGraceFactor),
                new Setting<>("aran.query.wrapper-cache.max-bytes", "ARAN_WRAPPER_CACHE_MAX_BYTES",
                        wrapperCacheMaxBytes));
    }

    public DeploymentSettings settings() {
        return settings;
    }

    /** {@code database}, {@code signed-token} or {@code unlimited} — which provider answers for limits. */
    public String licensingMode() {
        return settings.licensingMode().value();
    }
}
