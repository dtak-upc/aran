package edu.upc.dtak.aran.app.config;

import java.sql.Connection;
import java.sql.Driver;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.beans.factory.config.BeanDefinition;
import org.springframework.beans.factory.config.BeanFactoryPostProcessor;
import org.springframework.boot.jdbc.autoconfigure.JdbcConnectionDetails;
import org.springframework.context.annotation.Bean;
import org.springframework.jdbc.datasource.SimpleDriverDataSource;
import org.springframework.stereotype.Component;
import org.springframework.util.ClassUtils;

/**
 * Refuses to start a second backend against a database another backend already serves.
 *
 * <p>The job substrate assumes one backend process: {@link OrphanedJobSweep} fails every PENDING
 * or RUNNING job at startup, which is only right when no other process is working on one. A second
 * instance — a rolling update that starts the new container before stopping the old one, a
 * {@code --scale 2} — used to sweep the first one's live imports, compiles and materializations.
 * The sweep takes this bean as a constructor argument, and Flyway's migration depends on it, so
 * the lock is held before either runs.
 *
 * <p>The lock is a PostgreSQL session-level advisory lock on a connection of its own, opened with
 * the datasource's URL and credentials but outside the pool: Hikari recycles its connections, and
 * a recycled connection takes its session's locks with it. A session lock dies with its
 * session: when a killed process's host closes the socket, Postgres frees the lock at once and a
 * restart does not trip over its own old lock. When the host itself dies or the network is cut, no
 * close reaches Postgres, and the session — with its lock — lives until the server's TCP keepalive
 * gives up on it. The holder asks its session for short keepalives ({@link #keepAlive}), so that
 * is about a minute instead of the two hours of a default Linux kernel. A replacement is refused
 * until then; the operator can end the stale session with {@code pg_terminate_backend} or start
 * once with the check off.
 *
 * <p>If the connection drops while the process runs, the lock is lost and nothing notices; a
 * second process could then start. That is accepted: the lock protects startup, which is when the
 * sweep runs.
 */
@Component
@NullMarked
public class SingleInstanceLock implements AutoCloseable {

    private static final Logger log = LoggerFactory.getLogger(SingleInstanceLock.class);

    /**
     * The advisory lock's key, fixed for good: a backend of another release that used a different
     * key would not see this one's lock. The bytes spell "ARANJOBS".
     */
    static final long LOCK_KEY = 0x4152414E4A4F4253L;

    static final String REFUSAL = "Another Aran backend is already running against this database,"
            + " and this release supports one. Stop the other backend before starting this one.";

    private final @Nullable Connection holder;

    public SingleInstanceLock(JdbcConnectionDetails database,
                              @Value("${aran.single-instance.enforce:true}") boolean enforce)
            throws SQLException {
        if (!enforce) {
            log.warn("aran.single-instance.enforce is false: a second backend against this database"
                    + " would not be refused, and its startup would fail this one's running jobs");
            this.holder = null;
            return;
        }
        Connection connection = open(database);
        keepAlive(connection);
        boolean granted;
        try (PreparedStatement lock = connection.prepareStatement("SELECT pg_try_advisory_lock(?)")) {
            lock.setLong(1, LOCK_KEY);
            try (ResultSet rs = lock.executeQuery()) {
                granted = rs.next() && rs.getBoolean(1);
            }
        } catch (SQLException | RuntimeException e) {
            connection.close();
            throw e;
        }
        if (!granted) {
            connection.close();
            log.error(REFUSAL);
            throw new IllegalStateException(REFUSAL);
        }
        this.holder = connection;
    }

    /**
     * A connection straight from the datasource's driver, not through {@code DriverManager}: its
     * registry and login timeout are JVM-global, and the build forbids it in main code.
     */
    private static Connection open(JdbcConnectionDetails database) throws SQLException {
        Class<? extends Driver> driver;
        try {
            driver = ClassUtils.forName(database.getDriverClassName(), SingleInstanceLock.class.getClassLoader())
                    .asSubclass(Driver.class);
        } catch (ClassNotFoundException e) {
            throw new IllegalStateException("The database driver " + database.getDriverClassName()
                    + " is not on the classpath", e);
        }
        SimpleDriverDataSource source = new SimpleDriverDataSource();
        source.setDriverClass(driver);
        source.setUrl(database.getJdbcUrl());
        source.setUsername(database.getUsername());
        source.setPassword(database.getPassword());
        return source.getConnection();
    }

    /**
     * Asks the server to probe this session's connection after 30 s of silence and to give up on
     * it after three unanswered probes 10 s apart. The lock's connection is idle for the whole life
     * of the process, so without this a backend whose host died held the lock until the kernel's
     * own keepalive gave up, two hours by default, and its replacement was refused for that long.
     * Best effort: the settings are ignored on a Unix socket, and a server that refuses them
     * leaves the kernel's defaults, which is where this started.
     */
    static void keepAlive(Connection connection) {
        try (Statement set = connection.createStatement()) {
            set.execute("SET tcp_keepalives_idle = 30");
            set.execute("SET tcp_keepalives_interval = 10");
            set.execute("SET tcp_keepalives_count = 3");
        } catch (SQLException e) {
            log.warn("Could not shorten the TCP keepalive of the single-instance lock's session;"
                    + " after a host failure the lock may outlive its backend for longer: {}",
                    e.getMessage());
        }
    }

    /**
     * Makes Flyway's migration wait for the lock. Without it, a refused backend of a newer release
     * migrated the database under the running one before it refused to start. The persistence
     * adapter brings Flyway in at runtime only, so the initializer is found by its class name.
     */
    @Bean
    static BeanFactoryPostProcessor migrateAfterSingleInstanceLock() {
        return beanFactory -> {
            String initializer = "org.springframework.boot.flyway.autoconfigure.FlywayMigrationInitializer";
            if (!ClassUtils.isPresent(initializer, SingleInstanceLock.class.getClassLoader())) {
                return;
            }
            Class<?> type = ClassUtils.resolveClassName(initializer, SingleInstanceLock.class.getClassLoader());
            String[] lockNames = beanFactory.getBeanNamesForType(SingleInstanceLock.class, true, false);
            for (String name : beanFactory.getBeanNamesForType(type, true, false)) {
                BeanDefinition definition = beanFactory.getBeanDefinition(name);
                String[] dependsOn = definition.getDependsOn() == null ? new String[0] : definition.getDependsOn();
                String[] merged = java.util.Arrays.copyOf(dependsOn, dependsOn.length + lockNames.length);
                System.arraycopy(lockNames, 0, merged, dependsOn.length, lockNames.length);
                definition.setDependsOn(merged);
            }
        };
    }

    /** Releases the lock by closing its connection; Spring calls it when the context closes. */
    @Override
    public void close() throws SQLException {
        if (holder != null) {
            holder.close();
        }
    }
}
