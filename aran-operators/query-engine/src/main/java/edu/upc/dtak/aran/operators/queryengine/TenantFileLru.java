package edu.upc.dtak.aran.operators.queryengine;

import edu.upc.dtak.aran.core.util.Sha256;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.Supplier;
import java.util.regex.Pattern;

/**
 * The file bookkeeping {@link SnapshotCache} and {@link WrapperOutputCache} share: one directory
 * per tenant under a root, an access-ordered LRU by total bytes with a {@code max-bytes / 4}
 * per-entry ceiling, the hit and miss counters, and a per-key lock so N concurrent misses cause one
 * fill. Each cache keeps its own keys, its own fill and its own idea of when a miss counts; this
 * class owns no fill: {@link #withFillLock} only serialises the one each cache passes it.
 *
 * <p>A key is the entry's path relative to the root, {@code <tenant directory>/<entry>}, so eviction
 * and adoption find the file where it lives: {@code <root>/<key>.parquet}.
 */
@NullMarked
final class TenantFileLru {

    private static final Logger log = LoggerFactory.getLogger(TenantFileLru.class);
    private static final Pattern HEX_64 = Pattern.compile("[0-9a-f]{64}");

    private final @Nullable Path root;
    private final long maxBytes;
    private final long maxEntryBytes;
    /** The cache's name in log lines: {@code snapshot}, {@code wrapper-output}. */
    private final String what;

    /**
     * Access-ordered, so the eldest entry is the least recently <em>used</em> rather than the
     * least recently added. Guarded by {@code indexLock}; the per-key fill locks below serialise
     * fills, this one only protects the bookkeeping.
     */
    private final LinkedHashMap<String, Long> sizesByKey = new LinkedHashMap<>(16, 0.75f, true);
    /** Queries reading each entry ({@link CacheLeases}); a leased entry is never evicted. */
    private final Map<String, Integer> leaseCounts = new HashMap<>();
    private final Object indexLock = new Object();
    private long totalBytes;
    private long hits;
    private long misses;

    private final ConcurrentHashMap<String, ReentrantLock> fillLocks = new ConcurrentHashMap<>();

    /**
     * @param root null when the cache is off; otherwise whatever a previous process left there is
     *             adopted, so a restart is not a cold cache
     */
    TenantFileLru(@Nullable Path root, long maxBytes, String what) {
        this.root = root;
        this.maxBytes = maxBytes;
        this.maxEntryBytes = maxBytes / 4;
        this.what = what;
        if (root != null) {
            adoptTenantDirectories(root);
            evictIfNeeded();
        }
    }

    @Nullable Path root() {
        return root;
    }

    long maxEntryBytes() {
        return maxEntryBytes;
    }

    /**
     * Walks the per-tenant root, recording each {@code <tenant>/<entry>.parquet} under its
     * relative key, and deleting a cache file left flat in the root by the layout before tenant
     * directories: its key never names a tenant directory, so nothing could ever be served it.
     */
    private void adoptTenantDirectories(Path dir) {
        try (var children = Files.list(dir)) {
            for (Path child : children.toList()) {
                String name = child.getFileName().toString();
                if (Files.isDirectory(child) && HEX_64.matcher(name).matches()) {
                    try (var entries = Files.list(child)) {
                        for (Path entry : entries.toList()) {
                            String file = entry.getFileName().toString();
                            if (!file.endsWith(".parquet")) {
                                continue;
                            }
                            try {
                                record(name + "/" + stem(file), Files.size(entry));
                            } catch (IOException ignore) {
                                // Unreadable leftover; it will simply never be hit.
                            }
                        }
                    }
                } else if (name.endsWith(".parquet") && HEX_64.matcher(stem(name)).matches()) {
                    deleteQuietly(child);
                }
            }
        } catch (IOException e) {
            log.warn("Could not scan the {} cache directory", what, e);
        }
    }

    static String stem(String parquetFileName) {
        return parquetFileName.substring(0, parquetFileName.length() - ".parquet".length());
    }

    /**
     * The name of a tenant's subdirectory: hashed, like every entry name, so nothing a request
     * carries reaches a path. Both caches lay their files out this way, and a query's allowlist
     * names both.
     */
    static String tenantDirectory(UUID tenantId) {
        return Sha256.hex("tenant:" + tenantId);
    }

    /**
     * This tenant's cache directory, created if needed. Empty when caching is off or the directory
     * cannot be created.
     */
    Optional<Path> tenantRoot(UUID tenantId) {
        Path dir = root;
        if (dir == null) {
            return Optional.empty();
        }
        Path tenantDir = dir.resolve(tenantDirectory(tenantId));
        try {
            Files.createDirectories(tenantDir);
            return Optional.of(tenantDir);
        } catch (IOException e) {
            log.warn("{} cache tenant directory {} could not be created",
                    Character.toUpperCase(what.charAt(0)) + what.substring(1), tenantDir, e);
            return Optional.empty();
        }
    }

    /** A hit on {@code key}: the access-order touch that is the LRU update, and the counter. */
    void touchHit(String key) {
        synchronized (indexLock) {
            sizesByKey.get(key);
            hits++;
        }
    }

    /**
     * A hit on {@code key} for a query holding {@code leases}: the touch, the counter and the
     * lease in one step, so eviction cannot come between them. False when {@code key} has been
     * evicted since its file was seen, which the caller treats as a miss.
     */
    boolean touchHit(String key, CacheLeases leases) {
        synchronized (indexLock) {
            if (sizesByKey.get(key) == null) {
                return false;
            }
            hits++;
            leaseLocked(key, leases);
            return true;
        }
    }

    /** As {@link #record(String, long)}, leased to the query that filled it. */
    void record(String key, long size, CacheLeases leases) {
        synchronized (indexLock) {
            record(key, size);
            leaseLocked(key, leases);
        }
    }

    private void leaseLocked(String key, CacheLeases leases) {
        if (leases.add(this, key)) {
            leaseCounts.merge(key, 1, Integer::sum);
        }
    }

    /** One query has stopped reading {@code key}. {@link CacheLeases#close} then evicts. */
    void release(String key) {
        synchronized (indexLock) {
            leaseCounts.computeIfPresent(key, (k, n) -> n > 1 ? n - 1 : null);
        }
    }

    void countMiss() {
        synchronized (indexLock) {
            misses++;
        }
    }

    /**
     * Runs {@code fill} holding {@code key}'s lock, so concurrent callers for one key queue behind
     * one fill, and drops the lock from the map once nobody is waiting on it.
     */
    <T> T withFillLock(String key, Supplier<T> fill) {
        ReentrantLock lock = fillLocks.computeIfAbsent(key, k -> new ReentrantLock());
        lock.lock();
        try {
            return fill.get();
        } finally {
            lock.unlock();
            if (!lock.hasQueuedThreads()) {
                fillLocks.remove(key, lock);
            }
        }
    }

    void record(String key, long size) {
        synchronized (indexLock) {
            Long previous = sizesByKey.put(key, size);
            totalBytes += size - (previous == null ? 0L : previous);
        }
    }

    /**
     * Drop least-recently-used entries until the total is back inside the budget. Each victim
     * leaves the index under the lock and its file is deleted after the lock is released, so a
     * slow delete never holds up another query's lookup.
     */
    void evictIfNeeded() {
        Path dir = root;
        if (dir == null) {
            return;
        }
        while (true) {
            String victim = null;
            synchronized (indexLock) {
                if (totalBytes <= maxBytes || sizesByKey.isEmpty()) {
                    return;
                }
                // Eldest by access order that no running query is reading: deleting a leased
                // file would fail that query's read of a view bound to it.
                for (String key : sizesByKey.keySet()) {
                    if (!leaseCounts.containsKey(key)) {
                        victim = key;
                        break;
                    }
                }
                if (victim == null) {
                    log.debug("{} cache is {} bytes over its budget, and every entry is in use;"
                            + " eviction waits for a query to end", what, totalBytes - maxBytes);
                    return;
                }
                Long size = sizesByKey.remove(victim);
                totalBytes -= size == null ? 0L : size;
            }
            try {
                Files.deleteIfExists(dir.resolve(victim + ".parquet"));
            } catch (IOException e) {
                // A leftover costs disk, never correctness.
                log.debug("Could not evict cached {} entry {}", what, victim, e);
            }
        }
    }

    Map<String, Long> stats() {
        synchronized (indexLock) {
            return Map.of("hits", hits, "misses", misses,
                    "entries", (long) sizesByKey.size(), "bytes", totalBytes,
                    "leased", (long) leaseCounts.size());
        }
    }

    static void deleteQuietly(@Nullable Path p) {
        if (p == null) {
            return;
        }
        try {
            Files.deleteIfExists(p);
        } catch (IOException ignore) {
            // Best effort: a leftover costs disk, never correctness.
        }
    }
}
