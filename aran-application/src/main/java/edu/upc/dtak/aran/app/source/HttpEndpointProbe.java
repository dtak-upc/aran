package edu.upc.dtak.aran.app.source;

import edu.upc.dtak.aran.core.domain.EndpointProbe;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import org.jspecify.annotations.NullMarked;
import org.springframework.stereotype.Component;

/** The object-storage endpoint probe over Java's HTTP client. */
@Component
@NullMarked
public class HttpEndpointProbe implements EndpointProbe {

    /** Fields rather than constants so a test can shorten them; the values are the probe's bounds. */
    Duration connectTimeout = Duration.ofMillis(5_000);
    Duration requestTimeout = Duration.ofMillis(10_000);

    @Override
    public int get(URI endpoint) throws NoAnswerException {
        HttpRequest request = HttpRequest.newBuilder()
                .uri(endpoint)
                .timeout(requestTimeout)
                .GET()
                .build();
        try {
            return buildHttpClient().send(request, HttpResponse.BodyHandlers.discarding()).statusCode();
        } catch (IOException | InterruptedException e) {
            throw new NoAnswerException(e, timedOut(e));
        }
    }

    /**
     * A new client per probe keeps state simple. Redirects are not followed: the guard screened the
     * configured endpoint, not wherever a {@code Location} header points, so a public host
     * answering 302 to the cloud metadata address would walk past it.
     */
    private HttpClient buildHttpClient() {
        return HttpClient.newBuilder()
                .connectTimeout(connectTimeout)
                .followRedirects(HttpClient.Redirect.NEVER)
                .proxy(java.net.ProxySelector.getDefault())
                .build();
    }

    /** Whether the client gave up on one of the probe's own deadlines, anywhere in the cause chain. */
    static boolean timedOut(Throwable failure) {
        List<Throwable> chain = new ArrayList<>();
        for (Throwable t = failure; t != null && !chain.contains(t); t = t.getCause()) {
            chain.add(t);
        }
        return chain.stream().anyMatch(HttpTimeoutException.class::isInstance);
    }
}
