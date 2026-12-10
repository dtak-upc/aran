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
 * JPA entity for a project — counterpart of
 * {@code edu.upc.dtak.aran.core.domain.Project}.
 *
 * <p><strong>This is a tenant-owned entity</strong>, so it carries the
 * shared-schema tenant discriminator, and every finder {@code ProjectJpaRepository}
 * declares names {@code tenant_id} itself.
 *
 * <p>The name is a label and is not unique (V57): refusing a name in use told a member the
 * name of a project they cannot read. The id identifies a project; {@code ProjectHandles}
 * derives the name the JDBC, Iceberg and SDK doors call it by.
 */
@Entity
@Table(name = "project")
@Getter
@Setter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
@AllArgsConstructor
public class ProjectEntity implements TenantOwned {

    @Id
    @Column(nullable = false, updatable = false)
    private UUID id;

    @Column(name = "tenant_id", nullable = false, updatable = false)
    private UUID tenantId;

    @Column(nullable = false)
    private String name;

    @Column(nullable = false)
    private String description;

    @Column(name = "created_by", nullable = false, updatable = false)
    private UUID createdBy;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(nullable = false)
    private String color;

    @Column(nullable = false)
    private String privacy;

    @Column(nullable = false)
    private String status;

    @Column(nullable = false)
    private int progress;
}
