package edu.upc.dtak.aran.core.fake;

import edu.upc.dtak.aran.core.domain.DatasetRefresh;
import edu.upc.dtak.aran.core.domain.DatasetRefreshRepository;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * In-memory {@link DatasetRefreshRepository}: not a mock, so a test asserts on what an import or a
 * refresh recorded rather than on interactions.
 *
 * <p>Tenant-blind, and {@link #findAllByRepository} answers every row whatever the repository: the
 * tests that use it hold one repository's refreshes. {@link #claimDue} hands back {@link #due} and
 * records what it was asked, so the scheduler's tests choose which rows are due.
 */
public final class InMemoryDatasetRefreshRepository implements DatasetRefreshRepository {

    public final Map<UUID, DatasetRefresh> byDataset = new LinkedHashMap<>();
    public final List<DatasetRefresh> due = new ArrayList<>();
    public Instant claimedAt;
    public int claimedLimit;

    @Override
    public Optional<DatasetRefresh> findByDataset(TenantContext t, UUID datasetId) {
        return Optional.ofNullable(byDataset.get(datasetId));
    }

    @Override
    public List<DatasetRefresh> findAllByRepository(TenantContext t, UUID repositoryId) {
        return List.copyOf(byDataset.values());
    }

    @Override
    public DatasetRefresh save(TenantContext t, DatasetRefresh refresh) {
        byDataset.put(refresh.datasetId(), refresh);
        return refresh;
    }

    @Override
    public void delete(TenantContext t, UUID datasetId) {
        byDataset.remove(datasetId);
    }

    @Override
    public List<DatasetRefresh> claimDue(Instant now, int limit) {
        claimedAt = now;
        claimedLimit = limit;
        return List.copyOf(due);
    }
}
