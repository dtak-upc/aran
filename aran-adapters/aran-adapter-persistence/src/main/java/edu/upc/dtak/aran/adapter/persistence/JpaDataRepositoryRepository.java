package edu.upc.dtak.aran.adapter.persistence;

import edu.upc.dtak.aran.adapter.persistence.entity.DataRepositoryEntity;
import edu.upc.dtak.aran.adapter.persistence.jpa.JpaRepositories.DataRepositoryJpaRepository;
import edu.upc.dtak.aran.adapter.persistence.mapper.EntityMapper;
import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.springframework.stereotype.Component;

/**
 * JPA-backed implementation of the core {@link DataRepositoryRepository} port.
 *
 * <p>Every query here names {@code tenant_id} in its own predicate, by-id
 * ({@code CrossTenantByIdIT}) and list alike ({@code CrossTenantListWithoutTransactionIT}).
 */
@Component
@NullMarked
class JpaDataRepositoryRepository implements DataRepositoryRepository {

    private final DataRepositoryJpaRepository repositoryJpa;

    JpaDataRepositoryRepository(DataRepositoryJpaRepository repositoryJpa) {
        this.repositoryJpa = repositoryJpa;
    }

    @Override
    public List<DataRepository> findAllByProject(TenantContext tenant, UUID projectId) {
        return repositoryJpa
                .findAllByProjectIdAndTenantId(projectId, tenant.uuid())
                .stream()
                .map(EntityMapper::toDomain)
                .toList();
    }

    /** One {@code IN} query; an empty list asks nothing (some databases refuse {@code IN ()}). */
    @Override
    public List<DataRepository> findAllByProjects(TenantContext tenant, Collection<UUID> projectIds) {
        if (projectIds.isEmpty()) {
            return List.of();
        }
        return repositoryJpa
                .findAllByProjectIdInAndTenantId(projectIds, tenant.uuid())
                .stream()
                .map(EntityMapper::toDomain)
                .toList();
    }

    @Override
    public Optional<DataRepository> findById(TenantContext tenant, UUID repositoryId) {
        return repositoryJpa.findByIdAndTenantId(repositoryId, tenant.uuid())
                .map(EntityMapper::toDomain);
    }

    @Override
    public DataRepository save(TenantContext tenant, DataRepository repository) {
        UUID tenantId = tenant.uuid();
        DataRepositoryEntity entity = EntityMapper.toEntity(repository, tenantId);
        // Every save is a possible configuration change; see the port's save.
        entity.setConfigSavedAt(Instant.now());
        return EntityMapper.toDomain(repositoryJpa.save(entity));
    }

    @Override
    public void delete(TenantContext tenant, UUID repositoryId) {
        // Resolve inside the tenant first: deleteById(id) would happily delete
        // another tenant's repository, cascading to its datasets.
        repositoryJpa.findByIdAndTenantId(repositoryId, tenant.uuid())
                .ifPresent(repositoryJpa::delete);
    }
}
