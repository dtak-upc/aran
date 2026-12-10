package edu.upc.dtak.aran.app.source;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import edu.upc.dtak.aran.core.domain.ConnectionCause;
import edu.upc.dtak.aran.core.domain.DriverDownloader;
import edu.upc.dtak.aran.core.domain.RelationalDatabaseRepository;
import java.net.ConnectException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.List;
import java.util.Properties;
import java.util.UUID;
import java.util.stream.Stream;
import javax.net.ssl.SSLHandshakeException;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;

/**
 * The relational connection test over stub drivers, and the table of what each engine's driver
 * codes mean. Each driver row is shaped as the driver really throws it (the SQLState, vendor code,
 * exception nesting and message seen against a real server of that engine), but built from plain
 * JDK exceptions so the table runs without a driver on the classpath.
 */
class JdbcConnectionTesterTest {

    private static final String PASSWORD = "s3cret-pw";

    private final DriverDownloader driverDownloader = mock(DriverDownloader.class);
    private final JdbcConnectionTester tester = new JdbcConnectionTester(driverDownloader);

    private static RelationalDatabaseRepository repo(String engine) {
        return new RelationalDatabaseRepository(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(),
                "src", "", engine, "db.example.org", 5432, "sales", "reader", PASSWORD, "public", false);
    }

    private static RelationalDatabaseRepository postgres(String host, String schema) {
        return new RelationalDatabaseRepository(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(),
                "My DB", "Description", "POSTGRESQL", host, 5432, "aran", "postgres", "secret", schema, false);
    }

    private static SQLException sql(String message, String state, int code) {
        return new SQLException(message, state, code);
    }

    private static <T extends Throwable> T causedBy(T outer, Throwable cause) {
        outer.initCause(cause);
        return outer;
    }

    static Stream<Arguments> driverFailures() {
        return Stream.of(
                // PgJDBC 42.7 against PostgreSQL 17
                Arguments.of("POSTGRESQL", sql("FATAL: password authentication failed for user \"reader\"", "28P01", 0),
                        ConnectionCause.AUTHENTICATION, List.of("username", "password")),
                Arguments.of("POSTGRESQL", sql("FATAL: database \"sales\" does not exist", "3D000", 0),
                        ConnectionCause.DATABASE_NOT_FOUND, List.of("database")),
                Arguments.of("POSTGRESQL", sql("FATAL: pg_hba.conf rejects connection for host …", "28000", 0),
                        ConnectionCause.PERMISSION_DENIED, List.of("username")),
                Arguments.of("POSTGRESQL", sql("FATAL: role \"reader\" is not permitted to log in", "28000", 0),
                        ConnectionCause.PERMISSION_DENIED, List.of("username")),
                Arguments.of("POSTGRESQL", sql("FATAL: permission denied for database \"sales\"", "42501", 0),
                        ConnectionCause.PERMISSION_DENIED, List.of("username")),
                Arguments.of("POSTGRESQL", sql("FATAL: sorry, too many clients already", "53300", 0),
                        ConnectionCause.SOURCE_ERROR, List.of()),
                Arguments.of("POSTGRESQL", sql("FATAL: the database system is starting up", "57P03", 0),
                        ConnectionCause.SOURCE_ERROR, List.of()),
                Arguments.of("POSTGRESQL", causedBy(sql("Connection to db.example.org:5432 refused.", "08001", 0),
                                new ConnectException("Connection refused")),
                        ConnectionCause.CONNECTION_REFUSED, List.of("port", "host")),
                Arguments.of("POSTGRESQL", causedBy(sql("The connection attempt failed.", "08001", 0),
                                new SocketTimeoutException("Connect timed out")),
                        ConnectionCause.TIMED_OUT, List.of("host", "port")),
                Arguments.of("POSTGRESQL", causedBy(sql("SSL error", "08006", 0),
                                new SSLHandshakeException("PKIX path building failed")),
                        ConnectionCause.TLS, List.of("host")),
                // MySQL Connector/J 9.2 against MySQL 8.4
                Arguments.of("MYSQL", sql("Access denied for user 'reader'@'172.17.0.1' (using password: YES)", "28000", 1045),
                        ConnectionCause.AUTHENTICATION, List.of("username", "password")),
                Arguments.of("MYSQL", sql("Unknown database 'sales'", "42000", 1049),
                        ConnectionCause.DATABASE_NOT_FOUND, List.of("database")),
                Arguments.of("MYSQL", sql("Access denied for user 'reader'@'%' to database 'sales'", "42000", 1044),
                        ConnectionCause.PERMISSION_DENIED, List.of("database", "username")),
                Arguments.of("MYSQL", sql("Host '10.0.0.9' is not allowed to connect to this MySQL server", "HY000", 1130),
                        ConnectionCause.PERMISSION_DENIED, List.of("username")),
                Arguments.of("MYSQL", sql("Too many connections", "08004", 1040),
                        ConnectionCause.SOURCE_ERROR, List.of()),
                Arguments.of("MYSQL", causedBy(sql("Communications link failure", "08S01", 0),
                                causedBy(new RuntimeException("Communications link failure"),
                                        new ConnectException("Connection refused"))),
                        ConnectionCause.CONNECTION_REFUSED, List.of("port", "host")),
                Arguments.of("MYSQL", causedBy(sql("Communications link failure", "08S01", 0),
                                causedBy(new RuntimeException("Communications link failure"),
                                        new SocketTimeoutException("Read timed out"))),
                        ConnectionCause.TIMED_OUT, List.of("host", "port")),
                // MariaDB Connector/J 3.5 against MariaDB 11
                Arguments.of("MARIADB", sql("(conn=3) Access denied for user 'reader'@'172.17.0.1' (using password: YES)", "28000", 1045),
                        ConnectionCause.AUTHENTICATION, List.of("username", "password")),
                Arguments.of("MARIADB", sql("(conn=7) Unknown database 'sales'", "42000", 1049),
                        ConnectionCause.DATABASE_NOT_FOUND, List.of("database")),
                Arguments.of("MARIADB", sql("(conn=4) Access denied for user 'reader'@'%' to database 'sales'", "42000", 1044),
                        ConnectionCause.PERMISSION_DENIED, List.of("database", "username")),
                Arguments.of("MARIADB", causedBy(sql("Socket fail to connect to db.example.org. Connection refused", "08000", 0),
                                new ConnectException("Connection refused")),
                        ConnectionCause.CONNECTION_REFUSED, List.of("port", "host")),
                Arguments.of("MARIADB", causedBy(sql("Socket timeout when connecting to db.example.org:5432. Read timed out", "08000", 0),
                                new SocketTimeoutException("Read timed out")),
                        ConnectionCause.TIMED_OUT, List.of("host", "port")),
                // Engines without a row fall back to the transport, then to UNKNOWN
                Arguments.of("ORACLE", sql("ORA-01017: invalid username/password; logon denied", "72000", 1017),
                        ConnectionCause.UNKNOWN, List.of()),
                Arguments.of("SQLSERVER", causedBy(sql("The TCP/IP connection to the host has failed.", "08S01", 0),
                                new ConnectException("Connection refused")),
                        ConnectionCause.CONNECTION_REFUSED, List.of("port", "host")),
                // A code one engine uses means nothing for another
                Arguments.of("POSTGRESQL", sql("Access denied", "28000", 1045),
                        ConnectionCause.PERMISSION_DENIED, List.of("username")),
                Arguments.of("MYSQL", sql("database does not exist", "3D000", 0),
                        ConnectionCause.UNKNOWN, List.of()),
                Arguments.of("POSTGRESQL", sql("An error occurred while setting up the SSL connection.", "08P01", 0),
                        ConnectionCause.UNKNOWN, List.of()),
                Arguments.of("POSTGRESQL", causedBy(sql("The connection attempt failed.", "08001", 0),
                                new UnknownHostException("db.example.org")),
                        ConnectionCause.HOST_NOT_FOUND, List.of("host")));
    }

    @ParameterizedTest(name = "{0} {1} -> {2}")
    @MethodSource("driverFailures")
    @DisplayName("a driver's failure names the cause and the fields it concerns, per engine")
    void driverFailureNamesCauseAndFields(String engine, Throwable failure, ConnectionCause cause,
                                          List<String> fields) {
        var diagnosis = JdbcConnectionTester.diagnose(repo(engine), failure);

        assertThat(diagnosis.cause()).isEqualTo(cause);
        assertThat(diagnosis.fields()).isEqualTo(fields);
        assertThat(diagnosis.sentence()).isNotBlank().doesNotContain(PASSWORD).doesNotContain("jdbc:");
    }

    @Test
    @DisplayName("the connection test bounds the connect and the socket, and counts what it can list")
    void connectionTestIsBounded() throws Exception {
        List<Properties> seen = new ArrayList<>();
        when(driverDownloader.loadDriver("POSTGRESQL")).thenReturn(StubDrivers.duckDbStandingInForTheSource(seen));

        var tested = tester.test(postgres("localhost", "public"));

        assertThat(tested.success()).isTrue();
        assertThat(tested.message()).endsWith("Schema 'public' has 1 table or view Aran can list.");
        // PgJDBC reads both in seconds; without the socket bound a server that accepts and never
        // speaks holds the request for ever.
        assertThat(seen).hasSize(1).allSatisfy(props -> assertThat(props)
                .containsEntry("user", "postgres")
                .containsEntry("connectTimeout", "10")
                .containsEntry("socketTimeout", "60"));
    }

    @Test
    @DisplayName("a connection to a schema that does not exist fails on the Schema field instead of passing empty")
    void missingSchemaFailsOnTheSchemaField() throws Exception {
        when(driverDownloader.loadDriver("POSTGRESQL"))
                .thenReturn(StubDrivers.duckDbStandingInForTheSource(new ArrayList<>()));

        var result = tester.test(postgres("localhost", "pubic"));

        assertThat(result.success()).isFalse();
        assertThat(result.cause()).isEqualTo(ConnectionCause.SCHEMA_NOT_FOUND);
        assertThat(result.fields()).containsExactly("schema");
        assertThat(result.message()).isEqualTo("Database 'aran' has no schema named 'pubic'. Check the Schema.");
    }

    @Test
    @DisplayName("a table list that times out after the connection succeeded says so, and marks no Host or Port")
    void tableListFailureAfterConnectIsNotAConnectFailure() throws Exception {
        when(driverDownloader.loadDriver("POSTGRESQL")).thenReturn(StubDrivers.tableListTimesOut());

        var result = tester.test(postgres("localhost", "public"));

        assertThat(result.success()).isFalse();
        assertThat(result.cause()).isEqualTo(ConnectionCause.SOURCE_ERROR);
        assertThat(result.fields()).isEmpty();
        assertThat(result.message()).startsWith("Connected to POSTGRESQL at localhost:5432, but")
                .doesNotContain("secret");
    }

    @Test
    @DisplayName("a driver that cannot be downloaded is a failed test naming the driver, not an error page")
    void driverDownloadFailureIsAResult() throws Exception {
        when(driverDownloader.loadDriver("POSTGRESQL")).thenThrow(new RuntimeException(
                "Failed to download driver JAR from Maven Central. HTTP status: 503"));

        var result = tester.test(postgres("127.0.0.1", "public"));

        assertThat(result.success()).isFalse();
        assertThat(result.cause()).isEqualTo(ConnectionCause.DRIVER_UNAVAILABLE);
        assertThat(result.message()).startsWith("Aran could not load the POSTGRESQL driver");
        assertThat(result.details()).isEqualTo("Maven Central refused the driver download (HTTP 503).");
    }

    @Test
    @DisplayName("a driver download that Java's HTTP client gave up on says it did not finish in time")
    void driverDownloadTimeoutSaysSo() throws Exception {
        when(driverDownloader.loadDriver("POSTGRESQL")).thenThrow(new java.io.IOException(
                "driver download failed", new java.net.http.HttpTimeoutException("request timed out")));

        var result = tester.test(postgres("127.0.0.1", "public"));

        assertThat(result.cause()).isEqualTo(ConnectionCause.DRIVER_UNAVAILABLE);
        assertThat(result.details()).isEqualTo("The driver download from Maven Central did not finish in time.");
    }

    @Test
    @DisplayName("a driver that cannot be written to the server's cache names no server path")
    void driverCacheFailureNamesNoPath() throws Exception {
        when(driverDownloader.loadDriver("POSTGRESQL")).thenThrow(
                new java.nio.file.AccessDeniedException("/var/aran/drivers/driver-123.tmp"));

        var result = tester.test(postgres("127.0.0.1", "public"));

        assertThat(result.cause()).isEqualTo(ConnectionCause.DRIVER_UNAVAILABLE);
        assertThat(result.details()).isEqualTo("Aran could not write the driver to its cache on the server.");
    }
}
