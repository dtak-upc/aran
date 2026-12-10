package edu.upc.dtak.aran.adapter.persistence.entity;

import java.util.UUID;

/**
 * An entity whose row belongs to one tenant through a {@code tenant_id} column of its own.
 *
 * <p>{@code TenantMismatchTripwire} checks a write against it (and a load, when the tenant id is
 * the row's key), and {@code TenantScopedFinderTest} requires every query on it to name the
 * tenant — and fails on an entity with a {@code tenantId} field that does not implement this, so
 * the contract cannot be skipped by forgetting it.
 */
public interface TenantOwned {

    UUID getTenantId();
}
