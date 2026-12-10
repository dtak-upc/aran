package edu.upc.dtak.aran.adapter.persistence;

import edu.upc.dtak.aran.core.domain.SnapshotReferenceRepository;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import jakarta.persistence.EntityManager;
import jakarta.persistence.PersistenceContext;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

/**
 * {@link SnapshotReferenceRepository} over JPA.
 *
 * <p>One native UNION rather than one JPQL query per table, because the union is the point: the
 * caller wants "is this snapshot reachable at all", and separate answers would have to be merged
 * by a caller that could forget a source.
 *
 * <p>The sources, and why each counts:
 * <ul>
 *   <li>{@code dataset.snapshot_id} — the bytes a registered dataset is made of.</li>
 *   <li>{@code data_product.snapshot_id} — the materialized parquet a READY product serves.</li>
 *   <li>{@code dataset_schema_fingerprint.snapshot_id} — the snapshot drift detection measured.
 *       This one is arguably only a record of what was fingerprinted rather than a live claim on
 *       the bytes, and it is counted anyway: see the port for why the conservative direction is
 *       the only safe one here.</li>
 *   <li>{@code dataset_pending_version.snapshot_id} — an uploaded file held for review. Nothing
 *       else names it until someone applies it; left out, a file a person has yet to decide
 *       about was counted as reclaimable.</li>
 * </ul>
 *
 * <p>Tenant scoping is explicit in each branch of the union. {@code dataset} is scoped through the
 * join to its {@code data_repository}'s {@code tenant_id}; it has a {@code tenant_id} of its own
 * (V7), but nothing constrains the two to agree, so the join is kept as the check. A mistake here
 * leaks another tenant's ids into a decision about what may be deleted.
 */
@Repository
@NullMarked
public class JpaSnapshotReferenceRepository implements SnapshotReferenceRepository {

    @PersistenceContext
    private EntityManager entityManager;

    @Override
    @Transactional(readOnly = true)
    @SuppressWarnings("unchecked")
    public Set<String> referencedSnapshotIds(TenantContext tenant) {
        UUID tenantId = tenant.uuid();

        List<String> rows = entityManager.createNativeQuery("""
                SELECT d.snapshot_id
                  FROM dataset d
                  JOIN data_repository r ON r.id = d.repository_id
                 WHERE r.tenant_id = :tenantId AND d.snapshot_id IS NOT NULL
                UNION
                SELECT dp.snapshot_id
                  FROM data_product dp
                 WHERE dp.tenant_id = :tenantId AND dp.snapshot_id IS NOT NULL
                UNION
                SELECT f.snapshot_id
                  FROM dataset_schema_fingerprint f
                 WHERE f.tenant_id = :tenantId AND f.snapshot_id IS NOT NULL
                UNION
                SELECT p.snapshot_id
                  FROM dataset_pending_version p
                 WHERE p.tenant_id = :tenantId
                """)
                .setParameter("tenantId", tenantId)
                .getResultList();

        return new HashSet<>(rows);
    }
}
