package edu.upc.dtak.aran.app.source;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.sun.net.httpserver.HttpServer;
import edu.upc.dtak.aran.core.domain.EndpointProbe.NoAnswerException;
import java.io.IOException;
import java.net.ConnectException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.URI;
import java.net.http.HttpConnectTimeoutException;
import java.net.http.HttpTimeoutException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/** The object-storage endpoint probe against real loopback sockets. */
class HttpEndpointProbeTest {

    private final HttpEndpointProbe probe = new HttpEndpointProbe();

    private static HttpServer answering(int status, List<String> reached) throws IOException {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            reached.add(exchange.getRequestURI().toString());
            exchange.sendResponseHeaders(status, -1);
            exchange.close();
        });
        server.start();
        return server;
    }

    @Test
    @DisplayName("an answer's status is returned as it is")
    void statusIsReturned() throws Exception {
        List<String> reached = new CopyOnWriteArrayList<>();
        HttpServer server = answering(403, reached);
        try {
            assertThat(probe.get(URI.create("http://127.0.0.1:" + server.getAddress().getPort() + "/")))
                    .isEqualTo(403);
            assertThat(reached).containsExactly("/");
        } finally {
            server.stop(0);
        }
    }

    @Test
    @DisplayName("a redirect is returned and not followed past the screen")
    void redirectIsNotFollowed() throws Exception {
        List<String> reachedTarget = new CopyOnWriteArrayList<>();
        HttpServer target = answering(200, reachedTarget);
        HttpServer redirector = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        redirector.createContext("/", exchange -> {
            exchange.getResponseHeaders().set("Location",
                    "http://127.0.0.1:" + target.getAddress().getPort() + "/latest/meta-data/");
            exchange.sendResponseHeaders(307, -1);
            exchange.close();
        });
        redirector.start();
        try {
            assertThat(probe.get(URI.create("http://127.0.0.1:" + redirector.getAddress().getPort())))
                    .isEqualTo(307);
            assertThat(reachedTarget).as("requests that reached the redirect's target").isEmpty();
        } finally {
            redirector.stop(0);
            target.stop(0);
        }
    }

    @Test
    @DisplayName("an endpoint that accepts the connection and never answers is no answer, and the client timed out")
    void silentEndpointTimesOut() throws Exception {
        probe.requestTimeout = Duration.ofMillis(300);
        // Never accepted: the kernel completes the handshake from the backlog, so the probe waits
        // out the HTTP client's own request deadline.
        try (var silent = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) {
            URI endpoint = URI.create("http://127.0.0.1:" + silent.getLocalPort());

            assertThatThrownBy(() -> probe.get(endpoint))
                    .isInstanceOfSatisfying(NoAnswerException.class, e -> {
                        assertThat(e.timedOut()).isTrue();
                        assertThat(e.getCause()).isInstanceOf(HttpTimeoutException.class);
                    });
        }
    }

    @Test
    @DisplayName("a refused connection is no answer, not a timeout, and carries the client's own exception")
    void refusedConnection() {
        assertThatThrownBy(() -> probe.get(URI.create("http://127.0.0.1:1")))
                .isInstanceOfSatisfying(NoAnswerException.class, e -> {
                    assertThat(e.timedOut()).isFalse();
                    assertThat(e.getCause()).isInstanceOf(ConnectException.class);
                });
    }

    @Test
    @DisplayName("a service that is not HTTP is no answer, not a timeout")
    void nonHttpServiceIsNoAnswer() throws Exception {
        try (var listener = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) {
            Thread banner = Thread.ofVirtual().start(() -> {
                try (var socket = listener.accept()) {
                    socket.getOutputStream().write(
                            "SSH-2.0-OpenSSH_9.6 internal-build-banner\r\n".getBytes(StandardCharsets.US_ASCII));
                    socket.getOutputStream().flush();
                    Thread.sleep(200);
                } catch (Exception ignored) {
                    // the probe closing first is fine
                }
            });
            URI endpoint = URI.create("http://127.0.0.1:" + listener.getLocalPort());

            assertThatThrownBy(() -> probe.get(endpoint))
                    .isInstanceOfSatisfying(NoAnswerException.class, e -> assertThat(e.timedOut()).isFalse());
            banner.join(2_000);
        }
    }

    @Test
    @DisplayName("an unchecked error from the client propagates as itself, not as no answer")
    void uncheckedClientErrorPropagates() {
        // The request builder accepts this port; only the client's send refuses it, unchecked.
        // Wrapping it would turn an address the client cannot use into an ordinary failed probe.
        assertThatThrownBy(() -> probe.get(URI.create("http://127.0.0.1:99999/")))
                .isExactlyInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("port out of range");
    }

    @Test
    @DisplayName("the client's deadline is found wherever the cause chain carries it")
    void timeoutAnywhereInTheChain() {
        assertThat(HttpEndpointProbe.timedOut(new HttpConnectTimeoutException("HTTP connect timed out"))).isTrue();
        assertThat(HttpEndpointProbe.timedOut(new IOException("wrapped",
                new HttpTimeoutException("deadline")))).isTrue();
        assertThat(HttpEndpointProbe.timedOut(new ConnectException("Connection refused"))).isFalse();
        assertThat(HttpEndpointProbe.timedOut(new IOException("the far end timed out"))).isFalse();
    }
}
