package edu.upc.dtak.aran.core.fake;

import edu.upc.dtak.aran.core.domain.worksheet.Worksheet;
import edu.upc.dtak.aran.core.domain.worksheet.WorksheetRepository;
import edu.upc.dtak.aran.core.domain.worksheet.WorksheetSummary;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/** A {@link WorksheetRepository} in a map, with the adapter's compare-and-set semantics. */
public class InMemoryWorksheetRepository implements WorksheetRepository {

    private final Map<UUID, Worksheet> rows = new LinkedHashMap<>();

    @Override
    public synchronized Worksheet create(TenantContext tenant, Worksheet worksheet) {
        rows.put(worksheet.id(), worksheet);
        return worksheet;
    }

    @Override
    public synchronized Optional<Worksheet> findById(TenantContext tenant, UUID id) {
        return Optional.ofNullable(rows.get(id))
                .filter(w -> w.tenantId().toString().equals(tenant.value()));
    }

    @Override
    public synchronized List<WorksheetSummary> findByProject(TenantContext tenant, UUID projectId) {
        return rows.values().stream()
                .filter(w -> w.tenantId().toString().equals(tenant.value()) && w.projectId().equals(projectId))
                .sorted(Comparator.comparing(Worksheet::updatedAt).reversed())
                .map(w -> new WorksheetSummary(w.id(), w.projectId(), w.ownerId(), w.title(), w.version(),
                        w.createdAt(), w.updatedAt()))
                .toList();
    }

    @Override
    public synchronized boolean update(TenantContext tenant, Worksheet saved, long expectedVersion) {
        Worksheet current = findById(tenant, saved.id()).orElse(null);
        if (current == null || current.version() != expectedVersion) {
            return false;
        }
        rows.put(saved.id(), saved);
        return true;
    }

    @Override
    public synchronized void delete(TenantContext tenant, UUID id) {
        findById(tenant, id).ifPresent(w -> rows.remove(id));
    }

    /** Move a stored row's version on, as a save from another browser would. */
    public synchronized void bumpVersion(UUID id) {
        Worksheet w = rows.get(id);
        rows.put(id, new Worksheet(w.id(), w.tenantId(), w.projectId(), w.ownerId(), w.title(), w.tabsJson(),
                w.version() + 1, w.createdAt(), w.updatedAt(), w.updatedBy()));
    }
}
