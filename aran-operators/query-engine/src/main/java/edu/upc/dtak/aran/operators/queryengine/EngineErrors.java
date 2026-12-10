package edu.upc.dtak.aran.operators.queryengine;

import edu.upc.dtak.aran.core.source.IcebergScanExpression;
import edu.upc.dtak.aran.core.util.Credentials;
import org.jspecify.annotations.NullMarked;

import java.util.UUID;

/**
 * The failure text the query engine hands back or logs, scrubbed in one place for every class that
 * relays it, and the tenant-id parse whose refusal is part of it.
 */
@NullMarked
final class EngineErrors {

    private EngineErrors() {}

    /**
     * The deepest cause's message — what actually went wrong — with credentials scrubbed.
     *
     * <p>{@link DuckDbExecutor} wraps JDBC failures in a {@code RuntimeException} whose own
     * message is a fixed string, so the operator's catch-all reported {@code "Query execution
     * failed"} and dropped DuckDB's actual diagnostic ("Binder Error: Referenced column … not
     * found"). On a surface where users hand-write SQL, that is the difference between a usable
     * error and none.
     *
     * <p>It is also the one funnel every client-facing failure string passes through, and so where
     * credentials are scrubbed (audit QUERY_EXECUTION-1). No read expression carries a password —
     * a live relational source is read through a {@code TEMPORARY} secret and a read-only
     * {@code ATTACH} — but DuckDB's scanner extensions echo DSN fragments in their
     * connection-failure messages, text that would otherwise reach every tenant member and log
     * storage verbatim. The S3 path suppresses driver messages for the same reason
     * ({@code ConnectionSetup}); the relational path keeps the diagnostic and redacts the secret
     * tokens instead, because "which host/database refused" is exactly what a user can act on.
     */
    static String rootMessage(Throwable t) {
        Throwable root = t;
        while (root.getCause() != null && root.getCause() != root) {
            root = root.getCause();
        }
        String message = root.getMessage();
        if (message == null || message.isBlank()) {
            return root.getClass().getSimpleName();
        }
        message = duckDbText(message);
        // A wrapper that already quotes its cause (DuckDbExecutor.prepare's does) is not given the
        // cause a second time: the member read the same sentence twice.
        String outer = t.getMessage();
        boolean quoted = root == t || (outer != null && outer.contains(message));
        // Credentials.scrub is the one scrubber for every relay of DuckDB text; its javadoc says
        // why it is quote-aware.
        return Credentials.scrub(IcebergScanExpression.explainRefusedRead(
                quoted ? (root == t ? message : outer) : outer + ": " + message));
    }

    private static final String DRIVER_WRAPPER = "pending query result\nError: ";

    /**
     * DuckDB's own error out of the JDBC driver's text. The driver reports a failed statement as
     * "Invalid Input Error: Attempting to execute an unsuccessful or closed pending query result"
     * followed by DuckDB's error, and only the latter says what was wrong. DuckDB's guess at a
     * misspelt table can be one of its Postgres-compatible system tables, which no statement here
     * means to read, so that guess is dropped too.
     */
    static String duckDbText(String message) {
        int wrapped = message.indexOf(DRIVER_WRAPPER);
        String text = wrapped >= 0 ? message.substring(wrapped + DRIVER_WRAPPER.length()) : message;
        return text.replaceAll("\nDid you mean \"pg_[A-Za-z_]*\"\\?", "");
    }

    /** Stack frames with scrubbed messages — what the catch-all logs instead of the raw chain. */
    static String scrubbedStackTrace(Throwable t) {
        StringBuilder sb = new StringBuilder();
        for (Throwable cur = t; cur != null; cur = cur.getCause() == cur ? null : cur.getCause()) {
            if (sb.length() > 0) {
                sb.append("Caused by: ");
            }
            sb.append(cur.getClass().getName()).append(": ")
                    .append(cur.getMessage() == null ? "" : Credentials.scrub(cur.getMessage()))
                    .append('\n');
            for (StackTraceElement el : cur.getStackTrace()) {
                sb.append("\tat ").append(el).append('\n');
            }
        }
        return sb.toString();
    }

    static UUID parseTenantId(String tenantId) {
        try {
            return UUID.fromString(tenantId);
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("Invalid tenant identifier: " + tenantId);
        }
    }
}
