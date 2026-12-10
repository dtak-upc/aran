package edu.upc.dtak.aran.adapter.persistence.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;
import java.time.Instant;
import java.util.UUID;
import lombok.AccessLevel;
import lombok.AllArgsConstructor;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

/**
 * JPA entity for a project's integration model — counterpart of
 * {@code edu.upc.dtak.aran.core.domain.IntegrationModel}. One row per
 * {@code (tenant, project)} (V16 unique constraint).
 */
@Entity
@Table(name = "integration_model",
        uniqueConstraints = @UniqueConstraint(
                name = "uq_integration_model_tenant_project",
                columnNames = {"tenant_id", "project_id"}))
@Getter
@Setter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
@AllArgsConstructor
public class IntegrationModelEntity implements TenantOwned {

    @Id
    @Column(nullable = false, updatable = false)
    private UUID id;

    @Column(name = "tenant_id", nullable = false, updatable = false)
    private UUID tenantId;

    @Column(name = "project_id", nullable = false, updatable = false)
    private UUID projectId;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "updated_at", nullable = false)
    private Instant updatedAt;

    /** The run whose draft is the current active graph; null until the first promotion. */
    @Column(name = "active_integration_run_id")
    private UUID activeIntegrationRunId;

    /**
     * Set when integrated material is edited under an incremental baseline. Written only by the
     * repository's update statements, never by saving this entity: an entity loaded before an
     * edit and saved after it would put the old value back.
     */
    @Column(name = "rebuild_required", nullable = false, updatable = false)
    private boolean rebuildRequired;

    /** How many edits could have marked the model; same write rule as {@code rebuildRequired}. */
    @Column(name = "rebuild_seq", nullable = false, updatable = false)
    private long rebuildSeq;
}
