package edu.upc.dtak.aran.core.source;

import edu.upc.dtak.aran.core.domain.DatasetRefresh;
import java.time.Duration;
import java.time.Instant;
import java.util.Optional;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

/**
 * Whether a dataset's lake copy may serve a query in place of its live source — the physical-
 * placement freshness gate: freshness gates legality, cost picks among the legal leaves.
 *
 * <ul>
 *   <li>{@code Every(interval)}, refreshed within {@code staleGraceFactor × interval} (one skipped
 *       scheduler tick tolerated — "the interval is a floor") → legal.</li>
 *   <li>{@code Every} with no successful refresh yet → illegal: declaring a bound is not meeting it.</li>
 *   <li>{@code Every} but stale beyond the grace bound → illegal: the promise is broken.</li>
 *   <li>{@code Manual}, or no refresh row → illegal: a one-off import on a federated repository is
 *       not a maintained mirror. Declaring an {@code Every} policy is how a copy opts in.</li>
 * </ul>
 *
 * <p>One definition, two readers: the query engine's placement candidacy and a product page's
 * account of how fresh it is (UI Tier C1 review). Before it was shared, the page counted a Manual
 * copy as one "the planner picks per query" — and said a 40-day-old one bounded the freshness of
 * a product every read of which is live.
 *
 * @param verdict which rule decided — what a page words for a person, where {@code reason} is the
 *                planner's own sentence (review 2 of C1: the page guessed it, and guessed wrong)
 * @param reason why, in the planner's words — the {@code placement} payload carries it
 */
@NullMarked
public record CopyServing(Verdict verdict, String reason) {

    /** Which of the gate's rules decided. Only {@link #SERVES} is legal. */
    public enum Verdict {
        /** {@code Every}, refreshed within its grace bound. */
        SERVES,
        /** {@code Manual}, or no refresh row: no declared staleness bound. */
        NO_SCHEDULE,
        /** {@code Every}, with no successful refresh recorded. */
        NEVER_REFRESHED,
        /** {@code Every}, its last successful refresh older than {@code staleGraceFactor × interval}. */
        STALE
    }

    /** Whether the copy may serve a query in place of its live source. */
    public boolean legal() {
        return verdict == Verdict.SERVES;
    }

    public static CopyServing of(@Nullable DatasetRefresh refresh, Instant now, double staleGraceFactor) {
        if (refresh == null || !(refresh.policy() instanceof RefreshPolicy.Every every)) {
            return new CopyServing(Verdict.NO_SCHEDULE, "copy has no Every refresh policy — no declared staleness bound");
        }
        Optional<Duration> staleness = refresh.stalenessAt(now);
        if (staleness.isEmpty()) {
            return new CopyServing(Verdict.NEVER_REFRESHED, "no successful refresh recorded under Every("
                    + every.interval() + ") — the copy's age is unbounded");
        }
        long boundMillis = (long) (every.interval().toMillis() * staleGraceFactor);
        if (staleness.get().toMillis() > boundMillis) {
            return new CopyServing(Verdict.STALE, "copy stale: " + staleness.get() + " since last refresh exceeds "
                    + staleGraceFactor + "x the declared " + every.interval());
        }
        return new CopyServing(Verdict.SERVES, "copy maintained within its Every(" + every.interval() + ") bound");
    }
}
