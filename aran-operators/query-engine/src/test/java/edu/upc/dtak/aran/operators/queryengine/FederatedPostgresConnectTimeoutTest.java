package edu.upc.dtak.aran.operators.queryengine;

import edu.upc.dtak.aran.core.domain.RelationalDatabaseRepository;
import edu.upc.dtak.aran.core.domain.drift.FederatedScanExpression;
import edu.upc.dtak.aran.core.source.FederatedScan;
import edu.upc.dtak.aran.core.util.DuckDbSession;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;

import java.net.InetAddress;
import java.sql.Connection;
import java.sql.Statement;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * A live Postgres source that stops answering fails a query in seconds rather than holding it for
 * the operating system's TCP retries. A paused container is the source that does not answer: the
 * kernel still accepts the connection, and the server never replies to it, which is also what a
 * host that drops packets looks like to libpq once its SYN is lost.
 */
@Tag("docker")
class FederatedPostgresConnectTimeoutTest {

    private static PostgreSQLContainer<?> pg;

    @BeforeAll
    static void startPostgres() {
        pg = new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"));
        pg.start();
    }

    @AfterAll
    static void stopPostgres() {
        if (pg != null) {
            pg.stop();
        }
    }

    private static void attach(FederatedScan scan) throws Exception {
        try (Connection c = DuckDbSession.open(); Statement st = c.createStatement()) {
            for (String sql : scan.setupSql()) {
                st.execute(sql);
            }
            st.executeQuery("SELECT 1 FROM " + scan.attachAlias() + ".information_schema.tables LIMIT 1")
                    .close();
        }
    }

    @Test
    // Without the connect timeout the attach waits indefinitely; this turns a hang into a failure.
    @Timeout(value = 60, threadMode = Timeout.ThreadMode.SEPARATE_THREAD)
    @DisplayName("the attached-catalog setup answers a live source and gives up on a silent one within 20 seconds")
    void silentSourceFailsFast() throws Exception {
        // libpq spends connect_timeout on each address a host name resolves to, one after another;
        // on macOS "localhost" is both ::1 and 127.0.0.1, so the name would measure two timeouts.
        String host = InetAddress.getByName(pg.getHost()).getHostAddress();
        RelationalDatabaseRepository repo = new RelationalDatabaseRepository(
                UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), "src", "", "POSTGRESQL",
                host, pg.getMappedPort(5432), pg.getDatabaseName(), pg.getUsername(),
                pg.getPassword(), "public", true);
        FederatedScan scan = FederatedScanExpression.forRepository(repo, "t");

        // The connect timeout must not cost the read: a source that answers still attaches.
        attach(scan);

        pg.getDockerClient().pauseContainerCmd(pg.getContainerId()).exec();
        try {
            long started = System.nanoTime();
            assertThatThrownBy(() -> attach(scan)).hasMessageContaining("timeout expired");
            long seconds = (System.nanoTime() - started) / 1_000_000_000L;
            assertThat(seconds).as("seconds until the attach gave up").isLessThan(20L);
        } finally {
            pg.getDockerClient().unpauseContainerCmd(pg.getContainerId()).exec();
        }
    }
}
