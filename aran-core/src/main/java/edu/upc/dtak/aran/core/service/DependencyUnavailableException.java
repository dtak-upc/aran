package edu.upc.dtak.aran.core.service;

import edu.upc.dtak.aran.core.operator.OperatorResult;
import java.util.Map;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

/**
 * A service Aran depends on could not be reached, or did not answer in time: the request may well
 * succeed once it is back. Mapped to <b>503</b> with {@code errorCode=DEPENDENCY_UNAVAILABLE} and
 * the {@link Component} at the web boundary, so a caller can tell "retry later, someone must
 * restart X" from a bug, which is all a generic 500 could say.
 *
 * <p>Thrown only for a transport failure — refused connection, timeout, broken connection. An
 * answer the neighbour gave (a 4xx or 5xx it chose to send) is not this: it keeps its own handling.
 * The message is for the log and may name an address; the web boundary never repeats it.
 */
@NullMarked
public class DependencyUnavailableException extends RuntimeException {

    @java.io.Serial
    private static final long serialVersionUID = 1L;

    public static final String ERROR_CODE = "DEPENDENCY_UNAVAILABLE";

    /** Which neighbour; the wire value is the constant's name. */
    public enum Component {
        DATABASE("the database"),
        GRAPH_STORE("the graph store"),
        LAKE("the lake storage service"),
        IDENTITY_PROVIDER("the sign-in service");

        private final String description;

        Component(String description) {
            this.description = description;
        }

        /** How a sentence a user reads names it, with no host or address. */
        public String description() {
            return description;
        }
    }

    private final Component component;

    public DependencyUnavailableException(Component component, String message, @Nullable Throwable cause) {
        super(message, cause);
        this.component = component;
    }

    public Component component() {
        return component;
    }

    /** What a caller reads: the component, never where it is. */
    public String userMessage() {
        String what = component.description();
        return Character.toUpperCase(what.charAt(0)) + what.substring(1)
                + " is not reachable right now. Try again shortly; if it keeps happening, "
                + "whoever runs this server needs to look at it.";
    }

    /** The first one in a cause chain, or null. */
    public static @Nullable DependencyUnavailableException findIn(@Nullable Throwable thrown) {
        for (Throwable t = thrown; t != null; t = t.getCause()) {
            if (t instanceof DependencyUnavailableException found) {
                return found;
            }
            if (t.getCause() == t) {
                break;
            }
        }
        return null;
    }

    /**
     * The operator result an operator that catches everything returns for this outage. Without it
     * the query engine reported an unreachable lake or graph store as a failed query, with the
     * adapter's text (which can carry the neighbour's address), and every caller read it as the
     * user's mistake. The message is {@link #userMessage()}; the component travels in the data.
     */
    public OperatorResult toFailure() {
        return OperatorResult.failure(ERROR_CODE, userMessage(), Map.of("component", component.name()));
    }

    /** The outage an operator reported with {@link #toFailure()}, or null for any other result. */
    public static @Nullable DependencyUnavailableException fromFailure(OperatorResult result) {
        if (result.success() || !ERROR_CODE.equals(result.errorCode())) {
            return null;
        }
        Component component;
        try {
            component = Component.valueOf(result.data().getOrDefault("component", ""));
        } catch (IllegalArgumentException e) {
            return null;
        }
        return new DependencyUnavailableException(component,
                "an operator reported " + component + " unreachable", null);
    }
}
