package edu.upc.dtak.aran.adapter.persistence;

import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLParameters;
import java.io.IOException;
import java.net.Authenticator;
import java.net.CookieHandler;
import java.net.InetSocketAddress;
import java.net.ProxySelector;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.stream.Stream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;

@DisplayName("HttpJdbcDriverDownloader — a first driver load")
class HttpJdbcDriverDownloaderTest {

    @TempDir Path cacheDir;

    /**
     * Stalls the MySQL jar's download until released, and fails every other download at once:
     * the test needs no network, and a failed download is a load that finished.
     */
    private static final class StallingClient extends HttpClient {
        final CountDownLatch mysqlStarted = new CountDownLatch(1);
        final CountDownLatch release = new CountDownLatch(1);
        final List<HttpRequest> requests = new CopyOnWriteArrayList<>();

        @Override
        public <T> CompletableFuture<HttpResponse<T>> sendAsync(
                HttpRequest request, HttpResponse.BodyHandler<T> handler) {
            requests.add(request);
            IOException noNetwork = new IOException("no network in this test: " + request.uri());
            if (!request.uri().toString().contains("mysql-connector-j")) {
                return CompletableFuture.failedFuture(noNetwork);
            }
            mysqlStarted.countDown();
            return CompletableFuture.supplyAsync(() -> {
                try {
                    release.await();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                throw new CompletionException(noNetwork);
            });
        }

        @Override public Optional<CookieHandler> cookieHandler() { return Optional.empty(); }
        @Override public Optional<Duration> connectTimeout() { return Optional.empty(); }
        @Override public Redirect followRedirects() { return Redirect.NEVER; }
        @Override public Optional<ProxySelector> proxy() { return Optional.empty(); }
        @Override public SSLContext sslContext() { throw new UnsupportedOperationException(); }
        @Override public SSLParameters sslParameters() { throw new UnsupportedOperationException(); }
        @Override public Optional<Authenticator> authenticator() { return Optional.empty(); }
        @Override public Version version() { return Version.HTTP_1_1; }
        @Override public Optional<Executor> executor() { return Optional.empty(); }
        @Override public <T> HttpResponse<T> send(
                HttpRequest request, HttpResponse.BodyHandler<T> handler) {
            throw new UnsupportedOperationException();
        }
        @Override public <T> CompletableFuture<HttpResponse<T>> sendAsync(
                HttpRequest request, HttpResponse.BodyHandler<T> handler,
                HttpResponse.PushPromiseHandler<T> pushPromiseHandler) {
            throw new UnsupportedOperationException();
        }
    }

    @Test
    @DisplayName("a stalled download for one engine does not hold another engine's first load")
    void stalledDownloadDoesNotBlockAnotherEngine() throws Exception {
        StallingClient client = new StallingClient();
        HttpJdbcDriverDownloader downloader = new HttpJdbcDriverDownloader(
                cacheDir.toString(), client, HttpJdbcDriverDownloader.DOWNLOAD_TIMEOUT);

        Thread mysql = new Thread(() -> {
            try {
                downloader.loadDriver("MYSQL");
            } catch (Exception expected) {
                // the stub fails it once released
            }
        }, "mysql-first-load");
        mysql.start();
        try {
            assertThat(client.mysqlStarted.await(10, TimeUnit.SECONDS)).isTrue();

            // MariaDB's load reaches its own download and finishes while MySQL's still waits.
            assertTimeoutPreemptively(Duration.ofSeconds(10), () ->
                    assertThatThrownBy(() -> downloader.loadDriver("MARIADB"))
                            .hasMessageContaining("mariadb-java-client"));
            assertThat(mysql.isAlive()).as("the MySQL download is still stalled").isTrue();
        } finally {
            client.release.countDown();
            mysql.join(10_000);
        }
    }

    @Test
    @DisplayName("a driver download carries a request timeout, so a stalled one fails instead of hanging")
    void downloadHasRequestTimeout() {
        StallingClient client = new StallingClient();
        HttpJdbcDriverDownloader downloader = new HttpJdbcDriverDownloader(
                cacheDir.toString(), client, HttpJdbcDriverDownloader.DOWNLOAD_TIMEOUT);

        assertThatThrownBy(() -> downloader.loadDriver("MARIADB")).isInstanceOf(IOException.class);

        assertThat(client.requests).singleElement()
                .satisfies(r -> assertThat(r.timeout()).contains(Duration.ofMinutes(5)));
    }

    @Test
    @DisplayName("a download whose body stalls after the headers fails within the timeout and leaves no partial jar")
    void downloadStalledMidBodyIsBounded() throws Exception {
        CountDownLatch release = new CountDownLatch(1);
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.setExecutor(Executors.newCachedThreadPool());
        server.createContext("/", exchange -> {
            // Headers promise a whole jar; the body stops after its first few kilobytes.
            exchange.sendResponseHeaders(200, 10_000_000);
            exchange.getResponseBody().write(new byte[4096]);
            exchange.getResponseBody().flush();
            try {
                release.await();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            exchange.close();
        });
        server.start();
        URI local = URI.create("http://127.0.0.1:" + server.getAddress().getPort() + "/driver.jar");
        HttpClient toLocal = new RewritingHttpClient(HttpClient.newHttpClient(),
                r -> HttpRequest.newBuilder(r, (n, v) -> true).uri(local).build());
        HttpJdbcDriverDownloader downloader =
                new HttpJdbcDriverDownloader(cacheDir.toString(), toLocal, Duration.ofSeconds(1));
        try {
            assertTimeoutPreemptively(Duration.ofSeconds(10), () ->
                    assertThatThrownBy(() -> downloader.loadDriver("MARIADB"))
                            .isInstanceOf(IOException.class)
                            .hasMessageContaining("did not finish within"));
            try (Stream<Path> left = Files.list(cacheDir)) {
                assertThat(left).isEmpty();
            }
        } finally {
            release.countDown();
            server.stop(0);
        }
    }
}
