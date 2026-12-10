package edu.upc.dtak.aran.operators.queryengine;

import org.jspecify.annotations.NullMarked;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * Runs {@link QueryTempDir#sweepAtStartup()} once, when the application starts.
 *
 * <p>A bean of its own rather than a call in {@link QueryEngineOperator}'s constructor: tests
 * build operators by hand, and a sweep from a test would delete the live work of any other
 * process sharing the temporary directory. The application's integration tests turn it off with
 * {@code aran.query.sweep-temp-at-startup=false} for the same reason; a deployment has no use for
 * the setting.
 */
@Component
@NullMarked
class QueryTempDirSweep {

    QueryTempDirSweep(@Value("${aran.query.sweep-temp-at-startup:true}") boolean enabled) {
        if (enabled) {
            QueryTempDir.sweepAtStartup();
        }
    }
}
