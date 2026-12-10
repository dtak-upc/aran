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
 * JPA entity for a saved worksheet — counterpart of
 * {@code edu.upc.dtak.aran.core.domain.worksheet.Worksheet} (V48).
 *
 * <p>{@code tabsJson} is opaque here: {@code WorksheetTabs} writes and reads it, and this entity
 * stores the string. A save is not an entity update but a compare-and-set query on
 * {@code version} ({@code WorksheetJpaRepository.compareAndSet}), so no {@code @Version} is
 * declared — Hibernate's own optimistic lock would compare against the version it loaded, not the
 * one the client edited.
 */
@Entity
@Table(name = "worksheet")
@Getter
@Setter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
@AllArgsConstructor
public class WorksheetEntity implements TenantOwned {

    @Id
    @Column(nullable = false, updatable = false)
    private UUID id;

    @Column(name = "tenant_id", nullable = false, updatable = false)
    private UUID tenantId;

    @Column(name = "project_id", nullable = false, updatable = false)
    private UUID projectId;

    @Column(name = "owner_id", nullable = false, updatable = false)
    private UUID ownerId;

    @Column(nullable = false)
    private String title;

    @Column(name = "tabs_json", nullable = false)
    private String tabsJson;

    @Column(nullable = false)
    private long version;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "updated_at", nullable = false)
    private Instant updatedAt;

    @Column(name = "updated_by")
    private UUID updatedBy;
}
