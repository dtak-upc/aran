package edu.upc.dtak.aran.core.service;

import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.LakeClient;
import edu.upc.dtak.aran.core.domain.WrapperSqlValidator;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.identity.ProjectAccess;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import edu.upc.dtak.aran.core.source.SnapshotFormats;
import edu.upc.dtak.aran.core.util.Names;
import java.util.Optional;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * The two snapshot previews of {@link DatasetService}: the Wrapper tab's preview of request-body
 * SQL, and a stored copy's first rows. They read nothing of the service but the repository check,
 * the dataset row and the lake download, and the scratch DuckDB connection they run on is all of
 * the service's {@code java.sql} use, which aran-core keeps from growing (M-10). One file is what a
 * DuckDB engine module, should one be split out of aran-core, would take whole. The service keeps
 * the public entry points and delegates here.
 */
@NullMarked
final class DatasetPreviewer {

    // The service's category, not this class's: these lines were always the service's, and
    // whoever filters or captures its log keeps seeing them.
    private static final Logger log = LoggerFactory.getLogger(DatasetService.class);

    private final DataRepositoryService repositoryService;
    private final DatasetRepository datasetRepository;
    private final LakeClient lakeClient;

    DatasetPreviewer(DataRepositoryService repositoryService, DatasetRepository datasetRepository,
                     LakeClient lakeClient) {
        this.repositoryService = repositoryService;
        this.datasetRepository = datasetRepository;
        this.lakeClient = lakeClient;
    }

    /**
     * Preview the first rows the given wrapper SQL produces over the dataset's snapshot.
     *
     * <p>{@code wrapperSql} is request-body text — the Wrapper tab sends whatever is in the
     * editor, saved or not — so it gets the same two layers every other snapshot-executing path
     * applies, in the same order (T3.6 / audit WRAPPER_VERIFY-3, which found this method running
     * on a raw unconfined connection with the screen as its only layer): {@link
     * WrapperSqlValidator}'s token screen first, fail-closed, before the repository is read or a
     * byte is downloaded; then the connection's own filesystem lockdown, once the snapshot view
     * exists. Unlike the query path there is no federated branch to skip — a preview always reads
     * a downloaded snapshot FILE, never {@code postgres_scan}/{@code mysql_scan} — so the second
     * layer always applies here.
     */
    edu.upc.dtak.aran.core.domain.DatasetPreview previewWrapper(AuthenticatedUser caller, UUID projectId, UUID repositoryId, UUID datasetId, String wrapperSql) {
        WrapperSqlValidator.validate(wrapperSql);

        DataRepository repository = repositoryService.getRepository(caller, projectId, repositoryId, ProjectAccess.Need.READ);
        TenantContext tenant = caller.tenant();
        Dataset dataset = DatasetService.requireDatasetIn(datasetRepository, tenant, repositoryId,
                datasetId, "Dataset not found: " + datasetId);

        if (dataset.snapshotId() == null) {
            throw noStoredSnapshot(repository, dataset);
        }

        // WRAPPER_VERIFY-5: the scratch directory is owned by THIS try/finally, from creation.
        // The temp file used to be created inside the try and deleted by an inner finally around
        // the DuckDB connection alone, so anything that threw between the two — a download that
        // returned nothing usable, the delimiter sniff, a driver that would not load — left the
        // snapshot bytes on disk for good.
        java.nio.file.Path workDir = null;
        try {
            // A per-invocation scratch DIRECTORY, not the shared temp root, for the same reason
            // ConstraintDiscoveryOperator uses one: the lockdown below allowlists exactly this
            // directory, and it holds only this preview's single file. Allowlisting the JVM's
            // temp root would allowlist every other tenant's snapshot sitting next to it.
            workDir = java.nio.file.Files.createTempDirectory("aran-wrapper-preview-");
            java.nio.file.Path snapshotFile =
                    java.nio.file.Files.createTempFile(workDir, "snapshot-", ".data");
            // Streamed to the file, never held as an array: the preview reads 20 rows, and a
            // whole-snapshot array cost a large copy's full size in heap, or failed above 2 GiB.
            String contentType = lakeClient.downloadSnapshotTo(
                    caller.tenantId(), dataset.snapshotId(), snapshotFile);

            return runWrapperPreview(previewReadExpression(contentType, dataset.name(), snapshotFile),
                    wrapperSql, workDir);
        } catch (Exception e) {
            throw new PreviewFailedException("Failed to execute wrapper preview: " + e.getMessage(), e);
        } finally {
            deletePreviewScratchDir(workDir);
        }
    }

    /**
     * The DuckDB read expression for a downloaded snapshot.
     *
     * <p>WRAPPER_VERIFY-4: this used to know only JSON and CSV, so every parquet snapshot — what
     * a relational import, a JDBC extract and an object-storage copy all produce — was read as
     * delimited text and either failed or previewed garbage. {@link #isParquet} decides on the
     * {@code PAR1} magic as well as the content type, because the content type an import records
     * is not always the one that reaches here.
     */
    private String previewReadExpression(@Nullable String contentType, String datasetName,
                                         java.nio.file.Path snapshotFile) throws java.io.IOException {
        String path = snapshotFile.toAbsolutePath().toString();
        if (isParquet(contentType, snapshotFile)) {
            return SnapshotFormats.readExpression("PARQUET", path);
        }
        // The query path's own reader and options: a wrapper that previews here must bind the
        // same columns when a query runs it, so the preview cannot choose its own delimiter.
        String ct = contentType == null ? "" : contentType.toLowerCase(java.util.Locale.ROOT);
        if (ct.contains("json") || datasetName.toLowerCase(java.util.Locale.ROOT).endsWith(".json")) {
            return SnapshotFormats.readExpression("JSON", path);
        }
        return SnapshotFormats.readExpression("CSV", path);
    }

    /** The view a preview's {@code ${SNAPSHOT}} binds to — never the read expression itself. */
    private static final String PREVIEW_SNAPSHOT_VIEW = "src_snapshot";

    /** Rows a wrapper preview returns. The Wrapper tab shows a sample, not a result set. */
    private static final int PREVIEW_ROW_LIMIT = 20;

    /**
     * Run the (already screened) wrapper SQL against the snapshot on a locked-down in-memory
     * DuckDB, and read back at most {@link #PREVIEW_ROW_LIMIT} rows.
     *
     * <p>Binding the snapshot behind a view rather than substituting the read expression into the
     * user's text is what makes the lockdown possible at all: the read expression is created
     * before the filesystem is taken away, and the statement that runs afterwards names only a
     * view. Same idiom as {@code WrapperVerifier.verify}'s scratch connection.
     */
    private edu.upc.dtak.aran.core.domain.DatasetPreview runWrapperPreview(
            String readExpr, String wrapperSql, java.nio.file.Path allowedDir) throws Exception {
        java.util.List<String> headers = new java.util.ArrayList<>();
        java.util.List<java.util.List<Object>> rows = new java.util.ArrayList<>();

        try (java.sql.Connection conn = edu.upc.dtak.aran.core.util.DuckDbSession.open()) {
            try (java.sql.Statement stmt = conn.createStatement()) {
                // Operator-built expression over the file just downloaded — not user text — so it
                // is deliberately not subject to the wrapper screen; the wrapper only ever sees
                // this view through ${SNAPSHOT}.
                stmt.execute("CREATE OR REPLACE VIEW " + PREVIEW_SNAPSHOT_VIEW
                        + " AS SELECT * FROM " + readExpr);
                lockDownFilesystem(stmt, allowedDir);
            }
            String boundSql = wrapperSql.replace("${SNAPSHOT}", PREVIEW_SNAPSHOT_VIEW);
            try (java.sql.Statement stmt = conn.createStatement();
                 java.sql.ResultSet rs = stmt.executeQuery(capPreviewRows(boundSql))) {
                java.sql.ResultSetMetaData meta = rs.getMetaData();
                int colCount = meta.getColumnCount();
                for (int i = 1; i <= colCount; i++) {
                    headers.add(meta.getColumnName(i));
                }
                while (rs.next()) {
                    java.util.List<Object> row = new java.util.ArrayList<>();
                    for (int i = 1; i <= colCount; i++) {
                        Object value = rs.getObject(i);
                        row.add(value != null ? value.toString() : null);
                    }
                    rows.add(row);
                }
            }
        }
        return new edu.upc.dtak.aran.core.domain.DatasetPreview(headers, rows);
    }

    /**
     * Bound the preview by wrapping the user's statement as a subquery, never by appending.
     *
     * <p>WRAPPER_VERIFY-5, and the same bug class {@code QueryEngineOperator.capRows} documents:
     * {@code sql + " LIMIT 20"} is defeated by a trailing {@code --} comment (which swallows the
     * clause outright, so the preview downloads and materialises the whole snapshot) and by a
     * trailing semicolon (which makes it a parse error). A subquery keeps the user's comments,
     * literals and their own LIMIT inside it, and caps whatever it produces. The newline before
     * the closing paren is what stops a trailing comment from commenting the paren out.
     */
    static String capPreviewRows(String sql) {
        String stripped = sql.strip();
        while (stripped.endsWith(";")) {
            stripped = stripped.substring(0, stripped.length() - 1).strip();
        }
        return "SELECT * FROM (\n" + stripped + "\n) AS _aran_preview LIMIT " + PREVIEW_ROW_LIMIT;
    }

    /**
     * The three-statement DuckDB filesystem lockdown, in the one order that actually restricts
     * anything — a local mirror of {@code DuckDbExecutor.lockDownFilesystem} (query-engine),
     * whose javadoc and {@code DuckDbLockdownTest} are the canonical explanation: an
     * {@code allowed_directories} list is an exemption list, not a restriction, and means nothing
     * until {@code enable_external_access=false} has taken the filesystem away first.
     *
     * <p>Mirrored rather than imported because aran-core cannot depend on an operator module (the
     * dependency runs the other way, and the operators are {@code runtimeOnly} in the
     * application), exactly as {@code ConstraintDiscoveryOperator} already mirrors it for the same
     * reason. The security-critical decision that IS shared — the {@link WrapperSqlValidator}
     * token screen — lives here in core and is reused by both. Re-verify all three copies against
     * {@code DuckDbLockdownTest} on any DuckDB engine bump.
     */
    static void lockDownFilesystem(java.sql.Statement stmt, java.nio.file.Path allowedDir)
            throws Exception {
        stmt.execute("SET allowed_directories=['"
                + Names.sqlLiteral(allowedDir.toAbsolutePath().toString()) + "']");
        stmt.execute("SET enable_external_access=false");
        stmt.execute("SET lock_configuration=true");
    }

    /** Best-effort removal of a preview's scratch directory and the one file in it. */
    private static void deletePreviewScratchDir(java.nio.file.@Nullable Path workDir) {
        if (workDir == null) {
            return;
        }
        try (java.util.stream.Stream<java.nio.file.Path> entries =
                     java.nio.file.Files.list(workDir)) {
            for (java.nio.file.Path entry : entries.toList()) {
                java.nio.file.Files.deleteIfExists(entry);
            }
        } catch (Exception e) {
            log.warn("Could not clear wrapper-preview scratch directory {}: {}", workDir, e.toString());
        }
        try {
            java.nio.file.Files.deleteIfExists(workDir);
        } catch (Exception e) {
            log.warn("Could not delete wrapper-preview scratch directory {}: {}", workDir, e.toString());
        }
    }

    /**
     * The 409 for a preview of a dataset with no stored snapshot (J2-F12/J4-F13). Two different
     * situations share the missing id, and the sentence tells them apart: a table a federated
     * repository reads live never has a copy to preview, while an upload or import has one only
     * once it lands. "Read live" is {@link DatasetService#isLiveReadable}'s answer, object storage
     * excluded: an uncopied object is an upload that has not landed, and "query it through its
     * integrated class" would send the user to a class that does not exist.
     */
    private static ConflictException noStoredSnapshot(DataRepository repository, Dataset dataset) {
        return new ConflictException(ConflictException.NO_SNAPSHOT, DatasetService.isLiveReadable(repository, dataset.name())
                ? "'" + dataset.name() + "' is read live from its source, so Aran holds no stored "
                        + "copy of it to preview. Query it through its integrated class instead."
                : "'" + dataset.name() + "' has no stored data yet — its upload or import has not "
                        + "finished. Try again once it is ready.");
    }

    edu.upc.dtak.aran.core.domain.DatasetPreview previewRawDataset(
            AuthenticatedUser caller, UUID projectId, UUID repositoryId, UUID datasetId,
            java.util.function.Function<String, Optional<java.time.Instant>> takenAt) {
        DataRepository repository = repositoryService.getRepository(caller, projectId, repositoryId, ProjectAccess.Need.READ);
        TenantContext tenant = caller.tenant();
        Dataset dataset = DatasetService.requireDatasetIn(datasetRepository, tenant, repositoryId,
                datasetId, "Dataset not found: " + datasetId);

        if (dataset.snapshotId() == null) {
            throw noStoredSnapshot(repository, dataset);
        }
        edu.upc.dtak.aran.core.domain.DatasetPreview preview = readRawPreview(caller, dataset.snapshotId());
        try {
            return preview.withSnapshotTakenAt(takenAt.apply(dataset.snapshotId()).orElse(null));
        } catch (RuntimeException e) {
            log.warn("Could not tell when snapshot {} of dataset {} was taken", dataset.snapshotId(), datasetId, e);
            return preview;
        }
    }

    private edu.upc.dtak.aran.core.domain.DatasetPreview readRawPreview(AuthenticatedUser caller, String snapshotId) {
        // The scratch directory is owned by this try/finally from creation, as the wrapper
        // preview's is: the snapshot never outlives the preview, whatever throws.
        java.nio.file.Path workDir = null;
        try {
            workDir = java.nio.file.Files.createTempDirectory("aran-raw-preview-");
            java.nio.file.Path downloaded = workDir.resolve("snapshot.data");
            // Streamed to the file, never held as an array: the preview reads at most 20 rows, and
            // a whole-snapshot array cost a large copy's full size in heap, or failed above 2 GiB.
            String contentType = lakeClient.downloadSnapshotTo(caller.tenantId(), snapshotId, downloaded);

            // Every format is read by DuckDB, as queries read it (audit J2-F29): the CSV branch used
            // to split lines on the delimiter, so a quoted title with a comma shifted every later
            // cell under the wrong header, and JSON was shown as raw text lines. Parquet always was.
            if (isParquet(contentType, downloaded)) {
                return previewFile(named(downloaded, ".parquet"), "read_parquet(%s)", PARQUET_PREVIEW_ROWS);
            }
            String head = new String(firstBytes(downloaded, 64),
                    java.nio.charset.StandardCharsets.UTF_8).stripLeading();
            if (head.startsWith("{") || head.startsWith("[")) {
                java.nio.file.Path json = named(downloaded, ".json");
                try {
                    return previewFile(json, "read_json_auto(%s)", JSON_PREVIEW_ROWS);
                } catch (Exception notTabular) {
                    // A document DuckDB cannot tabulate is still worth showing as it is. Caught as
                    // Exception, not SQLException: aran-core's java.sql use is frozen (M-10).
                    // This fallback alone reads the whole file into memory, to split it into lines
                    // as it always has; only a JSON snapshot reaches it, and a JSON file is an
                    // upload the upload limit caps, never an import's parquet.
                    return previewJsonLines(java.nio.file.Files.readAllBytes(json));
                }
            }
            // all_varchar: the preview shows the file's own text, not DuckDB's guess at its types
            // ("007" stays "007"); the bootstrapped schema is where types are stated.
            return previewFile(named(downloaded, ".csv"),
                    "read_csv(%s, header = true, auto_detect = true, all_varchar = true)", CSV_PREVIEW_ROWS);
        } catch (Exception e) {
            throw new PreviewFailedException("Failed to load raw dataset preview: " + e.getMessage(), e);
        } finally {
            deletePreviewScratchDir(workDir);
        }
    }

    /** The downloaded file renamed to {@code snapshot<suffix>}, the name DuckDB has always read. */
    private static java.nio.file.Path named(java.nio.file.Path downloaded, String suffix)
            throws java.io.IOException {
        return java.nio.file.Files.move(downloaded, downloaded.resolveSibling("snapshot" + suffix));
    }

    /** At most {@code n} bytes from the start of {@code file}: enough to sniff, never the whole file. */
    private static byte[] firstBytes(java.nio.file.Path file, int n) throws java.io.IOException {
        try (java.io.InputStream in = java.nio.file.Files.newInputStream(file)) {
            return in.readNBytes(n);
        }
    }

    /** True when the snapshot is Parquet — recognised by the {@code PAR1} magic or content type. */
    private static boolean isParquet(@Nullable String contentType, java.nio.file.Path file)
            throws java.io.IOException {
        String ct = contentType == null ? "" : contentType.toLowerCase(java.util.Locale.ROOT);
        if (ct.contains("parquet")) return true;
        byte[] b = firstBytes(file, 4);
        return b.length >= 4 && b[0] == 'P' && b[1] == 'A' && b[2] == 'R' && b[3] == '1';
    }

    /**
     * How many rows a raw preview shows, per format. CSV keeps the five it always showed — the a1
     * e2e spec pins that number on purpose, so changing it is its own decision; the cap is now
     * stated on the response ({@code rowLimit}, {@code truncated}) instead of passing for the file.
     */
    static final int CSV_PREVIEW_ROWS = 5;
    static final int JSON_PREVIEW_ROWS = 20;
    static final int PARQUET_PREVIEW_ROWS = 20;

    /**
     * Preview a snapshot's first rows through an in-memory DuckDB, reading one row past the cap so
     * {@code truncated} is measured rather than guessed.
     *
     * <p>Only tests call this, to preview bytes they hold; the service streams the snapshot to a
     * file and reads it with {@link #previewFile}, so a large copy never becomes an array.
     *
     * @param readExpression a DuckDB table function with one {@code %s} for the quoted file path
     */
    static edu.upc.dtak.aran.core.domain.DatasetPreview previewSnapshot(byte[] bytes, String suffix,
                                                                       String readExpression, int limit)
            throws Exception {
        // A per-call scratch directory owned by this method (the WRAPPER_VERIFY-5 rule): the bytes
        // never outlive the preview, whatever throws.
        java.nio.file.Path workDir = java.nio.file.Files.createTempDirectory("aran-raw-preview-");
        try {
            java.nio.file.Path file = workDir.resolve("snapshot" + suffix);
            java.nio.file.Files.write(file, bytes);
            return previewFile(file, readExpression, limit);
        } finally {
            deletePreviewScratchDir(workDir);
        }
    }

    /** As {@link #previewSnapshot}, over a file already on disk; the caller owns the file. */
    private static edu.upc.dtak.aran.core.domain.DatasetPreview previewFile(java.nio.file.Path file,
                                                                           String readExpression, int limit)
            throws Exception {
        String path = "'" + Names.sqlLiteral(file.toAbsolutePath().toString()) + "'";
        java.util.List<String> headers = new java.util.ArrayList<>();
        java.util.List<java.util.List<Object>> rows = new java.util.ArrayList<>();
        boolean truncated = false;
        try (java.sql.Connection conn = edu.upc.dtak.aran.core.util.DuckDbSession.open();
             java.sql.Statement stmt = conn.createStatement();
             java.sql.ResultSet rs = stmt.executeQuery(
                     "SELECT * FROM " + readExpression.formatted(path) + " LIMIT " + (limit + 1))) {
            java.sql.ResultSetMetaData meta = rs.getMetaData();
            int colCount = meta.getColumnCount();
            for (int i = 1; i <= colCount; i++) {
                headers.add(meta.getColumnName(i));
            }
            while (rs.next()) {
                if (rows.size() == limit) {
                    truncated = true;
                    break;
                }
                java.util.List<Object> row = new java.util.ArrayList<>();
                for (int i = 1; i <= colCount; i++) {
                    Object v = rs.getObject(i);
                    row.add(v != null ? v.toString() : null);
                }
                rows.add(row);
            }
        }
        return new edu.upc.dtak.aran.core.domain.DatasetPreview(headers, rows, limit, truncated);
    }

    /** A JSON document DuckDB cannot tabulate, shown as its first lines of text — and said to be. */
    private static edu.upc.dtak.aran.core.domain.DatasetPreview previewJsonLines(byte[] bytes) {
        String[] lines = new String(bytes, java.nio.charset.StandardCharsets.UTF_8).split("\\r?\\n");
        java.util.List<java.util.List<Object>> rows = new java.util.ArrayList<>();
        for (int i = 0; i < Math.min(JSON_PREVIEW_ROWS, lines.length); i++) {
            rows.add(java.util.List.of(lines[i]));
        }
        return new edu.upc.dtak.aran.core.domain.DatasetPreview(java.util.List.of("Raw JSON"), rows,
                JSON_PREVIEW_ROWS, lines.length > JSON_PREVIEW_ROWS,
                edu.upc.dtak.aran.core.domain.DatasetPreview.Unit.LINES);
    }
}
