package edu.upc.dtak.aran.operators.queryengine;

import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

import java.sql.SQLException;
import java.time.Duration;

/**
 * A statement stopped at its wall-clock ceiling.
 *
 * <p>The engine's own message is suppressed rather than chained: {@link EngineErrors#rootMessage}
 * reports the deepest cause, and DuckDB's is {@code INTERRUPT Error: Interrupted!}, which does not
 * tell a user that a limit was reached, which limit, or that the statement itself was fine.
 */
@NullMarked
final class QueryTimeoutException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    /** How DuckDB's error for a cancelled statement starts. */
    private static final String ENGINE_INTERRUPT = "INTERRUPT Error";

    QueryTimeoutException(String message, @Nullable Throwable engineError) {
        super(message);
        if (engineError != null) {
            addSuppressed(engineError);
        }
    }

    /** A whole-result {@code COPY} (an export, a JDBC read) stopped at {@code ceiling}. */
    static QueryTimeoutException resultCopy(Duration ceiling, Throwable engineError) {
        return new QueryTimeoutException("The query took longer than " + describe(ceiling)
                + ", the limit for an export or a JDBC read, and was stopped.", engineError);
    }

    /** A query that returns a page of rows (the workbench's run) stopped at {@code ceiling}. */
    static QueryTimeoutException pageQuery(Duration ceiling, Throwable engineError) {
        return new QueryTimeoutException("The query took longer than " + describe(ceiling)
                + ", the limit for a query that returns a page of rows, and was stopped.", engineError);
    }

    /**
     * {@code DuckDbExecutor.prepare} stopped at {@code ceiling}: binding the sources (a slow
     * attachment, a slow view bind, a cache fill) used the whole budget before the query ran.
     */
    static QueryTimeoutException preparing(Duration ceiling, @Nullable Throwable engineError) {
        return new QueryTimeoutException("Preparing the sources took longer than "
                + describe(ceiling) + " and was stopped.", engineError);
    }

    /**
     * Did {@code ceiling} stop the statement that threw {@code e} after running since
     * {@code startedNanos}? Both facts are needed. The engine's interrupt error alone is not
     * enough: a column, a table or a cell value can spell the word, and a binder or conversion
     * error naming one was reported as a timeout that never happened, hiding the real error.
     */
    static boolean stoppedAt(SQLException e, long startedNanos, Duration ceiling) {
        String message = e.getMessage();
        return message != null && message.startsWith(ENGINE_INTERRUPT)
                && System.nanoTime() - startedNanos >= ceiling.toNanos();
    }

    /** The JDBC timeout for {@code ceiling}: whole seconds, rounded up, at least one. */
    static int seconds(Duration ceiling) {
        long seconds = ceiling.toSeconds() + (ceiling.toNanosPart() > 0 ? 1 : 0);
        return (int) Math.max(1, Math.min(Integer.MAX_VALUE, seconds));
    }

    /** {@code ceiling} as a person would say it: "15 minutes", "1 second". */
    static String describe(Duration ceiling) {
        long seconds = seconds(ceiling);
        if (seconds % 60 == 0) {
            long minutes = seconds / 60;
            return minutes + (minutes == 1 ? " minute" : " minutes");
        }
        return seconds + (seconds == 1 ? " second" : " seconds");
    }
}
