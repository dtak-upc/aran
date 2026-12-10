package edu.upc.dtak.aran.core.domain;

import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.List;
import org.jspecify.annotations.NullMarked;

/**
 * Persistence <em>port</em> for {@link AuditEvent}.
 *
 * <p>Append-only by contract: there is no {@code update} or {@code delete}.
 * Implementations must reject attempts to mutate existing rows at the
 * database level (revoking UPDATE/DELETE on the table is the cleanest move,
 * but a CHECK or trigger works too).
 *
 * <p>Tenant-scoped: every write carries its tenant, and every read names
 * {@code tenant_id} in its own predicate, in native SQL where it reads a JSONB
 * metadata key.
 */
@NullMarked
public interface AuditPort {

    /**
     * Append an audit event. Must be called from inside the same transaction
     * as the action it audits.
     */
    AuditEvent record(TenantContext tenant, AuditEvent event);

    /**
     * Recent audit events for a tenant, newest first. Capped to {@code limit}
     * entries; callers paginating beyond that should add their own pagination
     * port when the need arises.
     */
    List<AuditEvent> recent(TenantContext tenant, int limit);

    /**
     * Whether this tenant has recorded {@code action} with {@code metadataKey} equal to
     * {@code metadataValue} — "has this organization ever removed that user?". Tenant-scoped like
     * every read here: another tenant's lines never answer it.
     */
    boolean exists(TenantContext tenant, String action, String metadataKey, String metadataValue);

    /**
     * One page of the tenant's log under {@code search}, newest first — the Activity page's read
     * (UI audit J7-F9): filtered by project scope, action, actor and time, and paged backwards by
     * keyset. Tenant-scoped like every read here.
     */
    List<AuditEvent> search(TenantContext tenant, AuditSearch search);
}
