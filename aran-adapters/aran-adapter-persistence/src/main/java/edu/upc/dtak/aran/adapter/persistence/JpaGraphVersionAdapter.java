package edu.upc.dtak.aran.adapter.persistence;

import edu.upc.dtak.aran.adapter.persistence.jpa.JpaRepositories.TenantGraphVersionJpaRepository;
import edu.upc.dtak.aran.adapter.persistence.mapper.EntityMapper;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.GraphVersionPort;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/**
 * JPA-backed implementation of the core {@link GraphVersionPort} port.
 *
 * <p>Every read names {@code tenant_id} in its own predicate. The list queries once did
 * not, and promotion read another tenant's graph version through them; only the write-side
 * guard in {@code EntityMapper.toEntity} stopped it. {@code CrossTenantByIdIT} pins by-id;
 * {@code CrossTenantGraphVersionIT} pins the rest.
 */
@Component
@NullMarked
class JpaGraphVersionAdapter implements GraphVersionPort {

    private final TenantGraphVersionJpaRepository repositoryJpa;

    JpaGraphVersionAdapter(TenantGraphVersionJpaRepository repositoryJpa) {
        this.repositoryJpa = repositoryJpa;
    }

    @Override
    public GraphVersion save(TenantContext tenant, GraphVersion version) {
        UUID tenantId = tenant.uuid();
        var entity = EntityMapper.toEntity(version, tenantId);
        var saved = repositoryJpa.save(entity);
        return EntityMapper.toDomain(saved);
    }

    @Override
    public Optional<GraphVersion> findById(TenantContext tenant, UUID id) {
        return repositoryJpa.findByIdAndTenantId(id, tenant.uuid())
                .map(EntityMapper::toDomain);
    }

    @Override
    public Optional<GraphVersion> findCurrentActive(TenantContext tenant, UUID projectId) {
        return repositoryJpa
                .findByTenantIdAndProjectIdAndStatus(tenant.uuid(), projectId, "ACTIVE")
                .map(EntityMapper::toDomain);
    }

    @Override
    public Optional<GraphVersion> findLatest(TenantContext tenant, UUID projectId) {
        return repositoryJpa
                .findFirstByTenantIdAndProjectIdOrderByVersionNumberDesc(tenant.uuid(), projectId)
                .map(EntityMapper::toDomain);
    }

    @Override
    public List<GraphVersion> findAll(TenantContext tenant, UUID projectId) {
        return repositoryJpa
                .findAllByTenantIdAndProjectIdOrderByVersionNumberDesc(tenant.uuid(), projectId)
                .stream()
                .map(EntityMapper::toDomain)
                .toList();
    }

    @Override
    @Transactional
    public GraphVersion activate(TenantContext tenant, UUID projectId, UUID versionId, Instant promotedAt) {
        UUID tenantId = tenant.uuid();
        var target = repositoryJpa.findByIdAndTenantId(versionId, tenantId)
                .filter(v -> v.getProjectId().equals(projectId))
                .orElseThrow(() -> new IllegalArgumentException("Schema version not found: " + versionId));
        // Demote first and flush: the partial unique index allowing one ACTIVE row per project
        // (V56) is not deferrable, so the two updates must reach the database in this order.
        repositoryJpa.findByTenantIdAndProjectIdAndStatus(tenantId, projectId, "ACTIVE")
                .filter(active -> !active.getId().equals(versionId))
                .ifPresent(active -> {
                    active.setStatus("HISTORICAL");
                    repositoryJpa.saveAndFlush(active);
                });
        target.setStatus("ACTIVE");
        target.setPromotedAt(promotedAt);
        return EntityMapper.toDomain(repositoryJpa.saveAndFlush(target));
    }
}
