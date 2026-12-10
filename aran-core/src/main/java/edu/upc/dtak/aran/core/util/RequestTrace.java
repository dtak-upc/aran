package edu.upc.dtak.aran.core.util;

import java.util.Map;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.slf4j.MDC;

/**
 * The correlation id and the acting user a request carries, by the names every module uses for
 * them: the SLF4J MDC keys the application binds per request (a background job inherits its
 * submitter's), and the headers that take them on to aran-lake and freyja.
 *
 * <p>Operators and adapters cannot see the application's filters, so they read the MDC through
 * here rather than spelling the keys a second time.
 */
@NullMarked
public final class RequestTrace {

    public static final String CORRELATION_ID_KEY = "correlationId";
    public static final String ACTOR_ID_KEY = "actorId";

    public static final String CORRELATION_ID_HEADER = "X-Correlation-ID";
    public static final String ACTOR_ID_HEADER = "X-Actor-Id";

    private RequestTrace() {
    }

    /** The bound correlation id, or null on a thread no request or job started. */
    public static @Nullable String correlationId() {
        String id = MDC.get(CORRELATION_ID_KEY);
        return id == null || id.isBlank() ? null : id;
    }

    /**
     * The headers that carry the bound correlation id to aran-lake and freyja — none when nothing
     * is bound — for a call site to add with {@code correlationHeaders().forEach(builder::header)}.
     * The actor is not here: the lake takes it as a header, freyja in the profile request's body.
     */
    public static Map<String, String> correlationHeaders() {
        String correlationId = correlationId();
        return correlationId == null ? Map.of() : Map.of(CORRELATION_ID_HEADER, correlationId);
    }

    /**
     * The bound Aran user, or null when none is bound or the value is not a UUID: the lake answers
     * a malformed {@code X-Actor-Id} with a 400, so a bad value is dropped rather than sent.
     */
    public static @Nullable UUID actorId() {
        return Ids.parseOrNull(MDC.get(ACTOR_ID_KEY));
    }
}
