package edu.upc.dtak.aran.app.security;

import edu.upc.dtak.aran.core.util.RequestTrace;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.UUID;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;
import org.slf4j.MDC;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Assigns a correlation ID to every request and exposes it in:
 * <ul>
 *   <li>The SLF4J MDC as {@code correlationId} — on every log line of the request and of the
 *       jobs it starts: in brackets in the plain console format ({@code logging.pattern.correlation}
 *       in {@code application.yml}), as a field in the ECS format.</li>
 *   <li>The {@code X-Correlation-ID} response header — echo'd back to the caller.</li>
 * </ul>
 *
 * <p>The ID is taken from the incoming {@code X-Correlation-ID} request header if
 * present, trimmed, cut to 128 characters and with every character other than a letter, a digit,
 * {@code .}, {@code _}, {@code :} or {@code -} replaced by {@code _}; a missing or blank header
 * gets a new UUID. That cleaned value is the one bound, echoed and forwarded. This allows callers (the SPA, the
 * gateway, or integration tests) to inject a trace ID that threads through the
 * entire request, including any downstream calls to aran-lake and freyja and the
 * background jobs it starts (they inherit the MDC through {@code ThreadConfig}'s
 * task decorator). The key and header names are {@link RequestTrace}'s, which the
 * modules that make those calls read too.
 *
 * <p>Runs at {@link Ordered#HIGHEST_PRECEDENCE}{@code + 1} — just after
 * {@link org.apache.catalina.filters.RemoteIpFilter} which resolves the real
 * client IP, so the MDC already has the correct address when this filter fires.
 * All subsequent filters and code see the correlation ID in MDC.
 */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE + 1)
public class CorrelationIdFilter extends OncePerRequestFilter {

    private static final int MAX_LENGTH = 128;
    private static final Pattern UNSAFE = Pattern.compile("[^A-Za-z0-9._:-]");

    @Override
    protected void doFilterInternal(HttpServletRequest request,
                                    HttpServletResponse response,
                                    FilterChain chain) throws ServletException, IOException {
        String id = clean(request.getHeader(RequestTrace.CORRELATION_ID_HEADER));
        if (id.isEmpty()) {
            id = UUID.randomUUID().toString();
        }
        MDC.put(RequestTrace.CORRELATION_ID_KEY, id);
        response.setHeader(RequestTrace.CORRELATION_ID_HEADER, id);
        try {
            chain.doFilter(request, response);
        } finally {
            MDC.remove(RequestTrace.CORRELATION_ID_KEY);
        }
    }

    /**
     * The caller chooses this value, and it is printed on every plain-format log line of the
     * request: kept verbatim, a header such as {@code x] ERROR …} would forge the rest of a line.
     * The length matches the lake's cut, so one id reads the same in every service's logs.
     */
    static String clean(@Nullable String header) {
        if (header == null) {
            return "";
        }
        String trimmed = header.strip();
        if (trimmed.length() > MAX_LENGTH) {
            trimmed = trimmed.substring(0, MAX_LENGTH);
        }
        return UNSAFE.matcher(trimmed).replaceAll("_");
    }
}
