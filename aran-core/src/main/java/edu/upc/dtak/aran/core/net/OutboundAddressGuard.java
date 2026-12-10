package edu.upc.dtak.aran.core.net;

import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.FileSystemRepository;
import edu.upc.dtak.aran.core.domain.IcebergCatalogClient;
import edu.upc.dtak.aran.core.domain.IcebergRestRepository;
import edu.upc.dtak.aran.core.domain.ObjectStorageRepository;
import edu.upc.dtak.aran.core.domain.RelationalDatabaseRepository;
import edu.upc.dtak.aran.core.domain.SingerTapRepository;
import java.net.InetAddress;
import java.net.URI;
import java.net.UnknownHostException;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

/**
 * Screens a user-supplied host before Aran opens an outbound connection to it.
 *
 * <p>The connection tester takes host, port and URL straight from a request body and connects.
 * Without a screen that is a server-side request forgery primitive: an authenticated user can
 * point it at anything Aran's network can reach and read the outcome from the structured
 * {@code ConnectionTestResult}, turning the endpoint into an internal port scanner.
 *
 * <p><b>Two tiers, because "private" is not the same as "dangerous" here.</b> Aran is deployed
 * next to the databases it federates, so a repository on {@code 10.x} or a compose service on
 * {@code 172.18.x} is the normal case, not an attack — blanket-blocking private ranges would
 * break the product's primary use case. So:
 *
 * <ul>
 *   <li><b>Always blocked</b> — link-local ({@code 169.254/16}, {@code fe80::/10}), wildcard
 *       ({@code 0.0.0.0}, {@code ::}), and multicast. Link-local is the one that matters:
 *       {@code 169.254.169.254} is the cloud instance-metadata endpoint on AWS, GCP and Azure,
 *       and a hit there yields IAM credentials. No data source legitimately lives at any of
 *       these addresses, so blocking them costs nothing.</li>
 *   <li><b>Blocked only when {@code blockPrivateNetworks} is set</b> — loopback, site-local
 *       ({@code 10/8}, {@code 172.16/12}, {@code 192.168/16}) and IPv6 unique-local
 *       ({@code fc00::/7}). Correct for a hosted multi-tenant deployment where no tenant should
 *       reach Aran's own subnet; wrong for the on-prem install, which is why it is off by
 *       default. Local dev and the e2e stack both probe loopback.</li>
 * </ul>
 *
 * <p><b>Aran's own services are never a target</b>, whatever {@code blockPrivateNetworks} says.
 * The metadata database, Fuseki, the lake, freyja and Keycloak sit on the same private network as
 * the sources an on-premises install federates, so the range check cannot tell them apart; without
 * this check any member who may register a repository could point it at the metadata database
 * (whose development credentials are published) and read every organization's rows. The own
 * endpoints are host and port pairs taken from the deployment's configuration; a target is refused
 * when one of its addresses equals one of an own endpoint's addresses and the ports match. Both
 * names are resolved at check time, not at startup, so a service container that was recreated
 * with a new address is still recognised; an own host that does not resolve is skipped.
 *
 * <p><b>What this does not do.</b> The check resolves the name and the connection resolves it
 * again, so a DNS entry that changes between the two calls defeats it (classic rebinding).
 * Closing that needs the connect itself to be pinned to the vetted address, which means a
 * custom socket factory per driver — out of proportion to a connectivity probe whose result is
 * a boolean. For the same reason, another name or address for one of Aran's own machines that
 * does not resolve to an address the configuration's name resolves to (a second interface, a
 * port published on the Docker host, a NAT address) is not recognised as Aran's own. The guard
 * raises the cost of the scan; it is not a sandbox.
 */
@NullMarked
public final class OutboundAddressGuard {

    /** Which rule refused a target: a connection test tells a missing host from a refused one. */
    public enum Reason {
        /** The field is blank. */
        NO_HOST,
        /** The field is not a URI with a host. */
        BAD_URI,
        /** A number that is not dotted-decimal, which two diallers would read differently. */
        NUMERIC_FORM,
        /** The name does not resolve. */
        UNRESOLVED,
        /** Link-local, wildcard or multicast. */
        BLOCKED_RANGE,
        /** Private or loopback, in a deployment that refuses those. */
        PRIVATE_RANGE,
        /** One of Aran's own services. */
        OWN_SERVICE,
        /** Any other refusal, such as an Iceberg location Aran does not read. */
        REFUSED
    }

    /**
     * Raised when a host is refused. Carries no resolved address — that is itself a probe result.
     * The field is the repository setting the target came from, named as the request names it,
     * or null when the check was not of a repository.
     */
    public static class BlockedHostException extends RuntimeException {
        private static final long serialVersionUID = 1L;

        private final Reason reason;
        private final @Nullable String field;

        public BlockedHostException(String message) {
            this(message, Reason.REFUSED, null);
        }

        public BlockedHostException(String message, Reason reason) {
            this(message, reason, null);
        }

        private BlockedHostException(String message, Reason reason, @Nullable String field) {
            super(message);
            this.reason = reason;
            this.field = field;
        }

        public Reason reason() {
            return reason;
        }

        public @Nullable String field() {
            return field;
        }

        BlockedHostException forField(String repositoryField) {
            return new BlockedHostException(getMessage(), reason, repositoryField);
        }
    }

    /** One of Aran's own services: a host as configured, and the port it listens on. */
    public record Endpoint(String host, int port) {}

    /** Digits, dots and hex markers only: a host every resolver reads as a number, not a name. */
    private static final Pattern NUMERIC_HOST =
            Pattern.compile("(?i)(0x[0-9a-f]*|[0-9]+)(\\.(0x[0-9a-f]*|[0-9]*))*");

    private static final Pattern CANONICAL_IPV4 =
            Pattern.compile("((25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\\.){3}"
                    + "(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])");

    private final boolean blockPrivateNetworks;
    private final List<Endpoint> ownEndpoints;
    private final boolean allowLocalIcebergLocations;

    /** A guard that knows none of Aran's own services — for tests and tools with no deployment. */
    public OutboundAddressGuard(boolean blockPrivateNetworks) {
        this(blockPrivateNetworks, List.of());
    }

    public OutboundAddressGuard(boolean blockPrivateNetworks, List<Endpoint> ownEndpoints) {
        this(blockPrivateNetworks, ownEndpoints, false);
    }

    /**
     * @param allowLocalIcebergLocations accept a local path or {@code file:} location from an
     *                                   Iceberg catalog — for development against a catalog over a
     *                                   local warehouse only, see {@link #checkIcebergLocation}
     */
    public OutboundAddressGuard(boolean blockPrivateNetworks, List<Endpoint> ownEndpoints,
                                boolean allowLocalIcebergLocations) {
        this.blockPrivateNetworks = blockPrivateNetworks;
        this.ownEndpoints = List.copyOf(ownEndpoints);
        this.allowLocalIcebergLocations = allowLocalIcebergLocations;
    }

    /**
     * Verify that {@code host} is a permissible outbound target. Range checks only: a caller that
     * knows the port it will dial uses {@link #checkHost(String, int)}, which also refuses Aran's
     * own services.
     *
     * @throws BlockedHostException if the host is blank, does not resolve, or resolves to a
     *                              blocked range. An unresolvable host is refused rather than
     *                              passed through: letting it reach the driver would report
     *                              DNS failure as a distinct outcome, which is already a
     *                              (weak) oracle, and the driver would fail anyway.
     */
    public void checkHost(@Nullable String host) {
        checkHost(host, -1, false);
    }

    /** As {@link #checkHost(String)}, and refuses {@code host:port} when it is one of Aran's own services. */
    public void checkHost(@Nullable String host, int port) {
        checkHost(host, port, false);
    }

    /**
     * As {@link #checkHost} but a host that does NOT resolve is allowed rather than refused — for
     * the registration path (create/update), which must not require the target to be live at save
     * time (DNS may not have propagated, the database may be down, or it may only resolve from the
     * worker's network). A host that DOES resolve to a link-local/metadata (or, when configured,
     * private) address is still refused, so a literal metadata IP or a name resolving to one cannot
     * be stored. The actual connect paths still apply the strict {@link #checkHost}.
     */
    public void checkHostIfResolvable(@Nullable String host) {
        checkHost(host, -1, true);
    }

    /** As {@link #checkHostIfResolvable(String)}, with the own-service check of {@link #checkHost(String, int)}. */
    public void checkHostIfResolvable(@Nullable String host, int port) {
        checkHost(host, port, true);
    }

    /** A negative {@code port} means unknown: the own-service check is skipped. */
    private void checkHost(@Nullable String host, int port, boolean allowUnresolved) {
        if (host == null || host.isBlank()) {
            throw new BlockedHostException("No host to connect to", Reason.NO_HOST);
        }
        String cleaned = stripBrackets(host.trim());
        if (NUMERIC_HOST.matcher(cleaned).matches() && !CANONICAL_IPV4.matcher(cleaned).matches()) {
            // The JVM reads 0177.0.0.1 as decimal 177.0.0.1, while libc, and so every dialler that
            // is not the JVM (libpq inside DuckDB, the lake's asyncpg, httpfs), reads it as octal
            // 127.0.0.1. Screening the JVM's reading would pass an address the driver never dials.
            throw new BlockedHostException("Host '" + cleaned + "' is a numeric address that is not "
                    + "in dotted-decimal form (four numbers from 0 to 255, no leading zeros)", Reason.NUMERIC_FORM);
        }

        InetAddress[] resolved;
        try {
            resolved = InetAddress.getAllByName(cleaned);
        } catch (UnknownHostException e) {
            if (allowUnresolved) {
                return;
            }
            throw new BlockedHostException("Host does not resolve: " + cleaned, Reason.UNRESOLVED);
        }

        // Every address the name resolves to must pass. A name resolving to one public and one
        // link-local address is exactly how a metadata-endpoint probe would be smuggled past a
        // check that only inspected the first entry.
        for (InetAddress address : resolved) {
            if (isAlwaysBlocked(address)) {
                throw new BlockedHostException(
                        "Host '" + cleaned + "' resolves to a link-local, wildcard or multicast "
                                + "address, which Aran never connects to", Reason.BLOCKED_RANGE);
            }
            if (blockPrivateNetworks && isPrivate(address)) {
                throw new BlockedHostException(
                        "Host '" + cleaned + "' resolves to a private or loopback address, and "
                                + "this deployment restricts outbound connections to public hosts",
                        Reason.PRIVATE_RANGE);
            }
        }
        if (port >= 0 && isOwnService(resolved, port)) {
            // The name and port as given, never the resolved address: that would be a probe result.
            throw new BlockedHostException("'" + cleaned + ":" + port + "' is one of Aran's own "
                    + "services and cannot be used as a data source.", Reason.OWN_SERVICE);
        }
    }

    private boolean isOwnService(InetAddress[] target, int port) {
        for (Endpoint own : ownEndpoints) {
            if (own.port() != port || own.host().isBlank()) {
                continue;
            }
            InetAddress[] ownAddresses;
            try {
                ownAddresses = InetAddress.getAllByName(stripBrackets(own.host().trim()));
            } catch (UnknownHostException e) {
                // Nothing this process can reach answers at that name, so no target can be it.
                continue;
            }
            for (InetAddress candidate : target) {
                for (InetAddress ownAddress : ownAddresses) {
                    if (candidate.equals(ownAddress)) {
                        return true;
                    }
                }
            }
        }
        return false;
    }

    /**
     * Verify the host component of a URI, and refuse it when the host and the URI's port (or its
     * scheme's default, see {@link #portOf}) are one of Aran's own services. Also refuses a URI with
     * no host at all, so a caller cannot slip past the screen with a scheme the parser leaves
     * hostless (e.g. {@code file:}).
     */
    public void checkUri(@Nullable String uri) {
        checkUri(uri, false);
    }

    /** As {@link #checkUri} but an unresolvable host is allowed — see {@link #checkHostIfResolvable}. */
    public void checkUriIfResolvable(@Nullable String uri) {
        checkUri(uri, true);
    }

    private void checkUri(@Nullable String uri, boolean allowUnresolved) {
        if (uri == null || uri.isBlank()) {
            throw new BlockedHostException("No endpoint to connect to", Reason.NO_HOST);
        }
        String host;
        try {
            host = URI.create(uri.trim()).getHost();
        } catch (IllegalArgumentException e) {
            throw new BlockedHostException("Endpoint is not a valid URI", Reason.BAD_URI);
        }
        if (host == null) {
            throw new BlockedHostException("Endpoint has no host component", Reason.BAD_URI);
        }
        checkHost(host, portOf(uri.trim()), allowUnresolved);
    }

    /**
     * Screens a location an Iceberg catalog handed back rather than one a person stored: the
     * catalog names where the table's metadata lives, and DuckDB reads whatever it names. The
     * catalog is the member's choice, so the answer is untrusted: a location on this machine's own
     * disk would have the engine read a file of the host Aran runs on and, through the
     * MATERIALIZED copy, upload its rows into the member's dataset.
     *
     * <p>So a location must be {@code s3://}, {@code s3a://}, {@code http://} or {@code https://}.
     * An object-store location is read through the repository's own endpoint, which
     * {@link #checkRepository} screened; an http(s) location dials its own host, which is screened
     * here like any other URI, because the read carries the catalog's bearer token. Anything else
     * is refused: a {@code file:} URL, a bare or relative path, any other scheme. The message names
     * the table and the scheme but never the path, which would tell a member what the host holds.
     *
     * <p>A catalog over a local warehouse is how development and the integration tests read
     * Iceberg; {@code allowLocalIcebergLocations} accepts a local location for them, and nothing
     * else this method would refuse.
     */
    public void checkIcebergLocation(String table, String location) {
        String trimmed = location.trim();
        if (hasDotSegment(trimmed)) {
            throw new BlockedHostException("The Iceberg catalog named a location for table '" + table
                    + "' with a '.' or '..' path segment, which Aran does not read. A table's files"
                    + " must be named by their own path.");
        }
        String scheme = schemeOf(trimmed);
        // The scheme alone is not enough: DuckDB reads "s3:/etc/x" as a path under its working
        // directory, not as an object, so a remote location must carry its "//".
        boolean remote = scheme != null && trimmed.startsWith("://", scheme.length());
        switch (scheme == null ? "" : scheme) {
            case "s3", "s3a" -> {
                if (remote) {
                    return;
                }
            }
            case "http", "https" -> {
                if (remote) {
                    checkUri(trimmed);
                    return;
                }
            }
            case "", "file" -> {
                if (allowLocalIcebergLocations) {
                    return;
                }
            }
            default -> { }
        }
        String what = scheme == null ? "a local path" : "the scheme '" + scheme + "'";
        throw new BlockedHostException("The Iceberg catalog named a location for table '" + table
                + "' with " + what + ", which Aran does not read. A table's files must be under"
                + " s3://, s3a://, http:// or https://.");
    }

    /**
     * {@link #checkIcebergLocation} over every location the catalog's answer names: the metadata
     * file, the table's directories and each snapshot's manifest list. The catalog wrote all of
     * them, and DuckDB follows each; screening only the metadata file left the rest to the catalog.
     */
    public void checkIcebergTable(String table, IcebergCatalogClient.IcebergTable answer) {
        checkIcebergLocation(table, answer.metadataLocation());
        for (String directory : answer.directories()) {
            checkIcebergLocation(table, directory);
        }
        for (String manifestList : answer.manifestLists()) {
            checkIcebergLocation(table, manifestList);
        }
    }

    /**
     * Whether a segment of {@code location} is {@code .} or {@code ..}, spelled plainly or
     * percent-encoded. The lockdown's allowlist matches a prefix as written while the read
     * normalises the path, so {@code https://host/t/../other/} is under {@code https://host/t/}
     * for the allowlist and outside it for the server.
     */
    private static boolean hasDotSegment(String location) {
        String decoded = location.replaceAll("(?i)%2e", ".");
        for (String segment : decoded.split("[/?#]", -1)) {
            if (segment.equals(".") || segment.equals("..")) {
                return true;
            }
        }
        return false;
    }

    /** The lower-cased scheme of {@code location}, or null when it has none (a path). */
    private static @Nullable String schemeOf(String location) {
        int colon = location.indexOf(':');
        if (colon <= 0) {
            return null;
        }
        String scheme = location.substring(0, colon);
        // A path such as "a/b:c" has a colon but no scheme before it.
        return scheme.matches("[A-Za-z][A-Za-z0-9+.-]*") ? scheme.toLowerCase(Locale.ROOT) : null;
    }

    /** Every target a repository dials, screened strictly — for a path that is about to connect. */
    public void checkRepository(DataRepository repository) {
        checkRepository(repository, false);
    }

    /** As {@link #checkRepository} but lenient on resolution — for registration and update. */
    public void checkRepositoryIfResolvable(DataRepository repository) {
        checkRepository(repository, true);
    }

    /**
     * <b>An exhaustive switch over the sealed interface, deliberately.</b> An {@code instanceof}
     * chain ends in an implicit "anything else is fine", so a new {@code DataRepository} subtype
     * would compile cleanly and connect without ever being screened. A security control must fail
     * closed: here, adding a subtype breaks the build until someone states its target.
     */
    private void checkRepository(DataRepository repository, boolean allowUnresolved) {
        switch (repository) {
            case RelationalDatabaseRepository jdbc ->
                    screen("host", () -> checkHost(jdbc.host(), jdbc.port(), allowUnresolved));
            // A blank endpoint is the provider's public default (AWS, GCS, Azure), not a
            // caller-chosen host.
            case ObjectStorageRepository os -> {
                String endpoint = os.endpoint();
                if (endpoint != null && !endpoint.isBlank()) {
                    screen("endpoint", () -> checkUri(endpoint, allowUnresolved));
                }
            }
            // Holds the files uploaded to it; Aran opens no socket for it.
            case FileSystemRepository ignored -> { }
            // Aran opens no socket for a tap either: the tap dials out itself, to whatever its own
            // code decided. The executable is named by deployment configuration, so an operator has
            // already decided which programs may reach the network as this backend; screening a
            // settings value would be theatre, since nothing makes the tap use it.
            case SingerTapRepository ignored -> { }
            // Both planes are caller-chosen and both are dialled: the catalog by Aran's own HTTP
            // client, the endpoint by DuckDB's httpfs.
            case IcebergRestRepository iceberg -> {
                screen("catalogUri", () -> checkUri(iceberg.catalogUri(), allowUnresolved));
                String endpoint = iceberg.endpoint();
                if (endpoint != null && !endpoint.isBlank()) {
                    screen("endpoint", () -> checkUri(endpoint, allowUnresolved));
                }
            }
        }
    }

    /** Runs one target's check and names the repository field it came from on a refusal. */
    private static void screen(String field, Runnable check) {
        try {
            check.run();
        } catch (BlockedHostException e) {
            throw e.forField(field);
        }
    }

    /**
     * The port a URI dials: its own, else its scheme's default, else -1 (unknown, so the own-service
     * check is skipped). A {@code jdbc:} prefix is ignored, so a datasource URL parses like any other.
     */
    public static int portOf(String uri) {
        String text = uri.startsWith("jdbc:") ? uri.substring("jdbc:".length()) : uri;
        URI parsed;
        try {
            parsed = URI.create(text);
        } catch (IllegalArgumentException e) {
            return -1;
        }
        if (parsed.getPort() >= 0) {
            return parsed.getPort();
        }
        String scheme = parsed.getScheme() == null ? "" : parsed.getScheme().toLowerCase(Locale.ROOT);
        return switch (scheme) {
            case "http" -> 80;
            case "https" -> 443;
            case "postgresql" -> 5432;
            default -> -1;
        };
    }

    /**
     * Ranges with no legitimate data source behind them, refused regardless of configuration.
     * {@code isLinkLocalAddress} covers {@code 169.254/16} and {@code fe80::/10} — the cloud
     * metadata endpoint sits in the former.
     */
    private static boolean isAlwaysBlocked(InetAddress address) {
        return address.isLinkLocalAddress()
                || address.isAnyLocalAddress()
                || address.isMulticastAddress();
    }

    /**
     * Loopback plus RFC1918 / RFC4193. {@code isSiteLocalAddress} is the JDK's RFC1918 test for
     * IPv4; IPv6 unique-local is checked by prefix because the JDK has no predicate for it.
     */
    private static boolean isPrivate(InetAddress address) {
        if (address.isLoopbackAddress() || address.isSiteLocalAddress()) {
            return true;
        }
        byte[] bytes = address.getAddress();
        return bytes.length == 16 && (bytes[0] & 0xFE) == 0xFC;
    }

    /** IPv6 literals arrive bracketed from a URI authority; {@code getAllByName} rejects those. */
    private static String stripBrackets(String host) {
        return host.startsWith("[") && host.endsWith("]") && host.length() > 2
                ? host.substring(1, host.length() - 1)
                : host;
    }
}
