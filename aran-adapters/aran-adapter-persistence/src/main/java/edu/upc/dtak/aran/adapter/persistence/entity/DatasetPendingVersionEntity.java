package edu.upc.dtak.aran.adapter.persistence.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.UUID;
import lombok.AccessLevel;
import lombok.AllArgsConstructor;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

/**
 * JPA entity for a held new version of an upload (V50) — counterpart of
 * {@code edu.upc.dtak.aran.core.domain.PendingDatasetVersion}. Keyed by the dataset: one row each.
 */
@Entity
@Table(name = "dataset_pending_version")
@Getter
@Setter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
@AllArgsConstructor
public class DatasetPendingVersionEntity implements TenantOwned {

    @Id
    @Column(name = "dataset_id", nullable = false, updatable = false)
    private UUID datasetId;

    @Column(name = "tenant_id", nullable = false, updatable = false)
    private UUID tenantId;

    @Column(name = "snapshot_id", nullable = false)
    private String snapshotId;

    @Column(name = "filename", length = 512)
    private String filename;

    @Column(name = "uploaded_at", nullable = false)
    private Instant uploadedAt;

    @Column(name = "uploaded_by")
    private UUID uploadedBy;
}
