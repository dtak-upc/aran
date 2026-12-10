package edu.upc.dtak.aran.core.service;

import edu.upc.dtak.aran.core.licensing.LicenseExpiredException;
import edu.upc.dtak.aran.core.licensing.LicenseLimitExceededException;
import edu.upc.dtak.aran.core.licensing.LicenseRequiredException;
import edu.upc.dtak.aran.core.net.OutboundAddressGuard;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.util.RequestTrace;
import java.util.Map;
import org.jspecify.annotations.NullMarked;

/**
 * What a client may read of an exception an operation threw, and under which code.
 *
 * <p>An exception thrown on purpose carries a sentence written for the caller, and keeps it, with
 * its own code. Anything else — a {@code NullPointerException}, a driver's error, an I/O failure
 * naming a server path — was never meant to be read outside the server: its text can name
 * internals, and it says nothing the caller can act on. It becomes {@link #GENERIC_CODE} and one
 * sentence carrying the request's correlation id, which finds the full exception in the log.
 *
 * <p>Only the thrown type speaks: an on-purpose exception wrapped in another is not unwrapped,
 * because the wrapper's text is what would be shown. The one exception is an outage, which is
 * found anywhere in the chain and answered in words that name the component, never its address.
 */
@NullMarked
public record UserFacingError(String code, String message, Map<String, String> data) {

    /** The code of a failure nobody anticipated: the server's fault, not the caller's. */
    public static final String GENERIC_CODE = "OPERATOR_EXECUTION_FAILURE";

    /** The code operators already give a parameter they refuse, kept for a thrown refusal too. */
    static final String INVALID_PARAMETER = "INVALID_PARAMETER";

    public UserFacingError {
        data = Map.copyOf(data);
    }

    public static UserFacingError of(Throwable thrown) {
        DependencyUnavailableException outage = DependencyUnavailableException.findIn(thrown);
        if (outage != null) {
            OperatorResult failure = outage.toFailure();
            return new UserFacingError(DependencyUnavailableException.ERROR_CODE, outage.userMessage(),
                    failure.data());
        }
        String text = thrown.getMessage();
        String code = text == null || text.isBlank() ? null : onPurposeCode(thrown);
        if (code == null) {
            return generic();
        }
        return new UserFacingError(code, text, thrown instanceof JobFailureException f ? f.detail() : Map.of());
    }

    /** True for {@link #GENERIC_CODE}: a 500, where every other failure is the caller's or a neighbour's. */
    public boolean isServerFault() {
        return GENERIC_CODE.equals(code);
    }

    public OperatorResult toFailure() {
        return OperatorResult.failure(code, message, data);
    }

    private static UserFacingError generic() {
        String reference = RequestTrace.correlationId();
        return new UserFacingError(GENERIC_CODE, reference == null
                ? "The operation failed on the server. Trying again may work; if it keeps failing, "
                        + "tell your administrator when it happened."
                : "The operation failed on the server. Trying again may work; if it keeps failing, "
                        + "give your administrator this reference: " + reference + ".",
                Map.of());
    }

    /** The code of an exception thrown with a sentence for the caller, or null for any other. */
    private static String onPurposeCode(Throwable thrown) {
        return switch (thrown) {
            case ConflictException e -> e.errorCode();
            case QueryFailedException e -> e.errorCode();
            case JobFailureException e -> e.errorCode();
            case ProjectRoleRequiredException e -> ProjectRoleRequiredException.ERROR_CODE;
            case AccessDeniedException e -> "ACCESS_DENIED";
            case ResourceNotFoundException e -> "NOT_FOUND";
            case PreviewFailedException e -> PreviewFailedException.ERROR_CODE;
            case UnsupportedImportSourceException e -> UnsupportedImportSourceException.ERROR_CODE;
            case ProductOriginException e -> ProductOriginException.ERROR_CODE;
            case OutboundAddressGuard.BlockedHostException e -> "OUTBOUND_TARGET_REFUSED";
            case LicenseRequiredException e -> "LICENSE_REQUIRED";
            case LicenseExpiredException e -> "LICENSE_EXPIRED";
            case LicenseLimitExceededException e -> "LICENSE_LIMIT_EXCEEDED";
            case IllegalArgumentException e -> isAransOwn(e) ? INVALID_PARAMETER : null;
            default -> null;
        };
    }

    /**
     * True for an {@link IllegalArgumentException} itself, which Aran's own checks throw, or a
     * subclass Aran declares. The JDK's and libraries' subclasses — a {@code NumberFormatException}
     * from parsing an engine's field, a path or charset refusal — are a bug on the server that
     * quotes its internals; read as a refused parameter, they would tell the caller to fix a request
     * that was fine.
     */
    private static boolean isAransOwn(IllegalArgumentException e) {
        Class<?> type = e.getClass();
        return type == IllegalArgumentException.class || type.getName().startsWith("edu.upc.dtak.aran.");
    }
}
