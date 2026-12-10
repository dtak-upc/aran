package edu.upc.dtak.aran.adapter.persistence;

import org.jspecify.annotations.NullMarked;

import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLParameters;
import java.io.IOException;
import java.net.Authenticator;
import java.net.CookieHandler;
import java.net.ProxySelector;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.function.UnaryOperator;

/**
 * An {@link HttpClient} that passes every request through {@code rewrite} before the delegate
 * sends it. Jena 5.2 builds its own update and Graph Store Protocol requests and offers no
 * timeout for them, so the client it is handed is the one place a timeout can be added.
 */
@NullMarked
final class RewritingHttpClient extends HttpClient {

    private final HttpClient delegate;
    private final UnaryOperator<HttpRequest> rewrite;

    RewritingHttpClient(HttpClient delegate, UnaryOperator<HttpRequest> rewrite) {
        this.delegate = delegate;
        this.rewrite = rewrite;
    }

    /** Gives {@code timeout} to every request that carries none of its own. */
    static HttpClient withDefaultTimeout(HttpClient delegate, Duration timeout) {
        return new RewritingHttpClient(delegate, request -> request.timeout().isPresent()
                ? request
                : HttpRequest.newBuilder(request, (name, value) -> true).timeout(timeout).build());
    }

    @Override
    public <T> HttpResponse<T> send(HttpRequest request, HttpResponse.BodyHandler<T> handler)
            throws IOException, InterruptedException {
        return delegate.send(rewrite.apply(request), handler);
    }

    @Override
    public <T> CompletableFuture<HttpResponse<T>> sendAsync(HttpRequest request,
            HttpResponse.BodyHandler<T> handler) {
        return delegate.sendAsync(rewrite.apply(request), handler);
    }

    @Override
    public <T> CompletableFuture<HttpResponse<T>> sendAsync(HttpRequest request,
            HttpResponse.BodyHandler<T> handler, HttpResponse.PushPromiseHandler<T> pushPromiseHandler) {
        return delegate.sendAsync(rewrite.apply(request), handler, pushPromiseHandler);
    }

    @Override public Optional<CookieHandler> cookieHandler() { return delegate.cookieHandler(); }
    @Override public Optional<Duration> connectTimeout() { return delegate.connectTimeout(); }
    @Override public Redirect followRedirects() { return delegate.followRedirects(); }
    @Override public Optional<ProxySelector> proxy() { return delegate.proxy(); }
    @Override public SSLContext sslContext() { return delegate.sslContext(); }
    @Override public SSLParameters sslParameters() { return delegate.sslParameters(); }
    @Override public Optional<Authenticator> authenticator() { return delegate.authenticator(); }
    @Override public Version version() { return delegate.version(); }
    @Override public Optional<Executor> executor() { return delegate.executor(); }
    @Override public void shutdown() { delegate.shutdown(); }
    @Override public void shutdownNow() { delegate.shutdownNow(); }
    @Override public boolean awaitTermination(Duration duration) throws InterruptedException {
        return delegate.awaitTermination(duration);
    }
    @Override public boolean isTerminated() { return delegate.isTerminated(); }
}
