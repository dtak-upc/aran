package edu.upc.dtak.aran.core.domain;

import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

/**
 * Persistence port for retrieving, saving, and deleting {@link Dataset}s.
 *
 * <p>Strictly tenant-scoped: every database access signature threads an
 * explicit {@link TenantContext} to enforce vertical tenant boundary isolation.
 */
@NullMarked
public interface DatasetRepository {

    List<Dataset> findAllByRepository(TenantContext tenant, UUID repositoryId);

    /**
     * Every dataset of the given repositories (UI audit J8-F2: one request for the workspace's
     * dataset list instead of one per repository). The default walks {@link #findAllByRepository};
     * the persistence adapter answers with one query.
     */
    default List<Dataset> findAllByRepositories(TenantContext tenant, Collection<UUID> repositoryIds) {
        return repositoryIds.stream()
                .flatMap(repositoryId -> findAllByRepository(tenant, repositoryId).stream())
                .toList();
    }

    Optional<Dataset> findById(TenantContext tenant, UUID datasetId);

    /**
     * When each dataset's current lake copy was attached (V49, UI Tier C1) — the age of what a
     * query reads from it. A dataset with no copy, or whose copy predates the record, is absent:
     * unknown, never a guess. The default knows none; the persistence adapter reads the column.
     */
    default java.util.Map<UUID, java.time.Instant> snapshotTimes(TenantContext tenant, Collection<UUID> datasetIds) {
        return java.util.Map.of();
    }

    /**
     * Put back when a re-attached copy was taken. {@link #save} stamps a changed snapshot as taken
     * now, which is right for new bytes and wrong for a previous copy put back after a failed
     * attempt: its age would read as fresh. A dataset the tenant does not have is a no-op; the
     * default records nothing.
     */
    default void restoreSnapshotTime(TenantContext tenant, UUID datasetId, java.time.Instant takenAt) {
    }

    /**
     * Record what a profiling run observed about one generation ({@link ProfileRun}), replacing
     * the previous run of the same {@code (dataset, subject, classIri)}. A dataset the tenant does
     * not have is a no-op. The default records nothing; the persistence adapter writes the table.
     */
    default void saveProfileRun(TenantContext tenant, ProfileRun run) {
    }

    /** The runs recorded for a dataset, one per generation that has one; empty when none. */
    default List<ProfileRun> findProfileRuns(TenantContext tenant, UUID datasetId) {
        return List.of();
    }

    /**
     * Persist (insert or update) a dataset.
     *
     * <p>Writes {@link Dataset#displayLabel()} only when it inserts the row. An update keeps the
     * stored label whatever the record carries: every job that saves a copy of a row it read
     * earlier would otherwise put back the label it read (see {@link Dataset}). {@link #relabel}
     * changes it.
     */
    Dataset save(TenantContext tenant, Dataset dataset);

    /**
     * Set or clear a dataset's display label (UI-OD8), touching nothing else on the row.
     *
     * @param label already normalised ({@link Dataset#normalizeLabel}); null clears it
     * @return the dataset as stored, or empty when the tenant has no such dataset
     */
    Optional<Dataset> relabel(TenantContext tenant, UUID datasetId, @Nullable String label);

    void delete(TenantContext tenant, UUID datasetId);

    /**
     * Fail every dataset left {@link DatasetStatus#PENDING}, in <em>every</em> tenant — the
     * startup sweep's dataset half, deliberately not tenant-scoped for the reason
     * {@code JobRepository.failOrphaned} gives. Only a bootstrap or import job moves a dataset out
     * of PENDING, and at startup none is alive. Rows in any other status are left alone.
     *
     * @return how many rows were failed
     */
    int failPendingBootstraps();
}
