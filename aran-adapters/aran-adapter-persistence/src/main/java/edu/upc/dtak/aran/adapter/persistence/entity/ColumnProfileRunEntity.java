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
 * JPA entity for what a profiling run observed about one generation (V51) — counterpart of
 * {@code edu.upc.dtak.aran.core.domain.ProfileRun}.
 *
 * <p>Deliberately not a child collection of {@link DatasetEntity}: {@code JpaDatasetRepository.save}
 * clears and rebuilds the dataset's whole profile collection on every job that touches the row, and
 * a summary that rode along would be wiped or reverted by each of them.
 */
@Entity
@Table(
        name = "column_profile_run",
        // Mirrors V51, which owns the real definition (NULLS NOT DISTINCT has no JPA spelling).
        uniqueConstraints = @UniqueConstraint(
                name = "uq_column_profile_run_generation",
                columnNames = {"dataset_id", "subject", "class_iri"}))
@Getter
@Setter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
@AllArgsConstructor
public class ColumnProfileRunEntity implements TenantOwned {

    @Id
    @Column(nullable = false, updatable = false)
    private UUID id;

    @Column(name = "tenant_id", nullable = false, updatable = false)
    private UUID tenantId;

    @Column(name = "dataset_id", nullable = false, updatable = false)
    private UUID datasetId;

    @Column(name = "subject", nullable = false, updatable = false, length = 24)
    private String subject;

    @Column(name = "class_iri", updatable = false, length = 512)
    private String classIri;

    @Column(name = "row_count", nullable = false)
    private long rowCount;

    @Column(name = "elapsed_ms", nullable = false)
    private long elapsedMs;

    @Column(name = "profiled_at", nullable = false)
    private Instant profiledAt;

    @Column(name = "excluded_json", nullable = false)
    private String excludedJson;

    @Column(name = "errors_json", nullable = false)
    private String errorsJson;
}
