package edu.upc.dtak.aran.app.source;

import edu.upc.dtak.aran.core.domain.ConnectionCause;
import edu.upc.dtak.aran.core.domain.DriverDownloader;
import edu.upc.dtak.aran.core.domain.RelationalConnectionTester;
import edu.upc.dtak.aran.core.domain.RelationalDatabaseRepository;
import edu.upc.dtak.aran.core.service.ConnectionFailures;
import edu.upc.dtak.aran.core.service.DataRepositoryService;
import edu.upc.dtak.aran.core.service.DataRepositoryService.ConnectionTestResult;
import edu.upc.dtak.aran.core.service.JdbcDriverRegistry;
import java.net.http.HttpTimeoutException;
import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.sql.Driver;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.SQLFeatureNotSupportedException;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Properties;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

/**
 * The relational connection test over JDBC: load the engine's driver, connect with the probe's
 * bounds, read the server's version, check the schema and count the tables. The JDBC half of the
 * classification lives here too (the driver's SQLState and vendor code); the sentences and the
 * fields they concern stay with {@link ConnectionFailures}.
 */
@Component
@NullMarked
public class JdbcConnectionTester implements RelationalConnectionTester {

    // The service's category, so a log filter set on the connection test before this class
    // existed keeps matching its lines.
    private static final Logger log = LoggerFactory.getLogger(DataRepositoryService.class);

    /**
     * What each engine's driver reports, checked against a real server of each (PostgreSQL 17 with
     * PgJDBC 42.7, MySQL 8.4 with Connector/J 9.2, MariaDB 11 with MariaDB Connector/J 3.5) or, for
     * the rows marked, the server's own error reference. Other engines have no row: their codes
     * were never watched, and a guessed row would send a person to the wrong field.
     *
     * <p>PostgreSQL is keyed by SQLState, which its server sets precisely. MySQL and MariaDB are
     * keyed by the vendor code, because their SQLState 42000 covers both "no such database"
     * (1049) and "access denied to this database" (1044).
     */
    private static final Map<String, ConnectionCause> POSTGRES_STATES = Map.of(
            "28P01", ConnectionCause.AUTHENTICATION,      // wrong password, and an unknown user
            "28000", ConnectionCause.PERMISSION_DENIED,   // pg_hba.conf rejects, or role cannot log in
            "3D000", ConnectionCause.DATABASE_NOT_FOUND,
            "42501", ConnectionCause.PERMISSION_DENIED,   // no CONNECT privilege on the database
            "53300", ConnectionCause.SOURCE_ERROR,        // too many connections (error reference)
            "57P03", ConnectionCause.SOURCE_ERROR);       // starting up or shutting down (error reference)

    private static final Map<Integer, ConnectionCause> MYSQL_CODES = Map.of(
            1045, ConnectionCause.AUTHENTICATION,
            1049, ConnectionCause.DATABASE_NOT_FOUND,     // only to a user who may see every database
            1044, ConnectionCause.PERMISSION_DENIED,      // also what a missing database reads as to others
            1130, ConnectionCause.PERMISSION_DENIED,      // host not allowed to connect (error reference)
            1040, ConnectionCause.SOURCE_ERROR);          // too many connections (error reference)

    private static final Pattern DOWNLOAD_STATUS = Pattern.compile("HTTP status: (\\d{3})");

    private final DriverDownloader driverDownloader;

    public JdbcConnectionTester(DriverDownloader driverDownloader) {
        this.driverDownloader = driverDownloader;
    }

    @Override
    public ConnectionTestResult test(RelationalDatabaseRepository repo) {
        log.info("Testing connection to database engine {} at {}:{}", repo.engine(), repo.host(), repo.port());

        Optional<JdbcDriverRegistry.DriverMetadata> metaOpt = JdbcDriverRegistry.get(repo.engine());
        if (metaOpt.isEmpty()) {
            String msg = "Engine '" + repo.engine() + "' is not registered in the driver registry";
            log.warn(msg);
            return ConnectionTestResult.fail(ConnectionCause.SETTINGS_REFUSED, List.of("engine"),
                    "Aran has no driver for engine '" + repo.engine() + "'. Pick another Engine.", msg);
        }

        JdbcDriverRegistry.DriverMetadata meta = metaOpt.get();
        String url = meta.url(repo.host(), repo.port(), repo.database());

        Driver driver;
        try {
            driver = driverDownloader.loadDriver(repo.engine());
        } catch (Exception e) {
            // A download refused by Maven Central or a checksum that does not match is a result
            // to show beside the form, not an error page: nothing was dialed.
            if (e instanceof InterruptedException) {
                Thread.currentThread().interrupt();
            }
            log.error("Could not load the {} driver for a connection test", repo.engine(), e);
            return ConnectionTestResult.fail(ConnectionFailures.driverUnavailable(repo.engine()),
                    driverFailureDetail(e));
        }

        Properties props = JdbcDriverRegistry.connectionProperties(
                repo.engine(), repo.username(), repo.password(), JdbcDriverRegistry.PROBE_SOCKET_TIMEOUT);
        log.debug("Establishing connection using JDBC URL: {}", url);
        try (Connection conn = driver.connect(url, props)) {
            if (conn == null) {
                // The URL is not in the details: it is a full connection string.
                return ConnectionTestResult.fail(ConnectionFailures.unknown(),
                        "The " + repo.engine() + " driver did not accept the connection URL Aran built.");
            }
            // The schema check below reads over this connection; an engine whose driver takes no
            // socket timeout property gets the same bound here.
            try {
                conn.setNetworkTimeout(Runnable::run,
                        (int) JdbcDriverRegistry.PROBE_SOCKET_TIMEOUT.toMillis());
            } catch (SQLFeatureNotSupportedException e) {
                log.debug("The {} driver takes no network timeout; its socket timeout bounds the probe",
                        repo.engine());
            }
            DatabaseMetaData dbMeta = conn.getMetaData();
            String versionInfo = dbMeta.getDatabaseProductName() + " " + dbMeta.getDatabaseProductVersion();
            return afterConnect(conn, repo, versionInfo);
        } catch (SQLException e) {
            String sqlState = e.getSQLState() != null ? " [SQLState=" + e.getSQLState() + "]" : "";
            String detail = e.getMessage() + sqlState;
            log.error("JDBC connection test failed — {}", detail);
            return ConnectionTestResult.fail(diagnose(repo, e), detail);
        } catch (RuntimeException e) {
            throw e;
        } catch (Exception e) {
            String detail = e.getClass().getSimpleName() + ": " + e.getMessage();
            log.error("Failed to test connection to relational database", e);
            return ConnectionTestResult.fail(diagnose(repo, e), detail);
        }
    }

    /** The driver's own codes first, then the transport under them. */
    static ConnectionFailures.Diagnosis diagnose(RelationalDatabaseRepository repo, Throwable failure) {
        if (failure instanceof SQLException sql) {
            ConnectionCause cause = sqlCause(repo.engine(), sql);
            // 1044 is how MySQL and MariaDB answer a missing database to a user who may not see
            // every database, so its sentence cannot say which of the two it is.
            if (cause == ConnectionCause.PERMISSION_DENIED && isMySqlFamily(repo.engine())
                    && sql.getErrorCode() == 1044) {
                return ConnectionFailures.databaseRefusedOrMissing(repo);
            }
            return ConnectionFailures.relational(repo, cause, failure);
        }
        return ConnectionFailures.relational(repo, null, failure);
    }

    static @Nullable ConnectionCause sqlCause(@Nullable String engine, SQLException e) {
        String normalized = engine == null ? "" : engine.trim().toUpperCase(Locale.ROOT);
        if (normalized.equals("POSTGRESQL")) {
            return e.getSQLState() == null ? null : POSTGRES_STATES.get(e.getSQLState());
        }
        if (isMySqlFamily(normalized)) {
            return MYSQL_CODES.get(e.getErrorCode());
        }
        return null;
    }

    private static boolean isMySqlFamily(@Nullable String engine) {
        String normalized = engine == null ? "" : engine.trim().toUpperCase(Locale.ROOT);
        return normalized.equals("MYSQL") || normalized.equals("MARIADB");
    }

    /**
     * What a failed driver load tells the person, by kind. The exception's own text is logged,
     * never shown: a file-system failure names the server's driver cache, and a download failure
     * the repository URL it asked.
     */
    static String driverFailureDetail(Exception e) {
        if (e instanceof SecurityException) {
            return "The downloaded driver did not match its published checksum.";
        }
        Matcher status = DOWNLOAD_STATUS.matcher(String.valueOf(e.getMessage()));
        if (status.find()) {
            return "Maven Central refused the driver download (HTTP " + status.group(1) + ").";
        }
        if (e instanceof java.nio.file.FileSystemException) {
            return "Aran could not write the driver to its cache on the server.";
        }
        ConnectionCause transport = ConnectionFailures.transportCause(e, httpTimedOut(e));
        if (transport == ConnectionCause.TIMED_OUT || e instanceof java.util.concurrent.TimeoutException
                || String.valueOf(e.getMessage()).contains("did not finish within")) {
            return "The driver download from Maven Central did not finish in time.";
        }
        if (transport != null) {
            return "Aran could not reach Maven Central to download the driver.";
        }
        if (e instanceof java.io.IOException) {
            return "Aran could not download or store the driver; the server's log says why.";
        }
        return "The driver could not be loaded; the server's log says why.";
    }

    /** The driver download goes over Java's HTTP client, whose deadlines only its type names. */
    private static boolean httpTimedOut(Throwable failure) {
        List<Throwable> chain = new ArrayList<>();
        for (Throwable t = failure; t != null && !chain.contains(t); t = t.getCause()) {
            chain.add(t);
        }
        return chain.stream().anyMatch(HttpTimeoutException.class::isInstance);
    }

    /**
     * The schema check and the table count, once the connection has succeeded. Kept out of the
     * connect's own classification: a read that times out here would otherwise read as a host or
     * port that did not answer, and send the person to fields that are right.
     */
    private ConnectionTestResult afterConnect(Connection conn, RelationalDatabaseRepository repo,
                                              String versionInfo) {
        String connected = "Connected to " + repo.engine() + " at " + repo.host() + ":" + repo.port();
        int tables;
        try {
            tables = DataRepositoryService.listTables(conn, repo).size();
            if (tables == 0 && honoursSchema(repo) && !schemaExists(conn, repo)) {
                return ConnectionTestResult.fail(ConnectionFailures.schemaNotFound(repo), null);
            }
        } catch (SQLException e) {
            log.warn("Connected to {} but could not list its tables — {}", repo.engine(), e.getMessage());
            String sqlState = e.getSQLState() != null ? " [SQLState=" + e.getSQLState() + "]" : "";
            return ConnectionTestResult.fail(ConnectionCause.SOURCE_ERROR, List.of(),
                    connected + ", but listing its tables failed, so Aran has nothing to offer from it."
                            + " The source's own message says why.",
                    e.getMessage() + sqlState);
        }
        log.info("Successfully connected to {} database — server: {}", repo.engine(), versionInfo);
        return ConnectionTestResult.ok(connected + ". Server: " + versionInfo + ". " + tablesSeen(repo, tables));
    }

    /**
     * Whether the engine's driver reads a schema pattern at all. MySQL Connector/J and MariaDB
     * Connector/J treat the database as the catalog and ignore the pattern, so a missing schema
     * there is not something a table list can reveal.
     */
    private static boolean honoursSchema(RelationalDatabaseRepository repo) {
        return DataRepositoryService.schemaPatternOf(repo) != null && !isMySqlFamily(repo.engine());
    }

    private static boolean schemaExists(Connection conn, RelationalDatabaseRepository repo) throws SQLException {
        try (ResultSet rs = conn.getMetaData().getSchemas(null, DataRepositoryService.schemaPatternOf(repo))) {
            return rs.next();
        }
    }

    /**
     * What a successful test saw: an empty or misspelled schema connects fine and then offers
     * nothing to add, so the count is part of the answer.
     */
    private static String tablesSeen(RelationalDatabaseRepository repo, int tables) {
        String count = tables == 0 ? "no tables or views"
                : tables == 1 ? "1 table or view"
                : tables + " tables and views";
        return honoursSchema(repo)
                ? "Schema '" + repo.schema() + "' has " + count + " Aran can list."
                : "Aran can list " + count + " here.";
    }
}
