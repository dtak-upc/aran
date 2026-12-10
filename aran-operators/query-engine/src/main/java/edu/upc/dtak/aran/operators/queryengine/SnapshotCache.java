package edu.upc.dtak.aran.operators.queryengine;

import edu.upc.dtak.aran.core.domain.LakeClient;
import edu.upc.dtak.aran.core.source.SnapshotFormats;
import edu.upc.dtak.aran.core.util.DuckDbSession;
import edu.upc.dtak.aran.core.util.Names;
import edu.upc.dtak.aran.core.util.Sha256;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.sql.Connection;
import java.sql.Statement;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * An on-disk cache of lake snapshots, transcoded to Parquet.
 *
 * <h2>Why</h2>
 *
 * <p>Before this, every query paid a full round trip per source: download the snapshot from the
 * lake, write it to a temp file, build views over it, run, delete. Nothing was reused between
 * queries, so running the same OQL twice cost exactly twice as much, and an interactive session
 * re-fetched the same immutable bytes on every keystroke-to-result.
 *
 * <h2>What is cached, and why that level</h2>
 *
 * <p>The <em>snapshot</em> — not wrapper output, not intermediate views, not query results. That
 * choice follows from the key: a snapshot is immutable and content-addressed, because re-ingesting
 * a dataset mints a <em>new</em> {@code snapshotId}. So a cache keyed on
 * {@code (tenantId, snapshotId)} has no invalidation problem to solve — only eviction. Caching a
 * wrapper's output or a query's result would require the model version, the wrapper SQL and the
 * enforced-constraint set in the key, and getting such a key wrong means serving stale data, which
 * is the worst failure a data product has.
 *
 * <h2>Why Parquet</h2>
 *
 * <p>Transcoding on fill buys the intermediate-result win without a second cache: DuckDB scans
 * Parquet far faster than it re-parses CSV or JSON, and it supports projection pushdown, so a
 * query touching two of forty columns reads two. The conversion happens once per snapshot per
 * lifetime, on the miss path. A snapshot that is already Parquet is stored as-is.
 *
 * <h2>Policy</h2>
 *
 * <ul>
 *   <li><b>Key</b> — {@code sha256(tenantId + ':' + snapshotId + ':' + READER_VERSION)}, hex, used
 *       as the filename. The
 *       tenant is in the key so a guessed snapshot id cannot reach another tenant's file, and it
 *       is hashed so nothing user-controlled reaches a filesystem path.</li>
 *   <li><b>Layout</b> — one subdirectory per tenant, {@code <root>/<tenantDirectory(tenant)>/},
 *       and {@link #tenantRoot} is what a query's filesystem lockdown allowlists. With one flat
 *       directory the allowlist had to name the whole cache, so a statement that slipped the SQL
 *       screen could read every other tenant's cached snapshot from inside the lockdown; the key
 *       alone protects only against a <em>guessed</em> id, not against a directory listing or a
 *       glob.</li>
 *   <li><b>Eviction</b> — LRU by total bytes against {@code max-bytes}, plus a per-entry ceiling
 *       ({@code max-bytes / 4}) so one enormous snapshot cannot evict the entire working set. An
 *       entry over that ceiling is not cached at all; the caller falls back. <b>Note the
 *       interaction:</b> a budget smaller than four times your largest snapshot admits nothing and
 *       silently degrades to the uncached path, so size {@code max-bytes} against the data, not
 *       against spare disk.</li>
 *   <li><b>Concurrency</b> — a per-key lock, so N queries wanting the same snapshot cause one
 *       download rather than N.</li>
 *   <li><b>Crash safety</b> — fills are written to {@code <hash>.part} and published with an
 *       atomic move. A partially written file is never visible under its final name, so a crash
 *       mid-download cannot leave a truncated snapshot that reads as complete.</li>
 *   <li><b>Failure</b> — every miss path that goes wrong returns {@link Optional#empty()} rather
 *       than throwing. The caller then does what it did before. A cache must not be able to break
 *       a query.</li>
 *   <li><b>Disabled</b> — {@code max-bytes: 0} makes {@link #get} always return empty, which is
 *       exactly the pre-cache behaviour.</li>
 * </ul>
 *
 * <p>Federated sources are unaffected: they resolve to tables of an attached Postgres or MySQL
 * catalog ({@code aran_attach_…}) or live object-storage/Iceberg scans and never download anything.
 */
@Component
public final class SnapshotCache {

    private static final Logger log = LoggerFactory.getLogger(SnapshotCache.class);

    private final LakeClient lake;
    private final TenantFileLru lru;

    public SnapshotCache(LakeClient lake,
                         @Value("${aran.query.snapshot-cache.dir:}") String dir,
                         @Value("${aran.query.snapshot-cache.max-bytes:2147483648}") long maxBytes) {
        this.lake = lake;
        this.lru = new TenantFileLru(maxBytes <= 0 ? null : initRoot(dir), maxBytes, "snapshot");
    }

    private static @org.jspecify.annotations.Nullable Path initRoot(String configured) {
        try {
            Path path = configured == null || configured.isBlank()
                    ? Path.of(System.getProperty("java.io.tmpdir"), "aran-snapshot-cache")
                    : Path.of(configured);
            Files.createDirectories(path);
            if (!Files.isWritable(path)) {
                log.warn("Snapshot cache directory {} is not writable — caching disabled", path);
                return null;
            }
            return path;
        } catch (Exception e) {
            log.warn("Snapshot cache could not be initialised — caching disabled", e);
            return null;
        }
    }

    /**
     * This tenant's cache directory, created if needed — the only part of the cache a query of
     * this tenant's may read, and so the only part its filesystem lockdown allowlists. Empty when
     * caching is off or the directory cannot be created.
     */
    public Optional<Path> tenantRoot(UUID tenantId) {
        return lru.tenantRoot(tenantId);
    }

    /**
     * A local Parquet file holding this snapshot, fetching and transcoding it on a miss.
     *
     * <p>The returned path is owned by the cache: callers must read it and must not delete it.
     * {@link Optional#empty()} means "not available" — the caller should fall back to its own
     * download — and is returned for a disabled cache, an oversized snapshot, or any failure.
     *
     * @param format the source format recorded on the snapshot ({@code CSV}, {@code PARQUET},
     *               anything else is read as JSON)
     */
    public Optional<Path> get(UUID tenantId, String snapshotId, String format) {
        return get(tenantId, snapshotId, format, null);
    }

    /**
     * As {@link #get(UUID, String, String)}, leasing the returned file to the query holding
     * {@code leases} so it is not evicted before that query ends.
     */
    public Optional<Path> get(UUID tenantId, String snapshotId, String format,
                              @Nullable CacheLeases leases) {
        Path dir = lru.root();
        if (dir == null) {
            return Optional.empty();
        }
        // The bookkeeping key is the entry's path relative to the root, tenant directory first,
        // so eviction and adoption find the file where it lives.
        String key = TenantFileLru.tenantDirectory(tenantId) + "/" + key(tenantId, snapshotId);
        Path target = dir.resolve(key + ".parquet");

        if (Files.isReadable(target) && hit(key, leases)) {
            return Optional.of(target);
        }

        return lru.withFillLock(key, () -> {
            // Another thread may have filled it while we waited on the lock.
            if (Files.isReadable(target) && hit(key, leases)) {
                return Optional.of(target);
            }
            lru.countMiss();
            return fill(tenantId, snapshotId, format, key, target, leases);
        });
    }

    private boolean hit(String key, @Nullable CacheLeases leases) {
        if (leases == null) {
            lru.touchHit(key);
            return true;
        }
        return lru.touchHit(key, leases);
    }

    private Optional<Path> fill(UUID tenantId, String snapshotId, String format,
                                String key, Path target, @Nullable CacheLeases leases) {
        Path dir = lru.root();
        if (dir == null) {
            return Optional.empty();
        }
        Path source = null;
        Path part = null;
        try {
            String suffix = SnapshotFormats.fileSuffixFor(format);
            Path tenantDir = target.getParent();
            Files.createDirectories(tenantDir);
            String entry = TenantFileLru.stem(target.getFileName().toString());
            source = Files.createTempFile(tenantDir, entry + "-src-", suffix);
            lake.downloadSnapshotTo(tenantId, snapshotId, source);

            long sourceSize = Files.size(source);
            if (sourceSize > lru.maxEntryBytes()) {
                // One 8 GB snapshot must not be able to evict everything else. Let the caller
                // stream it the old way instead of admitting it and thrashing.
                log.info("Snapshot {} is {} bytes, over the {} per-entry cache ceiling — not cached",
                        snapshotId, sourceSize, lru.maxEntryBytes());
                return Optional.empty();
            }

            part = tenantDir.resolve(entry + ".part-" + UUID.randomUUID());
            if ("PARQUET".equalsIgnoreCase(format)) {
                Files.move(source, part, StandardCopyOption.REPLACE_EXISTING);
                source = null;
            } else {
                transcodeToParquet(source, format, part);
            }

            long size = Files.size(part);
            if (size > lru.maxEntryBytes()) {
                log.info("Transcoded snapshot {} is {} bytes, over the cache ceiling — not cached",
                        snapshotId, size);
                return Optional.empty();
            }

            // Publish atomically: a reader either sees no file or sees a complete one.
            Files.move(part, target, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            part = null;

            if (leases == null) {
                lru.record(key, size);
            } else {
                lru.record(key, size, leases);
            }
            lru.evictIfNeeded();
            return Optional.of(target);
        } catch (Exception e) {
            log.warn("Snapshot {} could not be cached — falling back to a direct read", snapshotId, e);
            return Optional.empty();
        } finally {
            TenantFileLru.deleteQuietly(source);
            TenantFileLru.deleteQuietly(part);
        }
    }

    /**
     * Read {@code source} with the format-appropriate DuckDB reader and write Parquet to
     * {@code target}. Uses its own in-memory connection: this runs on the miss path, and binding
     * it to the query's connection would mean a fill could not be shared between queries.
     */
    private static void transcodeToParquet(Path source, String format, Path target) throws Exception {
        String read = SnapshotFormats.readExpression(format, source.toAbsolutePath().toString());
        try (Connection c = DuckDbSession.open();
             Statement s = c.createStatement()) {
            s.execute("COPY (SELECT * FROM " + read + ") TO '"
                    + Names.sqlLiteral(target.toAbsolutePath().toString()) + "' (FORMAT PARQUET)");
        }
    }

    /**
     * A transcoded entry freezes the reader's options into Parquet column types, so a change to
     * {@link SnapshotFormats#readExpression}'s options must change this, or an entry filled under
     * the earlier options keeps serving the earlier types. {@code reader-2}: CSV with
     * {@code header=true, sample_size=-1}, JSON with {@code sample_size=-1}.
     */
    private static final String READER_VERSION = "reader-2";

    private static String key(UUID tenantId, String snapshotId) {
        return Sha256.hex(tenantId + ":" + snapshotId + ":" + READER_VERSION);
    }

    // ── introspection, for the operator's stats payload and for tests ────────

    public boolean enabled() {
        return lru.root() != null;
    }

    public Map<String, Long> stats() {
        return lru.stats();
    }
}
