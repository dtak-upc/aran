package edu.upc.dtak.aran.app.config;

import static org.assertj.core.api.Assertions.assertThat;

import edu.upc.dtak.aran.app.BaseIntegrationTest;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Duration;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.BeanFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.autoconfigure.AutoConfigurations;
import org.springframework.boot.jdbc.autoconfigure.DataSourceAutoConfiguration;
import org.springframework.boot.jdbc.autoconfigure.JdbcConnectionDetails;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;

/**
 * The single-instance lock against a real Postgres, in contexts of their own: the suite's cached
 * application contexts run with it off, since they share one database in one JVM. Each context
 * here is the datasource and the lock, which is what a second backend's startup reaches first.
 */
@DisplayName("Single-instance lock — a second backend against one database refuses to start")
class SingleInstanceLockIT extends BaseIntegrationTest {

    @Autowired JdbcConnectionDetails database;

    private ApplicationContextRunner backend() {
        return new ApplicationContextRunner()
                .withConfiguration(AutoConfigurations.of(DataSourceAutoConfiguration.class))
                .withUserConfiguration(SingleInstanceLock.class)
                .withPropertyValues(
                        "spring.datasource.url=" + database.getJdbcUrl(),
                        "spring.datasource.username=" + database.getUsername(),
                        "spring.datasource.password=" + database.getPassword());
    }

    /**
     * Postgres frees a session's advisory lock once its server process has noticed the close,
     * which is a moment after the client's close returns. Every test waits for that, here and
     * after each close below, instead of racing it.
     */
    @BeforeEach
    void lockIsFree() throws Exception {
        awaitNoLockHolder();
    }

    @Test
    @DisplayName("the second context fails with the message while the first keeps the lock; after the first closes a new one starts")
    void second_backend_is_refused_until_the_first_stops() throws Exception {
        // The first runs on the default, so the default is proven to be on.
        backend().run(first -> {
            assertThat(first).hasNotFailed();

            backend().withPropertyValues("aran.single-instance.enforce=true").run(second -> {
                assertThat(second).hasFailed();
                assertThat(second.getStartupFailure())
                        .rootCause()
                        .hasMessage(SingleInstanceLock.REFUSAL);
            });

            assertThat(first).hasNotFailed();
            assertThat(lockHolders())
                    .as("the refused start must not have taken or freed the first one's lock")
                    .isEqualTo(1);
        });

        awaitNoLockHolder(); // closing the context closes the connection, which frees a session lock
        backend().run(restarted -> assertThat(restarted).hasNotFailed());
    }

    @Test
    @DisplayName("a holder whose session ends without a clean shutdown leaves no lock behind")
    void a_dead_holder_frees_the_lock() throws Exception {
        // A killed process's connection ends without the context's close; Postgres drops the
        // session's advisory locks either way. Aborting the connection is that, short of a kill.
        Connection crashed = connect();
        try (PreparedStatement lock = crashed.prepareStatement("SELECT pg_advisory_lock(?)")) {
            lock.setLong(1, SingleInstanceLock.LOCK_KEY);
            lock.execute();
        }
        backend().run(refused -> assertThat(refused).hasFailed());

        crashed.abort(Runnable::run);
        awaitNoLockHolder();

        backend().run(restarted -> assertThat(restarted).hasNotFailed());
    }

    @Test
    @DisplayName("the holder's session asks for short TCP keepalives, so a dead host's lock is freed in about a minute")
    void the_holder_session_probes_its_connection() throws Exception {
        try (Connection session = connect()) {
            SingleInstanceLock.keepAlive(session);

            assertThat(setting(session, "tcp_keepalives_idle")).isEqualTo("30");
            assertThat(setting(session, "tcp_keepalives_interval")).isEqualTo("10");
            assertThat(setting(session, "tcp_keepalives_count")).isEqualTo("3");
        }
    }

    private static String setting(Connection c, String name) throws SQLException {
        try (PreparedStatement q = c.prepareStatement("SELECT current_setting(?)")) {
            q.setString(1, name);
            try (ResultSet rs = q.executeQuery()) {
                rs.next();
                return rs.getString(1);
            }
        }
    }

    @Test
    @DisplayName("with enforcement off a second backend starts beside the first, as the test suite's contexts do")
    void off_means_no_lock() {
        backend().run(first -> {
            assertThat(first).hasNotFailed();
            backend().withPropertyValues("aran.single-instance.enforce=false")
                    .run(second -> assertThat(second).hasNotFailed());
        });
    }

    @Test
    @DisplayName("a refused backend has not migrated the database: Flyway waits for the lock")
    void a_refused_backend_does_not_migrate() throws Exception {
        String schema = "wb_single_instance_probe";
        Class<?> flyway = Class.forName(
                "org.springframework.boot.flyway.autoconfigure.FlywayAutoConfiguration");
        try (Connection holder = connect();
             PreparedStatement lock = holder.prepareStatement("SELECT pg_advisory_lock(?)")) {
            lock.setLong(1, SingleInstanceLock.LOCK_KEY);
            lock.execute();

            new ApplicationContextRunner()
                    .withConfiguration(AutoConfigurations.of(DataSourceAutoConfiguration.class, flyway))
                    // Registered first, as the application's JPA wiring is: what decides the order
                    // is the dependency, not which bean Spring happens to reach first.
                    .withUserConfiguration(MigratesEarly.class, SingleInstanceLock.class)
                    .withPropertyValues(
                            "spring.datasource.url=" + database.getJdbcUrl(),
                            "spring.datasource.username=" + database.getUsername(),
                            "spring.datasource.password=" + database.getPassword(),
                            "spring.flyway.schemas=" + schema,
                            "spring.flyway.default-schema=" + schema)
                    .run(refused -> assertThat(refused.getStartupFailure())
                            .rootCause()
                            .hasMessage(SingleInstanceLock.REFUSAL));

            assertThat(schemaExists(holder, schema))
                    .as("Flyway creates its schema first thing when it migrates")
                    .isFalse();
        } finally {
            try (Connection c = connect(); PreparedStatement drop =
                    c.prepareStatement("DROP SCHEMA IF EXISTS " + schema + " CASCADE")) {
                drop.execute();
            }
        }
    }

    /** Stands for the entity manager factory, which asks for the migration before anything else. */
    static class MigratesEarly {
        MigratesEarly(BeanFactory beans) {
            beans.getBean("flywayInitializer");
        }
    }

    private static boolean schemaExists(Connection c, String schema) throws SQLException {
        try (PreparedStatement q = c.prepareStatement(
                "SELECT count(*) FROM information_schema.schemata WHERE schema_name = ?")) {
            q.setString(1, schema);
            try (ResultSet rs = q.executeQuery()) {
                rs.next();
                return rs.getLong(1) > 0;
            }
        }
    }

    private Connection connect() throws SQLException {
        return DriverManager.getConnection(
                database.getJdbcUrl(), database.getUsername(), database.getPassword());
    }

    private void awaitNoLockHolder() throws Exception {
        long deadline = System.nanoTime() + Duration.ofSeconds(10).toNanos();
        while (lockHolders() > 0) {
            assertThat(System.nanoTime())
                    .as("a closed holder's advisory lock was still held after 10 s")
                    .isLessThan(deadline);
            Thread.sleep(50);
        }
    }

    /** Sessions holding the lock now, from {@code pg_locks}: an advisory lock on a bigint key. */
    private long lockHolders() throws SQLException {
        try (Connection c = connect();
             PreparedStatement q = c.prepareStatement("""
                     SELECT count(*) FROM pg_locks
                      WHERE locktype = 'advisory' AND granted
                        AND classid = (? >> 32)::oid AND objid = (? & 4294967295)::oid
                        AND objsubid = 1
                     """)) {
            q.setLong(1, SingleInstanceLock.LOCK_KEY);
            q.setLong(2, SingleInstanceLock.LOCK_KEY);
            try (ResultSet rs = q.executeQuery()) {
                rs.next();
                return rs.getLong(1);
            }
        }
    }
}
