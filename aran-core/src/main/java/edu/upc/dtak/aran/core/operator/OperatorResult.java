package edu.upc.dtak.aran.core.operator;

import java.util.Map;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

/**
 * The unified output resulting from an {@link Operator#execute(OperatorRequest)} call.
 */
@NullMarked
public record OperatorResult(
        boolean success,
        @Nullable String errorCode,
        @Nullable String errorMessage,
        Map<String, String> data
) {
    public OperatorResult {
        data = Map.copyOf(data);
    }

    /** {@link #errorCode}, or {@code fallback} when the operator named none. */
    public String errorCodeOr(String fallback) {
        return errorCode != null ? errorCode : fallback;
    }

    /** {@link #errorMessage}, or {@code fallback} when the operator gave none. */
    public @Nullable String errorMessageOr(@Nullable String fallback) {
        return errorMessage != null ? errorMessage : fallback;
    }

    public static OperatorResult success(Map<String, String> data) {
        return new OperatorResult(true, null, null, data);
    }

    public static OperatorResult failure(String errorCode, String errorMessage) {
        return new OperatorResult(false, errorCode, errorMessage, Map.of());
    }

    /**
     * A failure that also says <em>where</em> — structured detail beside the message, never
     * instead of it: the message stays the human-readable contract and {@code data} carries what a
     * client would otherwise have to scrape out of it (the query engine's {@code INVALID_OQL}
     * position, offending token and alternatives, W-B2). The invocation endpoint answers 422 with
     * this whole record, so {@code data} reaches the client as the body's {@code data} field.
     */
    public static OperatorResult failure(String errorCode, String errorMessage, Map<String, String> data) {
        return new OperatorResult(false, errorCode, errorMessage, data);
    }
}
