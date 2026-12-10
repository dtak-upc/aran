package edu.upc.dtak.aran.core.tenant;

import java.util.UUID;
import org.jspecify.annotations.NullMarked;

/**
 * Identifies the tenant a unit of work belongs to.
 *
 * <p>Aran uses a <strong>shared schema with a discriminator column</strong>.
 * Every tenant-owned row carries this id, and every query must filter by it:
 * the persistence adapters name it in each query's own predicate, and that
 * predicate is the boundary. This record is the in-memory representation of that
 * discriminator.
 *
 * @param value the tenant identifier; stable, never blank
 */
@NullMarked
public record TenantContext(String value) {

    public TenantContext {
        if (value == null || value.isBlank()) {
            throw new IllegalArgumentException("tenant id must not be blank");
        }
    }

    public static TenantContext of(UUID tenantId) {
        return new TenantContext(tenantId.toString());
    }

    /** @throws IllegalArgumentException when the value is not a UUID, as {@link UUID#fromString} does */
    public UUID uuid() {
        return UUID.fromString(value);
    }
}
