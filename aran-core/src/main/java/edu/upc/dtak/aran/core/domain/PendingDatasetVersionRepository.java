package edu.upc.dtak.aran.core.domain;

import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;

/** Persistence port for {@link PendingDatasetVersion} (V50). Tenant-scoped like every port. */
@NullMarked
public interface PendingDatasetVersionRepository {

    Optional<PendingDatasetVersion> find(TenantContext tenant, UUID datasetId);

    /** The held versions among these datasets, for a list that marks which ones wait on review. */
    List<PendingDatasetVersion> findAll(TenantContext tenant, Collection<UUID> datasetIds);

    /** Insert, or replace the one the dataset already holds. */
    void save(TenantContext tenant, PendingDatasetVersion version);

    void delete(TenantContext tenant, UUID datasetId);

    /**
     * Delete the held version only when it is the one with this snapshot id — the release an apply
     * makes for the bytes it just applied, so a different version held meanwhile is never lost
     * with it. One conditional statement, not a read then a delete.
     *
     * @return whether a row was deleted
     */
    boolean deleteIfSnapshot(TenantContext tenant, UUID datasetId, String snapshotId);
}
