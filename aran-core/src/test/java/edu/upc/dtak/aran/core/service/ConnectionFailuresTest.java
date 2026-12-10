package edu.upc.dtak.aran.core.service;

import static org.assertj.core.api.Assertions.assertThat;

import edu.upc.dtak.aran.core.domain.ConnectionCause;
import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.IcebergCatalogClient;
import edu.upc.dtak.aran.core.domain.IcebergRestRepository;
import edu.upc.dtak.aran.core.domain.RelationalDatabaseRepository;
import edu.upc.dtak.aran.core.net.OutboundAddressGuard;
import java.net.ConnectException;
import java.net.http.HttpConnectTimeoutException;
import java.nio.channels.UnresolvedAddressException;
import java.sql.SQLException;
import java.util.List;
import java.util.UUID;
import java.util.stream.Stream;
import javax.net.ssl.SSLHandshakeException;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;

/**
 * The sentences and the fields, given a cause, and the transport walk. Which cause a driver's
 * codes mean is the JDBC tester's, and is tested beside it.
 */
class ConnectionFailuresTest {

    private static final String PASSWORD = "s3cret-pw";

    private static RelationalDatabaseRepository repo(String engine) {
        return new RelationalDatabaseRepository(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(),
                "src", "", engine, "db.example.org", 5432, "sales", "reader", PASSWORD, "public", false);
    }

    private static SQLException sql(String message, String state, int code) {
        return new SQLException(message, state, code);
    }

    private static <T extends Throwable> T causedBy(T outer, Throwable cause) {
        outer.initCause(cause);
        return outer;
    }

    @Test
    @DisplayName("a sentence names the field as the form labels it, and the value the person typed")
    void sentencesNameTheFieldsLabel() {
        var noDatabase = ConnectionFailures.relational(repo("POSTGRESQL"), ConnectionCause.DATABASE_NOT_FOUND,
                sql("x", "3D000", 0));
        assertThat(noDatabase.sentence()).isEqualTo(
                "The server has no database named 'sales'. Check the Database Name.");

        var refused = ConnectionFailures.relational(repo("POSTGRESQL"), null,
                causedBy(sql("x", "08001", 0), new ConnectException("Connection refused")));
        assertThat(refused.sentence()).startsWith("Nothing accepted the connection at db.example.org:5432.");

        var refusedOrMissing = ConnectionFailures.databaseRefusedOrMissing(repo("MYSQL"));
        assertThat(refusedOrMissing.cause()).isEqualTo(ConnectionCause.PERMISSION_DENIED);
        assertThat(refusedOrMissing.fields()).containsExactly("database", "username");
        assertThat(refusedOrMissing.sentence()).isEqualTo("User 'reader' may not use database 'sales',"
                + " or that database does not exist. Check the Database Name and the user's grants.");

        var schema = ConnectionFailures.schemaNotFound(repo("POSTGRESQL"));
        assertThat(schema.cause()).isEqualTo(ConnectionCause.SCHEMA_NOT_FOUND);
        assertThat(schema.fields()).containsExactly("schema");
        assertThat(schema.sentence()).isEqualTo("Database 'sales' has no schema named 'public'. Check the Schema.");
    }

    @Test
    @DisplayName("a failure with nothing to place is UNKNOWN, with no field to send a person to")
    void unplaceableFailureIsUnknown() {
        var diagnosis = ConnectionFailures.relational(repo("POSTGRESQL"), null,
                new IllegalStateException("odd"));

        assertThat(diagnosis.cause()).isEqualTo(ConnectionCause.UNKNOWN);
        assertThat(diagnosis.fields()).isEmpty();
    }

    @Test
    @DisplayName("an HTTP endpoint's transport failures are placed on the field the address came from")
    void endpointTransportFailures() {
        assertThat(ConnectionFailures.endpoint("endpoint", "Custom Endpoint", "store.example.org",
                new ConnectException("Connection refused"), false).cause())
                .isEqualTo(ConnectionCause.CONNECTION_REFUSED);
        assertThat(ConnectionFailures.endpoint("endpoint", "Custom Endpoint", "store.example.org",
                new HttpConnectTimeoutException("HTTP connect timed out"), true).fields())
                .containsExactly("endpoint");
        assertThat(ConnectionFailures.endpoint("endpoint", "Custom Endpoint", "store.example.org",
                causedBy(new ConnectException(null), new UnresolvedAddressException()), false).cause())
                .isEqualTo(ConnectionCause.HOST_NOT_FOUND);
        // A provider's default endpoint is no field of the form.
        assertThat(ConnectionFailures.endpoint(null, "Custom Endpoint", "s3.amazonaws.com",
                new SSLHandshakeException("handshake"), false).fields()).isEmpty();
    }

    @Test
    @DisplayName("a provider's default endpoint is named as such, never as the Custom Endpoint the person left blank")
    void defaultEndpointFailuresNameTheDefault() {
        var unresolved = ConnectionFailures.endpoint(null, "Custom Endpoint", "s3.amazonaws.com",
                causedBy(new ConnectException(null), new UnresolvedAddressException()), false);
        assertThat(unresolved.cause()).isEqualTo(ConnectionCause.HOST_NOT_FOUND);
        assertThat(unresolved.fields()).isEmpty();
        assertThat(unresolved.sentence()).isEqualTo("The provider's default endpoint, s3.amazonaws.com,"
                + " does not resolve from the Aran server. Ask whoever runs Aran to check its name"
                + " resolution, or fill in the Custom Endpoint.");

        var timedOut = ConnectionFailures.endpoint(null, "Custom Endpoint", "s3.amazonaws.com",
                new HttpConnectTimeoutException("HTTP connect timed out"), true);
        assertThat(timedOut.cause()).isEqualTo(ConnectionCause.TIMED_OUT);
        assertThat(timedOut.sentence()).isEqualTo("The provider's default endpoint, s3.amazonaws.com,"
                + " did not answer in time; a firewall may be dropping the connection from the Aran"
                + " server. Ask whoever runs Aran to check that it may reach it.");

        for (Throwable failure : List.of(new ConnectException("Connection refused"),
                new SSLHandshakeException("handshake"))) {
            assertThat(ConnectionFailures.endpoint(null, "Custom Endpoint", "s3.amazonaws.com", failure, false).sentence())
                    .startsWith("The provider's default endpoint, s3.amazonaws.com,")
                    .doesNotContain("Check the Custom Endpoint");
        }
    }

    private static final UUID ID = UUID.randomUUID();

    private static IcebergRestRepository iceberg() {
        return new IcebergRestRepository(ID, ID, ID, "ice", "", "https://catalog.example.org/api", "wh",
                "tok-secret", "S3", "http://store.example.org:9000", "ak", "sk", "us-east-1");
    }

    /** A refusal as the guard raises it for a repository: run the real screen on a target it refuses. */
    private static OutboundAddressGuard.BlockedHostException refusal(OutboundAddressGuard guard,
                                                                     DataRepository repository) {
        try {
            guard.checkRepository(repository);
        } catch (OutboundAddressGuard.BlockedHostException e) {
            return e;
        }
        throw new AssertionError("the guard passed " + repository);
    }

    @Test
    @DisplayName("a refusal by Aran's own screen is told apart from a host that does not resolve, on the screened field")
    void guardRefusals() {
        OutboundAddressGuard guard = new OutboundAddressGuard(false, List.of(
                new OutboundAddressGuard.Endpoint("127.0.0.1", 5432)));
        RelationalDatabaseRepository metadata = new RelationalDatabaseRepository(ID, ID, ID, "src", "",
                "POSTGRESQL", "169.254.169.254", 5432, "sales", "reader", PASSWORD, "public", false);
        var blocked = ConnectionFailures.refused(metadata, refusal(guard, metadata));
        assertThat(blocked.cause()).isEqualTo(ConnectionCause.TARGET_REFUSED);
        assertThat(blocked.fields()).containsExactly("host");
        assertThat(blocked.sentence()).endsWith("which Aran never connects to. Check the Host.");

        RelationalDatabaseRepository own = new RelationalDatabaseRepository(ID, ID, ID, "src", "",
                "POSTGRESQL", "127.0.0.1", 5432, "sales", "reader", PASSWORD, "public", false);
        var ownService = ConnectionFailures.refused(own, refusal(guard, own));
        assertThat(ownService.cause()).isEqualTo(ConnectionCause.TARGET_REFUSED);
        assertThat(ownService.fields()).containsExactly("host", "port");

        RelationalDatabaseRepository typo = new RelationalDatabaseRepository(ID, ID, ID, "src", "",
                "POSTGRESQL", "no-such-host.invalid", 5432, "sales", "reader", PASSWORD, "public", false);
        var unresolved = ConnectionFailures.refused(typo, refusal(guard, typo));
        assertThat(unresolved.cause()).isEqualTo(ConnectionCause.HOST_NOT_FOUND);
        assertThat(unresolved.sentence()).isEqualTo(
                "The host name 'no-such-host.invalid' does not resolve from the Aran server. Check the Host.");

        IcebergRestRepository storeTypo = new IcebergRestRepository(ID, ID, ID, "ice", "",
                "http://10.0.0.4/api", "", "", "S3", "http://no-such-host.invalid:9000", "", "", "");
        var storeUnresolved = ConnectionFailures.refused(storeTypo, refusal(guard, storeTypo));
        assertThat(storeUnresolved.fields()).containsExactly("endpoint");
        assertThat(storeUnresolved.sentence()).endsWith("Check the Storage Endpoint.");

        IcebergRestRepository hostless = new IcebergRestRepository(ID, ID, ID, "ice", "",
                "file:///etc/passwd", "", "", "S3", "", "", "", "");
        var notAnAddress = ConnectionFailures.refused(hostless, refusal(guard, hostless));
        assertThat(notAnAddress.cause()).isEqualTo(ConnectionCause.SETTINGS_REFUSED);
        assertThat(notAnAddress.fields()).containsExactly("catalogUri");
        assertThat(notAnAddress.sentence()).startsWith("The Catalog URI is not a valid address.");
    }

    static Stream<Arguments> catalogAnswers() {
        return Stream.of(
                Arguments.of(401, ConnectionCause.AUTHENTICATION, List.of("token")),
                Arguments.of(403, ConnectionCause.PERMISSION_DENIED, List.of("token", "warehouse")),
                Arguments.of(404, ConnectionCause.NOT_FOUND, List.of("catalogUri", "warehouse")),
                Arguments.of(302, ConnectionCause.WRONG_PROTOCOL, List.of("catalogUri")),
                Arguments.of(200, ConnectionCause.WRONG_PROTOCOL, List.of("catalogUri")),
                Arguments.of(503, ConnectionCause.SOURCE_ERROR, List.of()),
                Arguments.of(400, ConnectionCause.UNKNOWN, List.of()));
    }

    @ParameterizedTest(name = "HTTP {0} -> {1}")
    @MethodSource("catalogAnswers")
    @DisplayName("an Iceberg catalog's status names the cause and the fields")
    void catalogStatuses(int status, ConnectionCause cause, List<String> fields) {
        var diagnosis = ConnectionFailures.catalog(iceberg(),
                new IcebergCatalogClient.CatalogCallException("Iceberg catalog answered HTTP " + status, status, List.of()));

        assertThat(diagnosis.cause()).isEqualTo(cause);
        assertThat(diagnosis.fields()).isEqualTo(fields);
        assertThat(diagnosis.sentence()).doesNotContain("tok-secret");
    }

    @Test
    @DisplayName("a catalog that gave no HTTP answer is placed on the Catalog URI by the transport's kind")
    void catalogTransport() {
        var refused = ConnectionFailures.catalog(iceberg(), new IcebergCatalogClient.CatalogCallException(
                "unreachable", -1, List.of(ConnectException.class, ConnectException.class)));
        assertThat(refused.cause()).isEqualTo(ConnectionCause.CONNECTION_REFUSED);
        assertThat(refused.fields()).containsExactly("catalogUri");
        assertThat(refused.sentence()).contains("catalog.example.org").contains("Catalog URI");

        var unresolved = ConnectionFailures.catalog(iceberg(), new IcebergCatalogClient.CatalogCallException(
                "unreachable", -1, List.of(ConnectException.class, UnresolvedAddressException.class)));
        assertThat(unresolved.cause()).isEqualTo(ConnectionCause.HOST_NOT_FOUND);

        // The adapter says the HTTP client's own deadline passed; the core does not name its types.
        var timedOut = ConnectionFailures.catalog(iceberg(), new IcebergCatalogClient.CatalogCallException(
                "unreachable", -1, List.of(IllegalStateException.class), true));
        assertThat(timedOut.cause()).isEqualTo(ConnectionCause.TIMED_OUT);
        assertThat(timedOut.fields()).containsExactly("catalogUri");

        assertThat(ConnectionFailures.catalog(iceberg(), new IllegalStateException("odd")).cause())
                .isEqualTo(ConnectionCause.UNKNOWN);
    }
}

