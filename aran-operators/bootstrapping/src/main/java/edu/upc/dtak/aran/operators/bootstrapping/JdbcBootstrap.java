package edu.upc.dtak.aran.operators.bootstrapping;

import edu.upc.dtak.aran.core.domain.DriverDownloader;
import edu.upc.dtak.aran.core.service.JdbcDriverRegistry;
import edu.upc.dtak.aran.core.source.SourceDescriptor;
import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.sql.Driver;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Types;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Properties;
import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.ModelFactory;
import org.apache.jena.rdf.model.Resource;
import org.apache.jena.vocabulary.XSD;
import org.jspecify.annotations.NullMarked;

/**
 * Schema discovery over JDBC, from the catalog rather than from the rows.
 *
 * <p>This is the single highest-leverage connector Aran can have. Every other source kind needs
 * its own client, its own type system and its own idea of what a schema is; JDBC standardised all
 * three in 1997, and {@link DatabaseMetaData#getColumns} answers the question for Oracle, SQL
 * Server, DB2, Snowflake, Redshift, SQLite, Trino and anything else with a driver — from one
 * implementation.
 *
 * <p><b>Not one row is read.</b> The SPI requires it ("must use the catalog/describe API only and
 * never materialize rows"), and the requirement is not ceremonial: a bootstrap that did
 * {@code SELECT *} to infer types would be a table scan on someone's production database,
 * triggered by clicking Register in a web UI. The cost of introspecting a billion-row table here
 * is the same as introspecting an empty one.
 *
 * <p><b>The driver comes from {@link DriverDownloader}</b>, the path connection tests, previews,
 * the table extract and the catalog harvest all use: pinned coordinates and SHA-256 hashes,
 * loaded in a sandboxed classloader. This class opened its own connection through
 * {@code DriverManager} until 2026-09-07, and that was not merely a weaker copy of a security
 * control — it did not work. A driver the downloader loaded lives in a child
 * {@code URLClassLoader}, and {@code DriverManager.getConnection} re-resolves the driver class
 * through the <em>calling</em> loader before it will use it, so only the one vendor driver on the
 * application classpath (Postgres) was ever reachable. A federated MySQL or MariaDB repository —
 * both of which DuckDB can scan, so both of which {@code SourceAccess} grants FEDERATED — passed
 * test-connection, scan and preview and then failed here with "No suitable driver" (S4-4/S3-3).
 */
@NullMarked
final class JdbcBootstrap {

    private final DriverDownloader drivers;

    JdbcBootstrap(DriverDownloader drivers) {
        this.drivers = drivers;
    }

    Model bootstrap(SourceDescriptor source) throws SQLException {
        SourceDescriptor.Connection conn = java.util.Objects.requireNonNull(
                source.connection(), "the JDBC connector requires connection details");

        Model model = ModelFactory.createDefaultModel();
        // No snapshot: nothing has been copied into the lake, and inventing one would make the
        // catalog resolve a snapshot that does not exist. SourceAccess.resolve is what sends the
        // query engine to the source live instead.
        Resource cls = SourceGraphs.flatSourceClass(model, source.datasetId(), source.datasetName(),
                "", "JDBC", conn.table());

        Map<String, Integer> columns = describeColumns(conn);
        if (columns.isEmpty()) {
            throw new SQLException("no columns found for table '" + conn.table()
                    + "' — check the table name, the schema, and that the user may read it");
        }

        for (Map.Entry<String, Integer> column : columns.entrySet()) {
            SourceGraphs.sourceProperty(model, cls, source.datasetId(), source.datasetName(),
                    column.getKey(), xsdFor(column.getValue()));
        }
        return model;
    }

    /**
     * Column names and their JDBC types, in ordinal order.
     *
     * <p>A {@link LinkedHashMap} because the contract requires introspection to be deterministic:
     * drift detection compares fingerprints, and a connector whose property order depends on hash
     * iteration reports drift on a table nobody touched.
     */
    private Map<String, Integer> describeColumns(SourceDescriptor.Connection conn)
            throws SQLException {
        Map<String, Integer> columns = new LinkedHashMap<>();

        Driver driver;
        try {
            driver = drivers.loadDriver(conn.engine());
        } catch (Exception e) {
            // loadDriver declares `throws Exception` — a download, a hash mismatch and an unknown
            // engine all arrive here. Wrapped rather than propagated so the connector's one
            // SQLException-to-IOException translation keeps working, and the driver's own reason
            // is the most useful thing an operator gets.
            throw new SQLException("could not load the " + conn.engine() + " JDBC driver: "
                    + e.getMessage(), e);
        }

        // Bounded because this runs inside a web request: a blackholed MySQL or MariaDB host would
        // otherwise hold it for the OS's TCP retry schedule, and a server that accepts and never
        // speaks, for ever. A catalogue read has no legitimate long silence, so it takes the
        // probes' socket timeout.
        Properties props = JdbcDriverRegistry.connectionProperties(conn.engine(), conn.username(),
                conn.password(), JdbcDriverRegistry.PROBE_SOCKET_TIMEOUT);
        try (Connection jdbc = driver.connect(conn.jdbcUrl(), props)) {
            if (jdbc == null) {
                // Driver.connect returns null (rather than throwing) for a URL it does not
                // recognise — the one failure DriverManager used to report for us.
                throw new SQLException(
                        "the " + conn.engine() + " driver did not accept the connection URL");
            }
            DatabaseMetaData meta = jdbc.getMetaData();
            // Null schema means "any", which is what a user who did not specify one means. The
            // table name is passed as-is: getColumns treats it as a pattern, and quietly
            // upper-casing it here would break every case-sensitive database.
            //
            // The catalog is the connection's own, never null. On MySQL and MariaDB the catalog
            // IS the database and the schema argument is ignored, so a null catalog searches
            // every database the user can see: MariaDB answered a table named `events` with its
            // own two columns plus INFORMATION_SCHEMA.EVENTS' twenty-four, watched live against
            // MariaDB 11 (FederatedMariaDbBootstrapIT). PgJDBC ignores the catalog argument.
            try (ResultSet rs = meta.getColumns(jdbc.getCatalog(), conn.schema(), conn.table(), null)) {
                while (rs.next()) {
                    columns.put(rs.getString("COLUMN_NAME"), rs.getInt("DATA_TYPE"));
                }
            }
        }
        return columns;
    }

    /**
     * A JDBC type as an XSD type.
     *
     * <p>Deliberately coarse. The integration stage compares ranges to decide whether two
     * properties can be aligned, so what matters is that a number is not a string and a date is
     * not a number — not that DECIMAL(38,2) is distinguished from DECIMAL(10,4). Anything
     * unrecognised becomes a string, which is the safe direction: a value that is really a number
     * still compares and displays correctly as text, whereas guessing a numeric range for an
     * opaque vendor type produces a view that fails at query time.
     */
    private static Resource xsdFor(int jdbcType) {
        return switch (jdbcType) {
            case Types.BIT, Types.BOOLEAN -> XSD.xboolean;
            case Types.TINYINT, Types.SMALLINT, Types.INTEGER -> XSD.integer;
            case Types.BIGINT -> XSD.xlong;
            case Types.FLOAT, Types.REAL, Types.DOUBLE -> XSD.xdouble;
            case Types.NUMERIC, Types.DECIMAL -> XSD.decimal;
            case Types.DATE -> XSD.date;
            case Types.TIME, Types.TIME_WITH_TIMEZONE -> XSD.time;
            case Types.TIMESTAMP, Types.TIMESTAMP_WITH_TIMEZONE -> XSD.dateTime;
            default -> XSD.xstring;
        };
    }
}
