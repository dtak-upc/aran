package edu.upc.dtak.aran.core.service;

import edu.upc.dtak.aran.core.domain.ConnectionCause;
import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.IcebergCatalogClient;
import edu.upc.dtak.aran.core.domain.IcebergRestRepository;
import edu.upc.dtak.aran.core.domain.ObjectStorageRepository;
import edu.upc.dtak.aran.core.domain.RelationalDatabaseRepository;
import edu.upc.dtak.aran.core.net.OutboundAddressGuard;
import java.net.ConnectException;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.UnknownHostException;
import java.nio.channels.UnresolvedAddressException;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import javax.net.ssl.SSLException;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

/**
 * Names why a connection test failed and which form fields it concerns. Pure: it reads a failure
 * and the repository's own non-secret settings, and dials nothing.
 *
 * <p>Every sentence is built here and nowhere else, from the host, port, database, schema and user
 * name as the person typed them. It never quotes a password, a token, a connection string or an
 * address a name resolved to: the driver's own text, which can carry the client address, stays in
 * the details the caller keeps beside it.
 *
 * <p>Field names are the request's property names ({@code host}, {@code password},
 * {@code catalogUri}, ...), the keys the published kind schema lists, so the form can find the
 * input without a second vocabulary. The first field is the one the form writes the sentence
 * under.
 */
@NullMarked
public final class ConnectionFailures {

    /** A cause, the fields it concerns (first one first), and the sentence a person reads. */
    public record Diagnosis(ConnectionCause cause, List<String> fields, String sentence) {
        public Diagnosis {
            fields = List.copyOf(fields);
        }
    }

    private ConnectionFailures() {
    }

    /**
     * A relational connection that failed.
     *
     * @param cause   what the driver's own codes say, as the caller that holds the driver's
     *                exception reads them, or null when they name no cause; then the transport
     *                under {@code failure} decides
     * @param failure the driver's exception, for the transport walk
     */
    public static Diagnosis relational(RelationalDatabaseRepository repo, @Nullable ConnectionCause cause,
                                       Throwable failure) {
        if (cause == null) {
            cause = transportCause(failure, false);
        }
        String where = repo.host() + ":" + repo.port();
        return switch (cause == null ? ConnectionCause.UNKNOWN : cause) {
            case AUTHENTICATION -> new Diagnosis(ConnectionCause.AUTHENTICATION,
                    List.of("username", "password"),
                    "The server did not accept this Username and Password. Check both.");
            case DATABASE_NOT_FOUND -> new Diagnosis(ConnectionCause.DATABASE_NOT_FOUND,
                    List.of("database"),
                    "The server has no database named " + quoted(repo.database())
                            + ". Check the Database Name.");
            case PERMISSION_DENIED -> new Diagnosis(ConnectionCause.PERMISSION_DENIED, List.of("username"),
                    "The server does not let user " + quoted(repo.username())
                            + " connect to database " + quoted(repo.database())
                            + " from the Aran server. Check the Username and the server's"
                            + " access rules for it.");
            case SOURCE_ERROR -> new Diagnosis(ConnectionCause.SOURCE_ERROR, List.of(),
                    "The server is refusing new connections for now: it is starting, stopping or"
                            + " has too many open. Try again later.");
            case HOST_NOT_FOUND -> hostNotFound("host", "Host", repo.host());
            case CONNECTION_REFUSED -> new Diagnosis(ConnectionCause.CONNECTION_REFUSED,
                    List.of("port", "host"),
                    "Nothing accepted the connection at " + where + ". Check the Port and the Host,"
                            + " and that the server accepts network connections.");
            case TIMED_OUT -> new Diagnosis(ConnectionCause.TIMED_OUT, List.of("host", "port"),
                    where + " did not answer in time. Check the Host and the Port; a firewall may be"
                            + " dropping the connection.");
            case TLS -> tls("host", "Host", repo.host());
            default -> unknown();
        };
    }

    /**
     * The server refused the user the database, in words that do not say whether the database
     * exists: MySQL and MariaDB answer a missing database this way to a user who may not see
     * every database.
     */
    public static Diagnosis databaseRefusedOrMissing(RelationalDatabaseRepository repo) {
        return new Diagnosis(ConnectionCause.PERMISSION_DENIED, List.of("database", "username"),
                "User " + quoted(repo.username()) + " may not use database "
                        + quoted(repo.database()) + ", or that database does not exist."
                        + " Check the Database Name and the user's grants.");
    }

    /** The database answered, but the schema the form names is not in it. */
    public static Diagnosis schemaNotFound(RelationalDatabaseRepository repo) {
        return new Diagnosis(ConnectionCause.SCHEMA_NOT_FOUND, List.of("schema"),
                "Database " + quoted(repo.database()) + " has no schema named "
                        + quoted(repo.schema()) + ". Check the Schema.");
    }

    /** The engine's driver could not be loaded, so nothing was dialed. */
    public static Diagnosis driverUnavailable(String engine) {
        return new Diagnosis(ConnectionCause.DRIVER_UNAVAILABLE, List.of(),
                "Aran could not load the " + engine + " driver, so it did not try to connect. The"
                        + " Aran server downloads a driver from Maven Central the first time an"
                        + " engine is used; ask whoever runs Aran to check that it can.");
    }

    /**
     * An HTTP endpoint that gave no usable answer.
     *
     * @param field    the field the address came from, or null when it is a provider's default
     * @param label    that field as the form labels it
     * @param timedOut whether the HTTP client reported its own deadline, which the caller holding
     *                 its exception says, since the core does not name the client's types
     */
    public static Diagnosis endpoint(@Nullable String field, String label, String host, Throwable failure,
                                     boolean timedOut) {
        return endpoint(field, label, host, transportCause(failure, timedOut));
    }

    private static Diagnosis endpoint(@Nullable String field, String label, String host,
                                      @Nullable ConnectionCause cause) {
        if (field == null) {
            return defaultEndpoint(label, host, cause);
        }
        List<String> fields = List.of(field);
        return switch (cause == null ? ConnectionCause.UNKNOWN : cause) {
            case HOST_NOT_FOUND -> hostNotFound(field, label, host);
            case CONNECTION_REFUSED -> new Diagnosis(ConnectionCause.CONNECTION_REFUSED, fields,
                    "Nothing accepted the connection at " + host + ". Check the " + label
                            + ", including its port.");
            case TIMED_OUT -> new Diagnosis(ConnectionCause.TIMED_OUT, fields,
                    host + " did not answer in time. Check the " + label
                            + "; a firewall may be dropping the connection.");
            case TLS -> tls(fields, label, host);
            default -> unknown();
        };
    }

    /**
     * A provider's default endpoint, which the person never typed: pointing them at the blank
     * field they left would send them to fix what is not wrong, so the sentence names the default
     * and who can reach it.
     */
    private static Diagnosis defaultEndpoint(String label, String host, @Nullable ConnectionCause cause) {
        String named = "The provider's default endpoint, " + host + ",";
        String orFill = " or fill in the " + label + ".";
        return switch (cause == null ? ConnectionCause.UNKNOWN : cause) {
            case HOST_NOT_FOUND -> new Diagnosis(ConnectionCause.HOST_NOT_FOUND, List.of(),
                    named + " does not resolve from the Aran server. Ask whoever runs Aran to check its"
                            + " name resolution," + orFill);
            case CONNECTION_REFUSED -> new Diagnosis(ConnectionCause.CONNECTION_REFUSED, List.of(),
                    named + " accepted no connection from the Aran server. Ask whoever runs Aran to check"
                            + " that it may reach it," + orFill);
            case TIMED_OUT -> new Diagnosis(ConnectionCause.TIMED_OUT, List.of(),
                    named + " did not answer in time; a firewall may be dropping the connection from the"
                            + " Aran server. Ask whoever runs Aran to check that it may reach it.");
            case TLS -> new Diagnosis(ConnectionCause.TLS, List.of(),
                    named + " failed the encrypted connection from the Aran server. Ask whoever runs Aran"
                            + " to check that it trusts the provider's certificate.");
            default -> unknown();
        };
    }

    /**
     * Aran's outbound screen refused a target before dialing it. The screen's own sentence is kept:
     * it names the host as given and never the address it resolved to.
     */
    public static Diagnosis refused(DataRepository repo, OutboundAddressGuard.BlockedHostException e) {
        String field = e.field();
        List<String> fields = field == null ? List.of() : List.of(field);
        String label = field == null ? "address" : labelOf(repo, field);
        return switch (e.reason()) {
            case NO_HOST -> new Diagnosis(ConnectionCause.SETTINGS_REFUSED, fields,
                    "Fill in the " + label + ".");
            case BAD_URI -> new Diagnosis(ConnectionCause.SETTINGS_REFUSED, fields,
                    "The " + label + " is not a valid address. Enter a full URL, such as"
                            + " https://host:port.");
            case UNRESOLVED -> field == null
                    ? new Diagnosis(ConnectionCause.HOST_NOT_FOUND, fields, sentence(e.getMessage()))
                    : hostNotFound(field, label, hostIn(repo, field));
            case OWN_SERVICE -> new Diagnosis(ConnectionCause.TARGET_REFUSED,
                    repo instanceof RelationalDatabaseRepository ? List.of("host", "port") : fields,
                    sentence(e.getMessage()) + " Check the " + label + ".");
            default -> new Diagnosis(ConnectionCause.TARGET_REFUSED, fields,
                    sentence(e.getMessage()) + " Check the " + label + ".");
        };
    }

    /** An Iceberg REST catalog that refused, or gave no usable answer to, {@code GET /v1/config}. */
    public static Diagnosis catalog(IcebergRestRepository repo, RuntimeException failure) {
        if (!(failure instanceof IcebergCatalogClient.CatalogCallException call)) {
            return unknown();
        }
        int status = call.httpStatus();
        if (status < 0) {
            return endpoint("catalogUri", "Catalog URI", hostIn(repo, "catalogUri"),
                    transportCause(call.transportChain(), call.timedOut()));
        }
        if (status == 401) {
            return new Diagnosis(ConnectionCause.AUTHENTICATION, List.of("token"),
                    "The catalog did not accept the Catalog Bearer Token (HTTP 401). Check the token.");
        }
        if (status == 403) {
            return new Diagnosis(ConnectionCause.PERMISSION_DENIED, List.of("token", "warehouse"),
                    "The catalog accepted the Catalog Bearer Token but refused access (HTTP 403)."
                            + " Check the Warehouse and what the token may read.");
        }
        if (status == 404) {
            return new Diagnosis(ConnectionCause.NOT_FOUND, List.of("catalogUri", "warehouse"),
                    "The catalog answered 404 Not Found. Check that the Catalog URI is the catalog's"
                            + " root, the address before /v1, and the Warehouse name.");
        }
        if (status / 100 == 3) {
            return new Diagnosis(ConnectionCause.WRONG_PROTOCOL, List.of("catalogUri"),
                    "The Catalog URI answered with a redirect (HTTP " + status + "), which Aran does"
                            + " not follow. Enter the address the catalog itself serves.");
        }
        if (status / 100 == 2) {
            return new Diagnosis(ConnectionCause.WRONG_PROTOCOL, List.of("catalogUri"),
                    "Something answered at the Catalog URI, but not an Iceberg REST catalog. Check"
                            + " the Catalog URI.");
        }
        if (status / 100 == 5) {
            return new Diagnosis(ConnectionCause.SOURCE_ERROR, List.of(),
                    "The catalog answered HTTP " + status + ", an error on its own side. Try again"
                            + " later, or ask whoever runs the catalog.");
        }
        return unknown();
    }

    /** The field as the form labels it, for the repository's kind. */
    static String labelOf(DataRepository repo, String field) {
        return switch (field) {
            case "host" -> "Host";
            case "port" -> "Port";
            case "catalogUri" -> "Catalog URI";
            case "endpoint" -> repo instanceof IcebergRestRepository ? "Storage Endpoint" : "Custom Endpoint";
            default -> field;
        };
    }

    /** The host a field names: a relational repository's host, or the host of a URI field. */
    private static String hostIn(DataRepository repo, String field) {
        if (repo instanceof RelationalDatabaseRepository jdbc) {
            return jdbc.host() == null ? "" : jdbc.host();
        }
        String uri = switch (repo) {
            case ObjectStorageRepository os -> os.endpoint();
            case IcebergRestRepository ice -> field.equals("catalogUri") ? ice.catalogUri() : ice.endpoint();
            default -> null;
        };
        try {
            String host = uri == null ? null : URI.create(uri.trim()).getHost();
            return host == null ? "" : host;
        } catch (IllegalArgumentException e) {
            return "";
        }
    }

    /** The screen's messages mostly end without a full stop; a sentence ends with one. */
    private static String sentence(@Nullable String text) {
        String t = text == null ? "" : text.strip();
        return t.endsWith(".") ? t : t + ".";
    }

    /** What a person reads when the failure says nothing Aran can place. */
    public static Diagnosis unknown() {
        return new Diagnosis(ConnectionCause.UNKNOWN, List.of(),
                "The connection failed, and Aran cannot tell why. The source's own message says more.");
    }

    /**
     * The transport failure under {@code failure}, looked for in the whole cause chain and in this
     * order: a driver wraps the socket's exception in its own, sometimes twice, and Java's HTTP
     * client reports an unresolved name as a {@link ConnectException} whose cause says what
     * really happened.
     *
     * @param timedOut whether the caller holding {@code failure} knows it to be a deadline that
     *                 passed (an HTTP client's own timeout, whose type the core does not name)
     */
    public static @Nullable ConnectionCause transportCause(Throwable failure, boolean timedOut) {
        List<Throwable> chain = new ArrayList<>();
        for (Throwable t = failure; t != null && !chain.contains(t); t = t.getCause()) {
            chain.add(t);
        }
        // The operating system's own connect timeout surfaces as a ConnectException too.
        boolean connectTimedOut = chain.stream().anyMatch(t -> t instanceof ConnectException
                && t.getMessage() != null && t.getMessage().toLowerCase(Locale.ROOT).contains("timed out"));
        return transportCause(chain.stream().<Class<?>>map(Object::getClass).toList(),
                timedOut || connectTimedOut);
    }

    /** As {@link #transportCause(Throwable, boolean)}, over the kinds of a chain a caller kept without its messages. */
    static @Nullable ConnectionCause transportCause(List<Class<?>> chain, boolean timedOut) {
        if (any(chain, UnknownHostException.class) || any(chain, UnresolvedAddressException.class)) {
            return ConnectionCause.HOST_NOT_FOUND;
        }
        if (any(chain, SSLException.class)) {
            return ConnectionCause.TLS;
        }
        if (timedOut || any(chain, SocketTimeoutException.class)) {
            return ConnectionCause.TIMED_OUT;
        }
        if (any(chain, ConnectException.class)) {
            return ConnectionCause.CONNECTION_REFUSED;
        }
        return null;
    }

    private static boolean any(List<Class<?>> chain, Class<?> kind) {
        return chain.stream().anyMatch(kind::isAssignableFrom);
    }

    private static Diagnosis hostNotFound(String field, String label, @Nullable String host) {
        return new Diagnosis(ConnectionCause.HOST_NOT_FOUND, List.of(field),
                "The host name " + quoted(host) + " does not resolve from the Aran server. Check the "
                        + label + ".");
    }

    private static Diagnosis tls(String field, String label, @Nullable String host) {
        return tls(List.of(field), label, host == null ? "" : host);
    }

    private static Diagnosis tls(List<String> fields, String label, String host) {
        return new Diagnosis(ConnectionCause.TLS, fields,
                "The encrypted connection to " + host + " failed. Check the " + label
                        + ", that the server accepts TLS there, and that its certificate is valid.");
    }

    private static String quoted(@Nullable String value) {
        return "'" + (value == null ? "" : value) + "'";
    }
}
