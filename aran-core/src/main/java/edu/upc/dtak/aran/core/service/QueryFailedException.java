package edu.upc.dtak.aran.core.service;

import edu.upc.dtak.aran.core.operator.OperatorResult;
import java.util.Map;
import org.jspecify.annotations.NullMarked;

/**
 * The query engine refused or failed a statement a service ran for the caller — a VIRTUAL
 * product's query that no longer plans against the active schema, say — with the engine's own
 * {@link #errorCode()} and sentence. Mapped to <b>422</b>, the status the same failure gets when
 * the caller runs the query itself, so a reader of a product learns what the workbench would have
 * told them rather than a generic 500 — except {@link UserFacingError#GENERIC_CODE}, the server's
 * own fault, which is the 500 it is on the operator route.
 */
@NullMarked
public class QueryFailedException extends RuntimeException {

    @java.io.Serial
    private static final long serialVersionUID = 1L;

    private final String errorCode;
    private final Map<String, String> data;

    public QueryFailedException(String errorCode, String message) {
        this(errorCode, message, Map.of());
    }

    /** With the engine's structured detail ({@code INVALID_OQL}'s stage, position, token…). */
    public QueryFailedException(String errorCode, String message, Map<String, String> data) {
        super(message);
        this.errorCode = errorCode;
        this.data = Map.copyOf(data);
    }

    /** The engine's own result for this failure: its code, sentence and detail, unchanged. */
    public static QueryFailedException of(OperatorResult failure) {
        String code = failure.errorCodeOr(UserFacingError.GENERIC_CODE);
        return new QueryFailedException(code,
                failure.errorMessageOr("The query failed (" + code + ")."), failure.data());
    }

    public String errorCode() {
        return errorCode;
    }

    public Map<String, String> data() {
        return data;
    }
}
