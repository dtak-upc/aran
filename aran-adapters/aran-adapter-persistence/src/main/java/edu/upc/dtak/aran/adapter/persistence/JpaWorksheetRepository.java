package edu.upc.dtak.aran.adapter.persistence;

import edu.upc.dtak.aran.adapter.persistence.entity.WorksheetEntity;
import edu.upc.dtak.aran.adapter.persistence.jpa.JpaRepositories.WorksheetJpaRepository;
import edu.upc.dtak.aran.core.domain.worksheet.Worksheet;
import edu.upc.dtak.aran.core.domain.worksheet.WorksheetRepository;
import edu.upc.dtak.aran.core.domain.worksheet.WorksheetSummary;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/**
 * JPA-backed {@link WorksheetRepository} (V48). Tenant scoping is explicit in every query, like
 * {@code JpaDataProductRepository}; the tabs document is stored as the domain wrote it.
 */
@Component
@NullMarked
class JpaWorksheetRepository implements WorksheetRepository {

    private final WorksheetJpaRepository jpa;

    JpaWorksheetRepository(WorksheetJpaRepository jpa) {
        this.jpa = jpa;
    }

    @Override
    public Worksheet create(TenantContext tenant, Worksheet w) {
        requireTenant(tenant, w);
        return toDomain(jpa.save(new WorksheetEntity(w.id(), w.tenantId(), w.projectId(), w.ownerId(),
                w.title(), w.tabsJson(), w.version(), w.createdAt(), w.updatedAt(), w.updatedBy())));
    }

    @Override
    public Optional<Worksheet> findById(TenantContext tenant, UUID id) {
        return jpa.findByIdAndTenantId(id, tenant.uuid()).map(JpaWorksheetRepository::toDomain);
    }

    @Override
    public List<Worksheet> findAllById(TenantContext tenant, Collection<UUID> ids) {
        if (ids.isEmpty()) {
            return List.of();
        }
        return jpa.findByIdInAndTenantId(ids, tenant.uuid()).stream().map(JpaWorksheetRepository::toDomain).toList();
    }

    @Override
    public List<WorksheetSummary> findByProject(TenantContext tenant, UUID projectId) {
        return jpa.summaries(tenant.uuid(), projectId);
    }

    @Override
    @Transactional
    public boolean update(TenantContext tenant, Worksheet saved, long expectedVersion) {
        requireTenant(tenant, saved);
        return jpa.compareAndSet(saved.id(), tenant.uuid(), expectedVersion, saved.version(),
                saved.title(), saved.tabsJson(), saved.updatedAt(), saved.updatedBy()) == 1;
    }

    @Override
    @Transactional
    public void delete(TenantContext tenant, UUID id) {
        jpa.findByIdAndTenantId(id, tenant.uuid()).ifPresent(jpa::delete);
    }

    private static void requireTenant(TenantContext tenant, Worksheet w) {
        if (!w.tenantId().equals(tenant.uuid())) {
            throw new IllegalArgumentException(
                    "worksheet belongs to tenant " + w.tenantId() + ", not " + tenant.value());
        }
    }

    private static Worksheet toDomain(WorksheetEntity e) {
        return new Worksheet(e.getId(), e.getTenantId(), e.getProjectId(), e.getOwnerId(), e.getTitle(),
                e.getTabsJson(), e.getVersion(), e.getCreatedAt(), e.getUpdatedAt(), e.getUpdatedBy());
    }
}
