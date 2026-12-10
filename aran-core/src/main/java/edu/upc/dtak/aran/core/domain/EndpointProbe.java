package edu.upc.dtak.aran.core.domain;

import java.net.URI;

/**
 * Sends one unsigned GET to an endpoint and returns the status it answered with. A redirect is
 * returned, never followed. A port so that the HTTP client it takes stays out of the core; the
 * screen of the endpoint and the handling of a masked credential stay with the caller, which
 * screens before it dials.
 */
public interface EndpointProbe {

    int get(URI endpoint) throws NoAnswerException;

    /**
     * The endpoint gave no HTTP answer. The cause is the client's own exception, which the
     * caller classifies; {@link #timedOut()} is the one fact about it that only the client's
     * types can tell: whether the client gave up on its own connect or request deadline, anywhere
     * in the cause chain. Without it, an endpoint that accepts the connection and never answers
     * would read as a failure Aran cannot place.
     */
    final class NoAnswerException extends Exception {
        private static final long serialVersionUID = 1L;
        private final boolean timedOut;

        public NoAnswerException(Throwable cause, boolean timedOut) {
            super(cause);
            this.timedOut = timedOut;
        }

        public boolean timedOut() {
            return timedOut;
        }
    }
}
