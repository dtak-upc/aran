package edu.upc.dtak.aran.core.operator;

import org.jspecify.annotations.NullMarked;

/**
 * The keys of the bootstrapping operator's drift verdict in {@link OperatorResult#data()}, owned
 * here because the operator writes them and the core reads them: the operator modules depend on
 * the core, so this is the one place both can name. Several readers hinge on them — the refresh
 * path's compensation (REFRESH_DRIFT-1) must see the same "false" the bootstrap path does — and a
 * typo in a bare string would restore nothing while looking correct. The values also reach the
 * job's result, where the web client reads them, so they do not change.
 */
@NullMarked
public final class BootstrapResultKeys {

    /**
     * {@code "false"} when the candidate schema was <em>not</em> written because applying it would
     * break something compiled into the active schema: nothing failed, but nothing was applied.
     */
    public static final String APPLIED = "applied";

    /** The drift report's verdict, a {@code DriftSeverity} name such as {@code BREAKING}. */
    public static final String DRIFT_VERDICT = "driftVerdict";

    /** A one-line human summary of the drift, for a caller that reads nothing else. */
    public static final String DRIFT_SUMMARY = "driftSummary";

    private BootstrapResultKeys() {
    }
}
