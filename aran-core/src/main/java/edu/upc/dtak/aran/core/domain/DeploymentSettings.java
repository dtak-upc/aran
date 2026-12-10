package edu.upc.dtak.aran.core.domain;

import java.util.List;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

/**
 * What this deployment turns on, as its configuration says (UI audit J7-F15): the answer to "why
 * can't I shape a cube? is there a Singer option? is placement on?" that no screen gave.
 *
 * <p>Read-only by construction — every value is deployment configuration, fixed at startup, and
 * none of it is a secret (a tap's command line, which names a path on the host, is left out). Each
 * value travels with the property that sets it and, where {@code application.yml} binds one, the
 * environment variable, so an owner who wants it otherwise knows what to ask the operator to
 * change. Deployment-wide, like {@code GET /api/me}'s {@code features}: it says what exists here,
 * never what a caller may do.
 *
 * @param licensingMode   where the organization's limits come from: {@code database},
 *                        {@code signed-token} or {@code unlimited}
 * @param cubes           the shape-as-cube slice (off by default, pending register V62)
 * @param singerTaps      the Singer taps this deployment allows; none means the kind is off
 * @param placement       per-query snapshot-vs-live placement for dual-access datasets
 * @param placementLiveLambda       per-row weight of a live read — a declared guess (V56/V57)
 * @param placementLocalLambda      per-row weight of a local snapshot scan
 * @param placementStaleGraceFactor how many refresh intervals an interval-refreshed copy may age
 * @param wrapperCacheMaxBytes      the wrapper-output cache's LRU budget; {@code 0} turns it off
 */
@NullMarked
public record DeploymentSettings(
        Setting<String> licensingMode,
        Setting<Boolean> cubes,
        Setting<List<SingerTap>> singerTaps,
        Setting<Boolean> placement,
        Setting<Double> placementLiveLambda,
        Setting<Double> placementLocalLambda,
        Setting<Double> placementStaleGraceFactor,
        Setting<Long> wrapperCacheMaxBytes) {

    /**
     * One configured value and where it is set.
     *
     * @param env null for a setting with no environment binding — {@code aran.singer.taps} is a
     *            list in YAML, set in the configuration file only
     */
    public record Setting<T>(String property, @Nullable String env, T value) {
    }

    /** A tap a user may pick: its id and label, never its command. */
    public record SingerTap(String id, String label) {
    }
}
