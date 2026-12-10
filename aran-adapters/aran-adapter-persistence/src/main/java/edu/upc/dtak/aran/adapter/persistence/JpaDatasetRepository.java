package edu.upc.dtak.aran.adapter.persistence;

import edu.upc.dtak.aran.adapter.persistence.entity.ColumnProfileEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.ColumnProfileRunEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.DatasetEntity;
import edu.upc.dtak.aran.adapter.persistence.jpa.JpaRepositories.ColumnProfileRunJpaRepository;
import edu.upc.dtak.aran.adapter.persistence.jpa.JpaRepositories.DatasetJpaRepository;
import edu.upc.dtak.aran.adapter.persistence.mapper.EntityMapper;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.ProfileRun;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/**
 * JPA-backed implementation of the core {@link DatasetRepository} port.
 *
 * <p>Every query here names {@code tenant_id} in its own predicate, by-id
 * ({@code CrossTenantByIdIT}) and list alike ({@code CrossTenantListWithoutTransactionIT}).
 */
@Component
@NullMarked
class JpaDatasetRepository implements DatasetRepository {

    private final DatasetJpaRepository repositoryJpa;
    private final ColumnProfileRunJpaRepository runsJpa;

    JpaDatasetRepository(DatasetJpaRepository repositoryJpa, ColumnProfileRunJpaRepository runsJpa) {
        this.repositoryJpa = repositoryJpa;
        this.runsJpa = runsJpa;
    }

    /** Runs at startup with no tenant bound; see the port's javadoc. Its own transaction, as {@code failOrphaned}'s. */
    @Override
    @Transactional
    public int failPendingBootstraps() {
        return repositoryJpa.failPending();
    }

    @Override
    public List<Dataset> findAllByRepository(TenantContext tenant, UUID repositoryId) {
        return repositoryJpa
                .findAllByRepositoryIdAndTenantId(repositoryId, tenant.uuid())
                .stream()
                .map(EntityMapper::toDomain)
                .toList();
    }

    /** One {@code IN} query; an empty list asks nothing (some databases refuse {@code IN ()}). */
    @Override
    public List<Dataset> findAllByRepositories(TenantContext tenant, Collection<UUID> repositoryIds) {
        if (repositoryIds.isEmpty()) {
            return List.of();
        }
        return repositoryJpa
                .findAllByRepositoryIdInAndTenantId(repositoryIds, tenant.uuid())
                .stream()
                .map(EntityMapper::toDomain)
                .toList();
    }

    @Override
    public Optional<Dataset> findById(TenantContext tenant, UUID datasetId) {
        return repositoryJpa.findByIdAndTenantId(datasetId, tenant.uuid())
                .map(EntityMapper::toDomain);
    }

    /**
     * Replace a dataset's row and its whole column-profile collection.
     *
     * <p><b>The flush between the clear and the re-add is the fix for V40/V44, not tidiness.</b>
     * Hibernate orders a collection's re-INSERTs BEFORE its orphan-removal DELETEs within one
     * flush, so clearing the profiles and adding a fresh generation under the same natural key
     * — which every re-profile and every re-harvest does, with a new row id each time — asks the
     * database to insert a duplicate before the original is gone. Live that surfaced as {@code
     * duplicate key value violates unique constraint}: every compile after the first silently kept
     * the first pass's numbers (V40), and enrolling a second table of a relational repository
     * answered HTTP 500 (V44). Flushing the empty collection first turns the sequence into
     * DELETE-then-INSERT, which is what the code always meant.
     *
     * <p>{@code @Transactional} keeps both halves atomic for callers that have no transaction of
     * their own — {@code ProfilingOperator} persists from a job worker thread, and without it the
     * intermediate flush would commit a dataset with no profiles at all if the re-add then failed.
     * Callers that already have one (every {@code DatasetService} method) simply join it.
     */
    @Override
    @Transactional
    public Dataset save(TenantContext tenant, Dataset dataset) {
        // One transaction for the whole find → clear → flush → re-add sequence (V40,
        // audit PROFILING-1). Callers that already run in a transaction join it; callers that
        // don't — the operator invoke path has none — previously executed each repository call
        // in its OWN transaction over a DETACHED entity, where the mid-method flush turns into
        // a merge that deletes the old rows and the follow-up save's merge then fails with
        // ObjectRetrievalFailureException. Managed-entity semantics need a single transaction.
        UUID tenantId = tenant.uuid();
        Optional<DatasetEntity> existingOpt = repositoryJpa.findByIdAndTenantId(dataset.id(), tenantId);
        if (existingOpt.isPresent()) {
            DatasetEntity existing = existingOpt.get();
            existing.setName(dataset.name());
            existing.setDescription(dataset.description());
            if (!java.util.Objects.equals(existing.getSnapshotId(), dataset.snapshotId())) {
                // A new copy (or none): its age starts now (V49, UI Tier C1).
                existing.setSnapshotAt(dataset.snapshotId() == null ? null : java.time.Instant.now());
            }
            existing.setSnapshotId(dataset.snapshotId());
            existing.setGraphJson(dataset.graphJson());
            existing.setBootstrapStatus(dataset.bootstrapStatus());

            // Clear and rebuild columns to let Hibernate execute orphan removal cleanly.
            // The flush between clear and re-add is required (V40, audit
            // PROFILING-1): Hibernate orders a flush's INSERTs before its orphan-removal
            // DELETEs, so re-writing a profile row with the same (dataset, subject, class_iri,
            // column_name) identity — every re-profile does exactly that — collided with
            // uq_column_profile_identity while the old row was still on its way out. Flushing
            // the deletes first makes replace-a-generation actually a replace.
            existing.getColumns().clear();
            repositoryJpa.saveAndFlush(existing);
            if (dataset.columns() != null) {
                List<ColumnProfileEntity> newCols = dataset.columns().stream()
                        .map(cp -> EntityMapper.toEntity(cp, existing, tenantId))
                        .toList();
                existing.getColumns().addAll(newCols);
            }
            return EntityMapper.toDomain(repositoryJpa.save(existing));
        } else {
            DatasetEntity created = EntityMapper.toEntity(dataset, tenantId);
            if (dataset.snapshotId() != null) {
                created.setSnapshotAt(java.time.Instant.now());
            }
            return EntityMapper.toDomain(repositoryJpa.save(created));
        }
    }

    /**
     * One row per {@code (dataset, subject, classIri)}: found and overwritten, never accumulated. The
     * dataset is resolved in the tenant first — {@code dataset_id} is a foreign key, and a run for a
     * dataset the tenant does not own must not be written under that tenant's id.
     */
    @Override
    @Transactional
    public void saveProfileRun(TenantContext tenant, ProfileRun run) {
        UUID tenantId = tenant.uuid();
        if (repositoryJpa.findByIdAndTenantId(run.datasetId(), tenantId).isEmpty()) {
            return;
        }
        ColumnProfileRunEntity row = runsJpa
                .findGeneration(run.datasetId(), tenantId, run.subject(), run.classIri())
                .orElseGet(() -> new ColumnProfileRunEntity(UUID.randomUUID(), tenantId, run.datasetId(),
                        run.subject(), run.classIri(), 0, 0, run.profiledAt(), "[]", "[]"));
        row.setRowCount(run.rowCount());
        row.setElapsedMs(run.elapsedMillis());
        row.setProfiledAt(run.profiledAt());
        row.setExcludedJson(ProfileRunJson.write(run.excluded()));
        row.setErrorsJson(ProfileRunJson.write(run.errors()));
        runsJpa.save(row);
    }

    @Override
    @Transactional(readOnly = true)
    public List<ProfileRun> findProfileRuns(TenantContext tenant, UUID datasetId) {
        return runsJpa.findAllByDatasetIdAndTenantId(datasetId, tenant.uuid()).stream()
                .map(r -> new ProfileRun(r.getDatasetId(), r.getSubject(), r.getClassIri(), r.getRowCount(),
                        r.getElapsedMs(), r.getProfiledAt(),
                        ProfileRunJson.read(r.getExcludedJson()), ProfileRunJson.read(r.getErrorsJson())))
                .toList();
    }

    /** One column, so a concurrent job's {@link #save} of the row neither loses nor reverts it. */
    @Override
    @Transactional
    public Optional<Dataset> relabel(TenantContext tenant, UUID datasetId, @Nullable String label) {
        return repositoryJpa.findByIdAndTenantId(datasetId, tenant.uuid())
                .map(entity -> {
                    entity.setDisplayLabel(label);
                    return EntityMapper.toDomain(repositoryJpa.save(entity));
                });
    }

    @Override
    @Transactional
    public void restoreSnapshotTime(TenantContext tenant, UUID datasetId, java.time.Instant takenAt) {
        repositoryJpa.findByIdAndTenantId(datasetId, tenant.uuid()).ifPresent(entity -> {
            entity.setSnapshotAt(takenAt);
            repositoryJpa.save(entity);
        });
    }

    @Override
    public java.util.Map<UUID, java.time.Instant> snapshotTimes(TenantContext tenant, Collection<UUID> datasetIds) {
        if (datasetIds.isEmpty()) {
            return java.util.Map.of();
        }
        java.util.Map<UUID, java.time.Instant> out = new java.util.HashMap<>();
        for (Object[] row : repositoryJpa.findSnapshotTimes(datasetIds, tenant.uuid())) {
            if (row[1] != null) {
                out.put((UUID) row[0], (java.time.Instant) row[1]);
            }
        }
        return out;
    }

    @Override
    public void delete(TenantContext tenant, UUID datasetId) {
        // Resolve inside the tenant first: deleteById(id) would happily delete
        // another tenant's dataset.
        repositoryJpa.findByIdAndTenantId(datasetId, tenant.uuid())
                .ifPresent(repositoryJpa::delete);
    }
}
