package edu.upc.dtak.aran.operators.bootstrapping;

import edu.upc.dtak.aran.core.service.JdbcDriverRegistry;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.sql.SQLException;
import java.time.Duration;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.List;
import java.util.Properties;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;

/**
 * A server that accepts a connection and never speaks: the shape a connect timeout cannot catch,
 * because the TCP connect succeeds. Only the socket timeout the shared connection properties carry
 * ends the wait, here through the real PostgreSQL driver.
 */
@DisplayName("JDBC probes: a silent server is bounded by the socket timeout")
class JdbcProbeSocketTimeoutTest {

    private ServerSocket silent;
    private final List<Socket> accepted = new CopyOnWriteArrayList<>();

    @BeforeEach
    void startSilentServer() throws Exception {
        silent = new ServerSocket(0, 50, InetAddress.getLoopbackAddress());
        Thread acceptor = new Thread(() -> {
            try {
                while (!silent.isClosed()) {
                    accepted.add(silent.accept());
                }
            } catch (Exception closed) {
                // the test is over
            }
        }, "silent-server");
        acceptor.setDaemon(true);
        acceptor.start();
    }

    @AfterEach
    void stopSilentServer() throws Exception {
        silent.close();
        for (Socket s : accepted) {
            s.close();
        }
    }

    @Test
    @DisplayName("the PostgreSQL probe fails within the socket timeout instead of waiting for ever")
    void postgresProbeIsBounded() {
        String url = JdbcDriverRegistry.get("POSTGRESQL").orElseThrow()
                .url("127.0.0.1", silent.getLocalPort(), "any");
        Properties props = JdbcDriverRegistry.connectionProperties(
                "POSTGRESQL", "reader", "not-a-secret", Duration.ofSeconds(1));
        // PgJDBC bounds its own SSL request (sslResponseTimeout, 5 s), so with SSL on, a server
        // silent from the first byte is caught before the socket timeout matters. Past that
        // step (a server that answers the SSL request and then stalls, or SSL off) only the
        // socket timeout ends the wait.
        props.setProperty("sslmode", "disable");

        long start = System.nanoTime();
        assertTimeoutPreemptively(Duration.ofSeconds(20), () ->
                assertThatThrownBy(() -> new org.postgresql.Driver().connect(url, props))
                        .isInstanceOf(SQLException.class));
        assertThat(Duration.ofNanos(System.nanoTime() - start)).isLessThan(Duration.ofSeconds(5));
        assertThat(accepted).as("the driver did reach the server").isNotEmpty();
    }
}
