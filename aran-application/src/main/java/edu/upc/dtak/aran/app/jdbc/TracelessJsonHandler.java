package edu.upc.dtak.aran.app.jdbc;

import java.io.IOException;
import edu.upc.dtak.aran.app.web.ApiExceptionHandler;
import edu.upc.dtak.aran.core.licensing.LicenseException;
import edu.upc.dtak.aran.core.service.DependencyUnavailableException;
import edu.upc.dtak.aran.core.service.QueryFailedException;
import edu.upc.dtak.aran.core.service.UserFacingError;
import edu.upc.dtak.aran.core.service.ResourceNotFoundException;
import java.util.List;
import java.util.Map;
import org.apache.calcite.avatica.AvaticaSeverity;
import org.apache.calcite.avatica.MissingResultsException;
import org.apache.calcite.avatica.NoSuchConnectionException;
import org.apache.calcite.avatica.NoSuchStatementException;
import org.apache.calcite.avatica.metrics.MetricsSystem;
import org.apache.calcite.avatica.remote.JsonHandler;
import org.apache.calcite.avatica.remote.Service;
import org.apache.calcite.avatica.remote.Service.ErrorResponse;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Avatica's JSON handler, except that an error frame carries no server stack trace.
 *
 * <p>Avatica puts the server exception's whole trace into every error frame, and the driver hands
 * it to the client, which prints it: class names, line numbers and the call path of the server.
 * The frame keeps what a client needs — the message, Aran's code, the SQL state and the
 * severity — and the trace goes to the server's log, once, here, when it is worth reading. JSON is the only serialisation
 * the endpoint serves, so this is the one place an error frame is written.
 *
 * <p>The frame is rebuilt from the one Avatica encoded rather than from the exception, so the
 * message is exactly the one Avatica would have sent, cause chain included.
 */
@NullMarked
final class TracelessJsonHandler extends JsonHandler {

    private static final Logger log = LoggerFactory.getLogger(TracelessJsonHandler.class);

    /**
     * The SQLState of each code the JDBC route answers, so that a client or a pool can branch on
     * the standard class without knowing Aran's codes. The register lists the same codes under its
     * JDBC door, and a test holds the two equal; any other code an engine operation or an
     * on-purpose exception carries reaches the route too, under {@link #OTHER_STATE}, so a code
     * missing here is a vaguer state, not a lost code. A statement the engine refuses is class 42 (syntax
     * error or access rule violation); a feature this endpoint does not offer is 0A000; a project
     * the caller cannot read is named as a catalog, so it is 3D000 (invalid catalog name); a
     * neighbour that is down is class 08, which pools read as "try again" rather than "fix the
     * statement"; a licence that does not cover the read is 42501 (insufficient privilege) and a
     * licence limit 54000 (program limit exceeded); a statement that was accepted and then failed,
     * or a fault on the server, is HY000 (general error), since no standard class says more.
     */
    static final Map<String, String> SQL_STATES = Map.ofEntries(
            Map.entry("INVALID_OQL", "42000"),
            Map.entry("INVALID_SQL", "42000"),
            Map.entry("INVALID_PARAMETER", "42000"),
            Map.entry("NO_SCHEMA", "42000"),
            Map.entry("UNSUPPORTED_STATEMENT", "0A000"),
            Map.entry("NOT_FOUND", "3D000"),
            Map.entry("DEPENDENCY_UNAVAILABLE", "08006"),
            Map.entry("LICENSE_REQUIRED", "42501"),
            Map.entry("LICENSE_EXPIRED", "42501"),
            Map.entry("LICENSE_LIMIT_EXCEEDED", "54000"),
            Map.entry("QUERY_ENGINE_ERROR", "HY000"),
            Map.entry(UserFacingError.GENERIC_CODE, "HY000"));

    /** The state of a code {@link #SQL_STATES} does not list. */
    static final String OTHER_STATE = "HY000";

    TracelessJsonHandler(Service service, MetricsSystem metrics) {
        super(service, metrics);
    }

    @Override
    public HandlerResponse<String> convertToErrorResponse(Exception e) {
        logOnce(e);
        HandlerResponse<String> full = super.convertToErrorResponse(e);
        return new HandlerResponse<>(withoutTrace(full.getResponse(), codeOf(e), serverFaultSentence(e)),
                full.getStatusCode());
    }

    /**
     * The sentence that replaces a server fault's text, or null to keep the frame's message. A
     * fault nobody anticipated carries whatever the server threw — a driver's error naming a
     * temporary file, say — which says nothing the caller can act on; the generic sentence carries
     * the request's reference instead, which finds the exception in the WARN line {@link #logOnce}
     * wrote. The engine's own failure already arrives in that sentence, with the engine's reference.
     */
    static @Nullable String serverFaultSentence(Exception e) {
        Throwable thrown = unwrapped(e);
        if (thrown instanceof QueryFailedException || !UserFacingError.GENERIC_CODE.equals(codeOf(e))) {
            return null;
        }
        return UserFacingError.of(thrown).message();
    }

    /** What the Meta threw: Avatica hands it over wrapped in a plain RuntimeException. */
    private static Throwable unwrapped(Exception e) {
        Throwable thrown = e;
        while (thrown.getClass() == RuntimeException.class && thrown.getCause() != null
                && thrown.getCause() != thrown) {
            thrown = thrown.getCause();
        }
        return thrown;
    }

    /**
     * Aran's code for a failure, as the operation route would name it, or null for Avatica's own
     * session errors: the driver already knows those, and they are not a statement's fault.
     */
    static @Nullable String codeOf(Exception e) {
        Throwable thrown = unwrapped(e);
        if (thrown instanceof NoSuchConnectionException || thrown instanceof NoSuchStatementException
                || thrown instanceof MissingResultsException) {
            return null;
        }
        if (ApiExceptionHandler.isOutage(thrown)) {
            return DependencyUnavailableException.ERROR_CODE;
        }
        return UserFacingError.of(thrown).code();
    }

    /**
     * With the trace gone from the frame, this line is the only place an unexpected server fault
     * can be read, so it gets WARN and its trace. A refusal the caller caused is routine (a BI
     * tool that tries a prepared statement meets one on every connection), so it stays at DEBUG
     * rather than fill the log. An outage gets WARN without a trace, as the REST routes log it:
     * the cause may name the neighbour's address, which the operator needs and the trace adds
     * nothing to.
     */
    static void logOnce(Exception e) {
        if (ApiExceptionHandler.isOutage(e) || DependencyUnavailableException.findIn(e) != null) {
            log.warn("JDBC request failed, a service Aran depends on is unavailable: {}", e.getMessage());
        } else if (isCallerRefusal(e)) {
            log.debug("JDBC request refused: {}", e.getMessage(), e);
        } else {
            log.warn("JDBC request failed", e);
        }
    }

    /**
     * How a statement or a request is refused on this route: AranMeta's IllegalArgumentException,
     * a QueryFailedException (a query the engine refused, an unknown table, an outage the engine
     * reported in words, which the engine has already logged at WARN, and the read-only and
     * no-prepared-statement refusals), a licence refusal, a catalog the caller
     * cannot read, and Avatica's own unknown connection or statement after a client outlived its
     * session.
     */
    private static boolean isCallerRefusal(Throwable e) {
        return e instanceof IllegalArgumentException
                || e instanceof UnsupportedOperationException
                || e instanceof QueryFailedException
                || e instanceof LicenseException
                || e instanceof ResourceNotFoundException
                || e instanceof NoSuchConnectionException
                || e instanceof NoSuchStatementException
                || e instanceof MissingResultsException
                || (e.getClass() == RuntimeException.class && e.getCause() != null
                        && e.getCause() != e && isCallerRefusal(e.getCause()));
    }

    /**
     * The frame without its trace and, when the failure has a code, with the code's SQLState and
     * the code in front of the message: the frame has no member for a code that is a word, and a
     * person reading the client's error sees the message.
     */
    private static String withoutTrace(String frame, @Nullable String code, @Nullable String replacement) {
        try {
            ErrorResponse error = (ErrorResponse) MAPPER.readValue(frame, Service.Response.class);
            String text = replacement == null ? error.errorMessage : replacement;
            String message = code == null ? text : "[" + code + "] " + text;
            String sqlState = code == null ? error.sqlState : SQL_STATES.getOrDefault(code, OTHER_STATE);
            return MAPPER.writeValueAsString(new ErrorResponse(List.of(), message,
                    error.errorCode, sqlState, error.severity, error.rpcMetadata));
        } catch (IOException | ClassCastException unreadable) {
            log.warn("could not rewrite a JDBC error frame; sending a generic one", unreadable);
            try {
                return MAPPER.writeValueAsString(new ErrorResponse(List.of(),
                        "The server could not complete this request.", ErrorResponse.UNKNOWN_ERROR_CODE,
                        ErrorResponse.UNKNOWN_SQL_STATE, AvaticaSeverity.ERROR, null));
            } catch (IOException impossible) {
                throw new IllegalStateException(impossible);
            }
        }
    }
}
