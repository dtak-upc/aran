package edu.upc.dtak.aran.core.source;

import edu.upc.dtak.aran.core.domain.IcebergCatalogClient;
import edu.upc.dtak.aran.core.util.Credentials;
import edu.upc.dtak.aran.core.util.Names;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;
import org.jspecify.annotations.NullMarked;

/**
 * The DuckDB read expression for one Iceberg table, given its current metadata location — a pure
 * string builder, in core for the {@code DuckDbS3Config} reason: the bootstrapping connector, the
 * query engine's resolver and the MATERIALIZED extractor must all emit the <em>same</em> scan for
 * the same table, and neither operator module may depend on the other.
 *
 * <p>The expression carries no credential — only the metadata location. The S3 secret that
 * authenticates the underlying file reads — or, for an http(s) location, the catalog's bearer
 * (see {@link #needsBearer}) — travels separately on the connection
 * ({@code ConnectionSetup} / {@code CREATE SECRET}), exactly as object storage's
 * {@code read_parquet('s3://…')} does.
 */
@NullMarked
public final class IcebergScanExpression {

    private IcebergScanExpression() {
    }

    /** {@code iceberg_scan('<metadataLocation>')} with the location SQL-escaped. */
    public static String forMetadataLocation(String metadataLocation) {
        if (metadataLocation == null || metadataLocation.isBlank()) {
            throw new IllegalArgumentException("metadata location must not be blank");
        }
        return "iceberg_scan('" + Names.sqlLiteral(metadataLocation) + "')";
    }

    /**
     * The {@code s3://bucket} prefix of an {@code s3://}/{@code s3a://} metadata location, or
     * {@code null} for any other scheme — the scope the data-plane secret should be bound under,
     * so a query joining two catalogs routes each file read to the right credentials.
     */
    public static @org.jspecify.annotations.Nullable String s3Scope(String metadataLocation) {
        String loc = metadataLocation == null ? "" : metadataLocation.trim();
        String rest;
        if (loc.startsWith("s3://")) {
            rest = loc.substring("s3://".length());
        } else if (loc.startsWith("s3a://")) {
            rest = loc.substring("s3a://".length());
        } else {
            return null;
        }
        int slash = rest.indexOf('/');
        String bucket = slash >= 0 ? rest.substring(0, slash) : rest;
        return bucket.isBlank() ? null : "s3://" + bucket;
    }

    /**
     * Whether file reads under {@code metadataLocation} must carry the catalog's bearer token as a
     * DuckDB HTTP secret: a catalog that serves its files over HTTP (another Aran's produce surface
     * does) answers them only to the same bearer as the catalog itself, and every read without it
     * is a 401. The live read, federated profiling and the MATERIALIZED copy all ask this.
     */
    public static boolean needsBearer(String metadataLocation,
                                      @org.jspecify.annotations.Nullable String token) {
        return metadataLocation.startsWith("http") && token != null && !token.isBlank();
    }

    /**
     * The scope the catalog's bearer secret is bound under: the origin of {@code metadataLocation}
     * (scheme, host and port as written) and a closing slash, so the token goes only to the host the
     * catalog serves its files from. Without a scope DuckDB sends it to every http(s) URL the
     * table's metadata names, and whoever can commit to the table chooses those. The slash matters:
     * DuckDB matches a scope as a plain prefix, and {@code http://files.example:8080} is also a
     * prefix of {@code http://files.example:80801/} and {@code http://files.example:8080.evil/}.
     *
     * @throws IllegalArgumentException when the location has no host — then there is no origin to
     *                                  bind to, and an unscoped token is never the fallback
     */
    public static String httpScope(String metadataLocation) {
        java.net.URI uri;
        try {
            uri = java.net.URI.create(metadataLocation.trim());
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("the table's metadata location is not a valid URL");
        }
        if (uri.getScheme() == null || uri.getHost() == null) {
            throw new IllegalArgumentException("the table's metadata location names no host");
        }
        return uri.getScheme() + "://" + uri.getHost()
                + (uri.getPort() >= 0 ? ":" + uri.getPort() : "") + "/";
    }

    /**
     * The remote prefixes a scan of {@code table} may read once its connection is locked down: the
     * directory of its metadata file and the directories its metadata names (its location, and its
     * write paths when set), each closed with a slash. DuckDB matches an allowed directory as a
     * plain prefix, and without the slash {@code s3://lake/db/t} would also admit
     * {@code s3://lake/db/t2/}. A data file outside these, in another bucket or on another host, is
     * then refused by the engine. DuckDB also matches the scheme as written, and writers differ on
     * whether one table's paths say {@code s3://} or {@code s3a://}, so an S3 prefix is given in
     * both spellings: they name the same objects.
     */
    public static List<String> readPrefixes(IcebergCatalogClient.IcebergTable table) {
        List<String> directories = new ArrayList<>();
        String metadata = table.metadataLocation().trim();
        int slash = metadata.lastIndexOf('/');
        if (slash > 0) {
            directories.add(metadata.substring(0, slash + 1));
        }
        directories.addAll(table.directories());
        Set<String> prefixes = new LinkedHashSet<>();
        for (String directory : directories) {
            String trimmed = directory.trim();
            String prefix = trimmed.endsWith("/") ? trimmed : trimmed + "/";
            prefixes.add(prefix);
            if (prefix.startsWith("s3://")) {
                prefixes.add("s3a://" + prefix.substring("s3://".length()));
            } else if (prefix.startsWith("s3a://")) {
                prefixes.add("s3://" + prefix.substring("s3a://".length()));
            }
        }
        return List.copyOf(prefixes);
    }

    /**
     * Keeps the HTTP metadata of what one statement fetched for the next one on the same
     * connection, so a file is not checked again with a HEAD by every statement. Each connection
     * that scans an Iceberg table runs it before its configuration is locked (it is refused
     * after). The scan after {@link #checkManifestsReadable} fetches neither the manifest list nor
     * any manifest again, with or without this setting: DuckDB's external file cache, on by
     * default, keeps them, so the scan reads the bytes the check read. The metadata file's body is
     * fetched again by every statement that binds the scan either way.
     */
    public static final String KEEP_FETCHED_METADATA = "SET enable_http_metadata_cache=true";

    /**
     * Reads the table's metadata, manifest list and every manifest the way the scan will, through
     * {@code iceberg_metadata}, and refuses the table when that fails. Run it on the connection
     * that will scan the table, after its lockdown and before any statement binds an
     * {@code iceberg_scan} of it.
     *
     * <p>Why it exists: on the pinned DuckDB 1.5.5 (iceberg extension 45163a28; 1.5.6 is the same,
     * 2.0.1 is not), any failure to read a manifest while an {@code iceberg_scan} binds aborts the
     * whole process instead of failing the statement: a 404, 403 or 5xx, a refused or reset
     * connection, a truncated or corrupt body, a timeout, and a manifest the lockdown refuses
     * because it sits outside the table's location. The extension rethrows from a destructor, so
     * no setting and no catch stops it. {@code iceberg_metadata} reads the same files and fails
     * each of those cases as an ordinary statement error, so an honest failure of the
     * catalog's files is an ordinary error naming the table.
     *
     * <p>What it does not close: a store that answers this check and then fails the scan's own
     * fetch still stops the process. The scan normally fetches no manifest again (see
     * {@link #KEEP_FETCHED_METADATA}), but a cached manifest can be evicted under memory pressure
     * between the two, and the scan reads the metadata file again, so a store that overwrites a
     * metadata file in place (Iceberg writes each one once; a commit writes a new file the scan
     * does not read) can name manifests the check never read, and a hostile server can answer the
     * check and fail the next request.
     * Nothing in-process catches that; the fix is the engine's (DuckDB 2.0). The abort, the
     * eviction and the hostile cases were reproduced on 1.5.5 with a fault-injecting server, and
     * do not abort on 2.0.1. The tests that pin the ordinary cases are
     * {@code IcebergManifestPreflightTest} (query engine) and
     * {@code IcebergCopyManifestPreflightTest} (the copy).
     *
     * @param connection runs the check's one statement on the caller's connection and reads its
     *                   row; any failure it throws refuses the table
     * @param tableName how the member names the table ({@code namespace.table}); never a credential
     * @throws IllegalStateException when the files cannot be read, with the engine's reason,
     *                               credentials scrubbed and a lockdown refusal explained
     */
    public static void checkManifestsReadable(ManifestRead connection, String tableName,
                                              String metadataLocation) {
        try {
            connection.run("SELECT count(*) FROM iceberg_metadata('"
                    + Names.sqlLiteral(metadataLocation) + "')");
        } catch (Exception e) {
            throw new IllegalStateException("Iceberg table '" + tableName + "' cannot be read: its"
                    + " metadata or manifests could not be read, so the table was not scanned. "
                    + Credentials.scrub(explainRefusedRead(engineReason(e.getMessage()))));
        }
    }

    /**
     * The caller's connection, as far as {@link #checkManifestsReadable} needs it. The check's
     * statement and its refusal have one owner here, and this module names no JDBC type
     * ({@code ArchitectureTest} freezes that), so the two callers pass the statement's execution.
     */
    @FunctionalInterface
    public interface ManifestRead {
        /** Executes {@code sql} and reads its one row. */
        void run(String sql) throws Exception;
    }

    /**
     * DuckDB's own error inside the JDBC driver's wrapping ("… pending query result\nError: …"),
     * without the {@code LINE 1:} echo of the check's statement, which is ours and not the reason.
     */
    private static String engineReason(@org.jspecify.annotations.Nullable String message) {
        if (message == null || message.isBlank()) {
            return "The engine gave no reason.";
        }
        String reason = message;
        int wrapped = reason.lastIndexOf("\nError: ");
        if (wrapped >= 0) {
            reason = reason.substring(wrapped + "\nError: ".length());
        }
        int echo = reason.indexOf("\nLINE ");
        return (echo >= 0 ? reason.substring(0, echo) : reason).strip();
    }

    /** DuckDB's refusal of a remote file outside the connection's allowed directories. */
    private static final Pattern REMOTE_READ_REFUSED = Pattern.compile(
            "Cannot access file \"[A-Za-z][A-Za-z0-9+.-]*://[^\"]*\" - file system operations are"
                    + " disabled by configuration");

    /**
     * {@code message} with one sentence added when it is DuckDB refusing a remote file outside the
     * locked-down connection's prefixes. A table whose files live outside its own location reaches
     * the engine this way, and the bare refusal reads like a misconfiguration of Aran.
     */
    public static String explainRefusedRead(String message) {
        // Already explained: the manifest check's message is explained once and is relayed again
        // through the query engine's error funnel, which explains every message it relays.
        if (!REMOTE_READ_REFUSED.matcher(message).find() || message.contains(REFUSED_READ_REASON)) {
            return message;
        }
        return message + " " + REFUSED_READ_REASON;
    }

    private static final String REFUSED_READ_REASON = "Aran reads an Iceberg table's files only"
            + " under the table's own location, so a table whose files are in another bucket or on"
            + " another host cannot be read.";
}
