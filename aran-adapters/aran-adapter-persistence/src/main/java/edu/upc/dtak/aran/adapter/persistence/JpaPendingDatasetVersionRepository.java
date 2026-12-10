package edu.upc.dtak.aran.adapter.persistence;

import edu.upc.dtak.aran.adapter.persistence.entity.DatasetPendingVersionEntity;
import edu.upc.dtak.aran.adapter.persistence.jpa.JpaRepositories.DatasetPendingVersionJpaRepository;
import edu.upc.dtak.aran.core.domain.PendingDatasetVersion;
import edu.upc.dtak.aran.core.domain.PendingDatasetVersionRepository;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/**
 * JPA-backed {@link PendingDatasetVersionRepository} (V50).
 *
 * <p>Tenant scoping is explicit in every query, like {@code JpaConnectionCheckRepository}.
 */
@Component
@NullMarked
class JpaPendingDatasetVersionRepository implements PendingDatasetVersionRepository {

    private final DatasetPendingVersionJpaRepository jpa;

    JpaPendingDatasetVersionRepository(DatasetPendingVersionJpaRepository jpa) {
        this.jpa = jpa;
    }

    @Override
    public Optional<PendingDatasetVersion> find(TenantContext tenant, UUID datasetId) {
        return jpa.findByDatasetIdAndTenantId(datasetId, tenant.uuid()).map(JpaPendingDatasetVersionRepository::toDomain);
    }

    @Override
    public List<PendingDatasetVersion> findAll(TenantContext tenant, Collection<UUID> datasetIds) {
        if (datasetIds.isEmpty()) {
            return List.of();
        }
        return jpa.findAllByTenantIdAndDatasetIdIn(tenant.uuid(), datasetIds).stream()
                .map(JpaPendingDatasetVersionRepository::toDomain)
                .toList();
    }

    @Override
    @Transactional
    public void save(TenantContext tenant, PendingDatasetVersion version) {
        UUID tenantId = tenant.uuid();
        if (!tenantId.equals(version.tenantId())) {
            throw new IllegalArgumentException(
                    "pending version belongs to tenant " + version.tenantId() + ", not " + tenantId);
        }
        // A dataset id another tenant already holds a row for must not be overwritten by a merge
        // keyed on the primary key alone.
        jpa.findById(version.datasetId())
                .filter(existing -> !existing.getTenantId().equals(tenantId))
                .ifPresent(existing -> {
                    throw new IllegalArgumentException("dataset " + version.datasetId() + " is not this tenant's");
                });
        jpa.save(new DatasetPendingVersionEntity(version.datasetId(), tenantId, version.snapshotId(),
                version.filename(), version.uploadedAt(), version.uploadedBy()));
    }

    @Override
    @Transactional
    public void delete(TenantContext tenant, UUID datasetId) {
        jpa.findByDatasetIdAndTenantId(datasetId, tenant.uuid()).ifPresent(jpa::delete);
    }

    @Override
    @Transactional
    public boolean deleteIfSnapshot(TenantContext tenant, UUID datasetId, String snapshotId) {
        return jpa.deleteHeld(datasetId, tenant.uuid(), snapshotId) > 0;
    }

    private static PendingDatasetVersion toDomain(DatasetPendingVersionEntity e) {
        return new PendingDatasetVersion(e.getDatasetId(), e.getTenantId(), e.getSnapshotId(),
                e.getFilename(), e.getUploadedAt(), e.getUploadedBy());
    }
}
