package edu.upc.dtak.aran.core.util;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.slf4j.MDC;

@DisplayName("RequestTrace — the correlation id and actor read back from the MDC")
class RequestTraceTest {

    @AfterEach
    void clear() {
        MDC.clear();
    }

    @Test
    @DisplayName("nothing bound reads as no correlation id and no actor")
    void unbound() {
        assertThat(RequestTrace.correlationId()).isNull();
        assertThat(RequestTrace.actorId()).isNull();
        assertThat(RequestTrace.correlationHeaders()).isEmpty();
    }

    @Test
    @DisplayName("bound values read back under their keys")
    void bound() {
        UUID actor = UUID.randomUUID();
        MDC.put(RequestTrace.CORRELATION_ID_KEY, "corr-1");
        MDC.put(RequestTrace.ACTOR_ID_KEY, actor.toString());

        assertThat(RequestTrace.correlationId()).isEqualTo("corr-1");
        assertThat(RequestTrace.actorId()).isEqualTo(actor);
        assertThat(RequestTrace.correlationHeaders()).isEqualTo(Map.of("X-Correlation-ID", "corr-1"));
    }

    @Test
    @DisplayName("a malformed actor is no actor, so it never reaches the lake as a header it refuses")
    void malformedActor() {
        MDC.put(RequestTrace.ACTOR_ID_KEY, "not-a-uuid");
        MDC.put(RequestTrace.CORRELATION_ID_KEY, "  ");

        assertThat(RequestTrace.actorId()).isNull();
        assertThat(RequestTrace.correlationId()).isNull();
        assertThat(RequestTrace.correlationHeaders()).isEmpty();
    }
}
