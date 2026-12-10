package edu.upc.dtak.aran.app.security;

import edu.upc.dtak.aran.core.util.RequestTrace;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.slf4j.MDC;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The caller chooses the correlation id, and it is printed on every plain-format log line of the
 * request, echoed in the response and forwarded to the lake and freyja. So what is bound is a
 * cleaned value, never the header as sent.
 */
@DisplayName("Correlation id from the request header")
class CorrelationIdFilterTest {

    private record Seen(@Nullable String bound, @Nullable String echoed) {}

    private static Seen run(@Nullable String header) throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/api/me");
        if (header != null) {
            request.addHeader(RequestTrace.CORRELATION_ID_HEADER, header);
        }
        MockHttpServletResponse response = new MockHttpServletResponse();
        AtomicReference<@Nullable String> bound = new AtomicReference<>();
        new CorrelationIdFilter().doFilter(request, response,
                (req, res) -> bound.set(MDC.get(RequestTrace.CORRELATION_ID_KEY)));
        assertThat(MDC.get(RequestTrace.CORRELATION_ID_KEY)).as("unbound after the request").isNull();
        return new Seen(bound.get(), response.getHeader(RequestTrace.CORRELATION_ID_HEADER));
    }

    @Test
    @DisplayName("a well-formed id is bound and echoed unchanged")
    void wellFormedIdIsKept() throws Exception {
        Seen seen = run("req-7f3a.b_c:1");
        assertThat(seen.bound()).isEqualTo("req-7f3a.b_c:1");
        assertThat(seen.echoed()).isEqualTo("req-7f3a.b_c:1");
    }

    @Test
    @DisplayName("an over-long id is cut to 128 characters, the lake's limit")
    void overLongIdIsCut() throws Exception {
        Seen seen = run("a".repeat(500));
        assertThat(seen.bound()).isEqualTo("a".repeat(128));
        assertThat(seen.echoed()).isEqualTo(seen.bound());
    }

    @Test
    @DisplayName("a closing bracket and spaces cannot forge the rest of a plain log line")
    void bracketsAndSpacesAreReplaced() throws Exception {
        Seen seen = run("  x] ERROR forged line  ");
        assertThat(seen.bound()).isEqualTo("x__ERROR_forged_line");
        assertThat(seen.echoed()).isEqualTo(seen.bound());
    }

    @Test
    @DisplayName("a blank id gets a generated one, as a missing header does")
    void blankIdIsGenerated() throws Exception {
        Seen seen = run("   ");
        assertThat(seen.bound()).isNotNull();
        assertThat(UUID.fromString(seen.bound())).isNotNull();
        assertThat(seen.echoed()).isEqualTo(seen.bound());
    }

    @Test
    @DisplayName("a missing header gets a generated id")
    void missingIdIsGenerated() throws Exception {
        Seen seen = run(null);
        assertThat(UUID.fromString(seen.bound())).isNotNull();
        assertThat(seen.echoed()).isEqualTo(seen.bound());
    }
}
