package edu.upc.dtak.aran.core.service;

import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.Supplier;
import org.jspecify.annotations.NullMarked;
import org.springframework.stereotype.Component;

/**
 * One lock per organisation around everything that moves its schema versions: a promote (guard,
 * graph write and row flip), a rollback, and the choice of a new draft's version number.
 *
 * <p>The active graph lives in Fuseki and the version rows in Postgres, and no transaction spans
 * the two. Two promotes that interleave can each replace the graph and then flip the rows in the
 * other order, so queries read one version while the versions page shows another, and two drafts
 * created together take the same number and one dies on the unique key. Holding this lock across
 * those steps makes them happen one at a time.
 *
 * <p>A lock inside the JVM is enough because Aran runs as one backend instance and a second one
 * refuses to start. It is reentrant: a rollback holds it while it creates its draft and promotes
 * it, and the versions page's promote holds it while it hands over to the run's promote.
 */
@Component
@NullMarked
public final class SchemaVersionLock {

    private final ConcurrentHashMap<String, ReentrantLock> locks = new ConcurrentHashMap<>();

    /** Runs {@code action} while holding the organisation's lock, waiting for it if need be. */
    public <T> T call(TenantContext tenant, Supplier<T> action) {
        ReentrantLock lock = locks.computeIfAbsent(tenant.value(), k -> new ReentrantLock());
        lock.lock();
        try {
            return action.get();
        } finally {
            lock.unlock();
        }
    }
}
