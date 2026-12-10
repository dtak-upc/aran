package edu.upc.dtak.aran.app.web;

import edu.upc.dtak.aran.app.web.DatasetRefreshController.RefreshResponse;
import edu.upc.dtak.aran.app.web.dto.DatasetDtos.DatasetResponse;
import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRefresh;
import edu.upc.dtak.aran.core.domain.PendingDatasetVersion;
import edu.upc.dtak.aran.core.service.DatasetReachService;
import edu.upc.dtak.aran.core.service.DatasetReachService.DatasetReach;
import edu.upc.dtak.aran.core.service.DatasetRefreshService;
import edu.upc.dtak.aran.core.service.DatasetVersionService;
import edu.upc.dtak.aran.core.source.DatasetAccessMode;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.springframework.stereotype.Component;

/**
 * A dataset list as the list routes answer it: each row with how it is read, its label, the
 * version held for review (J2-F23), its upstream's freshness (J2-F17) and whether queries read it
 * yet ({@link DatasetReachService}).
 *
 * <p>Two batched reads per list, whatever its length, and one reach read per project listed — the
 * reason the freshness travels on the row
 * rather than as one {@code refresh-policies} read per repository, which is the fan-out C7's
 * workspace lists removed (J8-F2). Callers pass datasets they have already authorised the caller
 * to see; nothing here checks access again.
 */
@Component
@NullMarked
public class DatasetResponses {

    private final DatasetVersionService versions;
    private final DatasetRefreshService refreshes;
    private final DatasetReachService reach;

    public DatasetResponses(DatasetVersionService versions, DatasetRefreshService refreshes,
                            DatasetReachService reach) {
        this.versions = versions;
        this.refreshes = refreshes;
        this.reach = reach;
    }

    /** One dataset and the repository it belongs to. */
    public record Row(Dataset dataset, DataRepository repository) {}

    public List<DatasetResponse> list(TenantContext tenant, List<Row> rows) {
        if (rows.isEmpty()) {
            return List.of();
        }
        Map<UUID, PendingDatasetVersion> pending = versions.pendingVersions(tenant,
                rows.stream().map(r -> r.dataset().id()).toList());
        Set<UUID> repositoryIds = new LinkedHashSet<>();
        rows.forEach(r -> repositoryIds.add(r.repository().id()));
        Map<UUID, DatasetRefresh> refreshByDataset = new HashMap<>();
        refreshes.findAllForListedRepositories(tenant, repositoryIds)
                .forEach(r -> refreshByDataset.put(r.datasetId(), r));
        Map<UUID, DatasetReach> reachById = reach.reachOf(tenant,
                rows.stream().map(r -> new DatasetReachService.Listed(r.dataset(), r.repository())).toList());
        Instant now = Instant.now();
        return rows.stream()
                .map(r -> {
                    DatasetRefresh refresh = refreshByDataset.get(r.dataset().id());
                    return DatasetResponse.from(r.dataset(),
                            DatasetAccessMode.of(r.repository(), r.dataset()),
                            pending.get(r.dataset().id()),
                            refresh == null ? null : RefreshResponse.from(refresh, now),
                            reachById.get(r.dataset().id()));
                })
                .toList();
    }
}
