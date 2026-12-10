package edu.upc.dtak.aran.operators.queryengine;

import edu.upc.dtak.aran.core.util.DuckDbSession;
import org.jspecify.annotations.NullMarked;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.lang.management.ManagementFactory;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.time.Instant;
import java.util.Comparator;
import java.util.List;
import java.util.stream.Stream;

/**
 * The one directory the query engine writes its working files into.
 *
 * <p>Snapshot downloads and data-product {@code COPY} targets used to go to
 * {@code Files.createTempFile(prefix, suffix)}, which is the JVM's {@code java.io.tmpdir} —
 * {@code /tmp} in a container. That was fine while nothing depended on <em>where</em> they were.
 *
 * <p>{@link DuckDbExecutor#restrictFilesystemTo} depends on it. The allowlist it installs has to
 * name every directory a legitimate query touches, so if the working files sit directly in
 * {@code /tmp} then {@code /tmp} is what gets allowed — and {@code /tmp} on a busy node is where
 * every other tenant's snapshot also is. Giving those files a directory of their own is what
 * turns the allowlist from a gesture into a boundary — and giving each <em>query</em> one, a
 * {@link QueryWorkspace} inside this directory, is what makes it a boundary between queries: this
 * directory itself is on no allowlist, and holds only workspaces and the results they hand off.
 *
 * <p>Not configurable on purpose: it is a scratch location whose only requirement is that it be
 * writable and distinct. The snapshot <em>cache</em> is the thing worth pointing at a real volume
 * ({@code aran.query.snapshot-cache.dir}), because it is the thing worth keeping.
 */
@NullMarked
final class QueryTempDir {

    private static final Logger log = LoggerFactory.getLogger(QueryTempDir.class);

    private static final String NAME = "aran-query-work";

    /**
     * Files and directories that other Aran code leaves directly in the JVM's temporary directory
     * while it works: a DuckDB session's spill directory, a source table or a tap's records copied
     * out before they are uploaded, the file a bootstrap, a preview or constraint discovery reads,
     * and a tap's settings file, which holds the tap's credentials. Each is removed when its work
     * ends, unless the process is killed first. A list of names rather than everything that starts
     * with {@code aran-}: the snapshot and wrapper caches live in the same directory by default.
     */
    private static final List<String> LEFTOVER_PREFIXES = List.of(
            DuckDbSession.SPILL_PREFIX, "aran-extract-", "aran-iceberg-extract-", "aran-obj-extract-",
            "aran-singer-", "aran-tap-", "aran-bootstrap-csv-", "aran-bootstrap-parquet-",
            "aran-bootstrap-snapshot-", "aran-wrapper-preview-", "aran-raw-preview-", "aran-lima-");

    private QueryTempDir() {
    }

    /** The working directory, created if it does not exist yet. */
    static Path get() throws IOException {
        Path dir = Path.of(System.getProperty("java.io.tmpdir"), NAME);
        Files.createDirectories(dir);
        return dir;
    }

    /** As {@code Files.createTempFile(prefix, suffix)}, but inside {@link #get()}. */
    static Path createFile(String prefix, String suffix) throws IOException {
        return Files.createTempFile(get(), prefix, suffix);
    }

    /** What one sweep removed. */
    record Swept(int entries, long bytes) {
    }

    /**
     * Removes what an earlier, killed process left in the temporary directory: every entry of
     * {@value #NAME}, and the {@link #LEFTOVER_PREFIXES} entries beside it, last modified before
     * this JVM started. Without it each crash leaves its downloads, results and spill files
     * behind, and a crash caused by a full disk leaves the disk full for the next start.
     *
     * <p>Everything older than this JVM belongs to a process that is gone only because one backend
     * instance runs at a time: a second process sharing the directory would lose its live work.
     * That is why only the application's start calls this ({@link QueryTempDirSweep}), never an
     * operator a test builds.
     */
    static void sweepAtStartup() {
        Swept swept = sweep(Path.of(System.getProperty("java.io.tmpdir")), startupCutoff());
        if (swept.entries() > 0) {
            log.info("Removed {} temporary entries ({} bytes) left by an earlier run",
                    swept.entries(), swept.bytes());
        }
    }

    /** When this JVM started: anything last modified before it was left by an earlier run. */
    static Instant startupCutoff() {
        return Instant.ofEpochMilli(ManagementFactory.getRuntimeMXBean().getStartTime());
    }

    /**
     * Deletes each leftover entry under {@code tmp} whose newest file was last modified before
     * {@code cutoff}. An entry still being written is newer than that, so it stays.
     */
    static Swept sweep(Path tmp, Instant cutoff) {
        int entries = 0;
        long bytes = 0;
        List<Path> candidates = new java.util.ArrayList<>();
        try (Stream<Path> work = Files.list(tmp.resolve(NAME))) {
            work.forEach(candidates::add);
        } catch (IOException e) {
            // No working directory yet: nothing was left in it.
        }
        try (Stream<Path> top = Files.list(tmp)) {
            top.filter(p -> LEFTOVER_PREFIXES.stream()
                    .anyMatch(prefix -> p.getFileName().toString().startsWith(prefix)))
                    .forEach(candidates::add);
        } catch (IOException e) {
            log.warn("Could not list {} for leftover temporary files: {}", tmp, e.getMessage());
        }
        for (Path entry : candidates) {
            try {
                long[] sizeAndNewest = sizeAndNewest(entry);
                if (Instant.ofEpochMilli(sizeAndNewest[1]).isBefore(cutoff)) {
                    delete(entry);
                    entries++;
                    bytes += sizeAndNewest[0];
                }
            } catch (IOException e) {
                log.warn("Could not remove leftover temporary entry {}: {}", entry, e.getMessage());
            }
        }
        return new Swept(entries, bytes);
    }

    /** Total bytes under {@code entry}, and the newest modification time in it, in milliseconds. */
    private static long[] sizeAndNewest(Path entry) throws IOException {
        long[] result = {0, 0};
        try (Stream<Path> tree = Files.walk(entry)) {
            for (Path p : (Iterable<Path>) tree::iterator) {
                BasicFileAttributes attrs = Files.readAttributes(p, BasicFileAttributes.class,
                        java.nio.file.LinkOption.NOFOLLOW_LINKS);
                if (attrs.isRegularFile()) {
                    result[0] += attrs.size();
                }
                result[1] = Math.max(result[1], attrs.lastModifiedTime().toMillis());
            }
        }
        return result;
    }

    private static void delete(Path entry) throws IOException {
        try (Stream<Path> tree = Files.walk(entry)) {
            for (Path p : (Iterable<Path>) tree.sorted(Comparator.reverseOrder())::iterator) {
                Files.deleteIfExists(p);
            }
        }
    }
}
