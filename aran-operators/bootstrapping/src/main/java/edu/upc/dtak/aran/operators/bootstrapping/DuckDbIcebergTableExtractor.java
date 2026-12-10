package edu.upc.dtak.aran.operators.bootstrapping;

import edu.upc.dtak.aran.core.domain.IcebergCatalogClient;
import edu.upc.dtak.aran.core.domain.IcebergRestRepository;
import edu.upc.dtak.aran.core.domain.IcebergTableExtractor;
import edu.upc.dtak.aran.core.domain.ParquetExtract;
import edu.upc.dtak.aran.core.net.OutboundAddressGuard;
import edu.upc.dtak.aran.core.source.DuckDbHttpSecret;
import edu.upc.dtak.aran.core.source.DuckDbS3Config;
import edu.upc.dtak.aran.core.source.IcebergScanExpression;
import edu.upc.dtak.aran.core.util.DuckDbSession;
import edu.upc.dtak.aran.core.util.Names;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.springframework.stereotype.Component;

/**
 * The {@link IcebergTableExtractor} port, over DuckDB's {@code iceberg} extension: asks the REST
 * catalog for the table's current metadata location (control plane, over the
 * {@link IcebergCatalogClient} port), then copies the table into a local parquet file
 * ({@code COPY (SELECT * FROM iceberg_scan('…')) TO …}) and hands back its bytes for the same
 * upload tail every other materialize path takes.
 *
 * <p>The Iceberg twin of {@link DuckDbObjectStorageExtractor}, and the same credential hygiene: the
 * {@code CREATE SECRET} statement carries the data-plane secret, is executed on the scratch
 * connection and discarded, and a bind failure is re-raised naming only the scope. For an
 * {@code s3://} metadata location that S3 secret is all DuckDB holds and the catalog token
 * authenticates only the client's own HTTP call; for an {@code http(s)} location the catalog
 * token is also bound on the scratch connection as a DuckDB HTTP bearer secret, exactly as the
 * live read binds it — the file server behind such a catalog answers only to that bearer.
 */
@NullMarked
@Component
public final class DuckDbIcebergTableExtractor implements IcebergTableExtractor {

    private final @Nullable IcebergCatalogClient catalog;
    private final OutboundAddressGuard addressGuard;

    public DuckDbIcebergTableExtractor(Optional<IcebergCatalogClient> catalog,
                                       OutboundAddressGuard addressGuard) {
        this.catalog = catalog.orElse(null);
        this.addressGuard = addressGuard;
    }

    @Override
    public ParquetExtract extract(IcebergRestRepository repository, String tableIdentifier, long maxBytes) {
        if (catalog == null) {
            throw new IllegalStateException(
                    "this build has no Iceberg catalog client on its classpath");
        }
        // Both planes are dialled below and the stored hosts may have resolved to nothing when
        // they were saved: screen them now, before the catalog call.
        addressGuard.checkRepository(repository);
        IcebergCatalogClient.IcebergTable table = catalog.loadTable(repository, tableIdentifier);
        addressGuard.checkIcebergTable(tableIdentifier, table);
        String metadataLocation = table.metadataLocation();
        String scanExpr = IcebergScanExpression.forMetadataLocation(metadataLocation);
        DuckDbS3Config s3 = DuckDbS3Config.from(repository);

        Path workDir = null;
        try {
            workDir = Files.createTempDirectory("aran-iceberg-extract-");
            Path parquet = workDir.resolve("copy.parquet");

            try (Connection conn = DuckDbSession.open();
                 Statement stmt = conn.createStatement()) {

                for (String ext : s3.installAndLoadHttpfs()) {
                    stmt.execute(ext);
                }
                stmt.execute("INSTALL iceberg");
                stmt.execute("LOAD iceberg");
                try {
                    stmt.execute(s3.createSecretSql());
                } catch (SQLException e) {
                    // The statement holds the secret and a DuckDB secret error can echo option
                    // values, so neither the SQL nor e's message is surfaced.
                    throw new IllegalStateException(
                            "failed to bind S3 credentials for Iceberg table '" + tableIdentifier + "'");
                }
                if (IcebergScanExpression.needsBearer(metadataLocation, repository.token())) {
                    try {
                        stmt.execute(DuckDbHttpSecret.createSecretSql("aran_ice_extract_http",
                                repository.token(), IcebergScanExpression.httpScope(metadataLocation)));
                    } catch (SQLException e) {
                        throw new IllegalStateException("failed to bind the catalog's bearer"
                                + " token for Iceberg table '" + tableIdentifier + "'");
                    }
                }

                stmt.execute(IcebergScanExpression.KEEP_FETCHED_METADATA);
                lockDown(stmt, workDir, IcebergScanExpression.readPrefixes(table));
                // Before the COPY binds the scan: a manifest the scan cannot read aborts the
                // process on this engine, where the check fails the job naming the table.
                IcebergScanExpression.checkManifestsReadable(sql -> {
                    try (ResultSet row = stmt.executeQuery(sql)) {
                        row.next();
                    }
                }, tableIdentifier, metadataLocation);

                // scanExpr names the metadata location only — no credential.
                try {
                    return ParquetCopy.copy(stmt, scanExpr, parquet, maxBytes,
                            "Iceberg table '" + tableIdentifier + "'", "table '" + tableIdentifier + "'");
                } catch (IllegalStateException e) {
                    String explained = IcebergScanExpression.explainRefusedRead(e.getMessage());
                    throw explained.equals(e.getMessage()) ? e : new IllegalStateException(explained, e);
                }
            }
        } catch (SQLException e) {
            throw new IllegalStateException("DuckDB error copying Iceberg table: " + e.getMessage(), e);
        } catch (IOException e) {
            throw new IllegalStateException("failed to stage the Iceberg copy of '"
                    + tableIdentifier + "': " + e.getMessage(), e);
        } finally {
            if (workDir != null) {
                try {
                    Files.deleteIfExists(workDir.resolve("copy.parquet"));
                    Files.deleteIfExists(workDir);
                } catch (IOException ignored) {
                    // The bytes are already read; a leftover temp file is not worth failing an
                    // otherwise successful copy.
                }
            }
        }
    }

    /**
     * Confines the scratch connection to its own directory and the table's remote prefixes before
     * the copy reads a row, so a data file the table's manifests place on another host, or on this
     * machine's disk, is refused by DuckDB rather than copied into the member's dataset. The same
     * three statements, in the same order, as the query engine's lockdown, whose javadoc records
     * what they were verified to do on the pinned engine; this module cannot call it. The
     * {@code duckdb_secrets()} read starts the secret manager, which otherwise reads its directory
     * under the home folder on first use and is refused there once locked.
     */
    private static void lockDown(Statement stmt, Path workDir, List<String> remotePrefixes)
            throws SQLException {
        stmt.execute("SELECT count(*) FROM duckdb_secrets()");
        List<String> entries = new ArrayList<>();
        entries.add("'" + Names.sqlLiteral(workDir.toAbsolutePath().toString()) + "'");
        for (String prefix : remotePrefixes) {
            entries.add("'" + Names.sqlLiteral(prefix) + "'");
        }
        stmt.execute("SET allowed_directories=[" + String.join(", ", entries) + "]");
        stmt.execute("SET enable_external_access=false");
        stmt.execute("SET lock_configuration=true");
    }
}
