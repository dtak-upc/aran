package edu.upc.dtak.aran.operators.queryengine;

import org.jspecify.annotations.NullMarked;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * The cache entries one query is reading, held until the query ends. A query binds a cached file
 * into a view while it prepares and reads it while it runs; another query's fill can push the
 * cache over its budget in between, and eviction would then delete the file under the first
 * query. While a file is leased here, {@link TenantFileLru} does not evict it.
 *
 * <p>Owned by the query's {@link QueryWorkspace}, which releases it on close, after the query's
 * connection is closed.
 */
@NullMarked
final class CacheLeases implements AutoCloseable {

    private record Lease(TenantFileLru lru, String key) {
    }

    private final Set<Lease> held = new LinkedHashSet<>();
    private boolean closed;

    /**
     * Records the lease. False when this query already holds {@code key}, so the cache counts it
     * once, or when the query has already ended and nothing will release it.
     */
    synchronized boolean add(TenantFileLru lru, String key) {
        return !closed && held.add(new Lease(lru, key));
    }

    /** Releases every lease; the caches then evict what they had to keep. */
    @Override
    public void close() {
        List<Lease> released;
        synchronized (this) {
            closed = true;
            released = new ArrayList<>(held);
            held.clear();
        }
        for (Lease lease : released) {
            lease.lru().release(lease.key());
        }
        released.stream().map(Lease::lru).distinct().forEach(TenantFileLru::evictIfNeeded);
    }
}
