package edu.upc.dtak.aran.adapter.persistence;

import edu.upc.dtak.aran.adapter.persistence.jpa.JpaRepositories.ProjectJpaRepository;
import edu.upc.dtak.aran.adapter.persistence.jpa.JpaRepositories.ProjectMemberJpaRepository;
import edu.upc.dtak.aran.adapter.persistence.mapper.EntityMapper;
import edu.upc.dtak.aran.core.domain.Project;
import edu.upc.dtak.aran.core.domain.ProjectMember;
import edu.upc.dtak.aran.core.domain.ProjectRepository;
import edu.upc.dtak.aran.core.domain.ProjectRole;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.springframework.stereotype.Component;

/**
 * JPA-backed implementation of the core {@link ProjectRepository} port.
 *
 * <p>Every project read names {@code tenant_id} in its own predicate
 * ({@code CrossTenantByIdIT}, {@code CrossTenantListWithoutTransactionIT}). {@code project_member}
 * has no tenant column, so every member read and delete scopes it through its project's tenant,
 * and {@link #addMember} refuses a project the tenant does not own.
 */
@Component
@NullMarked
class JpaProjectRepository implements ProjectRepository {

    private final ProjectJpaRepository projectJpa;
    private final ProjectMemberJpaRepository memberJpa;

    JpaProjectRepository(ProjectJpaRepository projectJpa,
                         ProjectMemberJpaRepository memberJpa) {
        this.projectJpa = projectJpa;
        this.memberJpa = memberJpa;
    }

    @Override
    public Optional<Project> findById(TenantContext tenant, UUID projectId) {
        return projectJpa.findByIdAndTenantId(projectId, tenant.uuid())
                .map(EntityMapper::toDomain);
    }

    @Override
    public Optional<Project> findVisibleToUser(TenantContext tenant, UUID projectId, UUID userId) {
        return projectJpa
                .findVisibleToUser(projectId, userId, tenant.uuid())
                .map(EntityMapper::toDomain);
    }

    @Override
    public List<Project> findAllVisibleToUser(TenantContext tenant, UUID userId) {
        return projectJpa
                .findAllVisibleToUser(userId, tenant.uuid())
                .stream()
                .map(EntityMapper::toDomain)
                .toList();
    }

    @Override
    public void lockForMemberChange(TenantContext tenant, UUID projectId) {
        projectJpa.lockForMemberChange(projectId, tenant.uuid());
    }

    @Override
    public List<Project> findAll(TenantContext tenant) {
        return projectJpa.findAllByTenantIdOrderByCreatedAtDesc(tenant.uuid()).stream()
                .map(EntityMapper::toDomain)
                .toList();
    }

    @Override
    public Optional<ProjectMember> findMember(TenantContext tenant, UUID projectId, UUID userId) {
        return memberJpa.findInProject(projectId, userId, tenant.uuid()).map(EntityMapper::toDomain);
    }

    @Override
    public List<ProjectMember> findMembershipsOf(TenantContext tenant, UUID userId) {
        return memberJpa.findAllForUserInTenant(userId, tenant.uuid()).stream()
                .map(EntityMapper::toDomain)
                .toList();
    }

    @Override
    public boolean setRole(TenantContext tenant, UUID projectId, UUID userId, ProjectRole role) {
        return memberJpa.updateRole(projectId, userId, role, tenant.uuid()) > 0;
    }

    @Override
    public Project save(TenantContext tenant, Project project) {
        UUID tenantId = tenant.uuid();
        return EntityMapper.toDomain(projectJpa.save(EntityMapper.toEntity(project, tenantId)));
    }

    @Override
    public ProjectMember addMember(TenantContext tenant, ProjectMember member) {
        UUID tenantId = tenant.uuid();
        if (!projectJpa.existsByIdAndTenantId(member.projectId(), tenantId)) {
            throw new IllegalArgumentException("project " + member.projectId() + " is not this tenant's");
        }
        // Idempotent: if the visibility row already exists, return it as-is.
        return memberJpa.findInProject(member.projectId(), member.userId(), tenantId)
                .map(EntityMapper::toDomain)
                .orElseGet(() -> EntityMapper.toDomain(
                        memberJpa.save(EntityMapper.toEntity(member))));
    }

    @Override
    public List<ProjectMember> findMembers(TenantContext tenant, UUID projectId) {
        return memberJpa.findAllInProject(projectId, tenant.uuid()).stream()
                .map(EntityMapper::toDomain)
                .toList();
    }

    @Override
    public boolean removeMember(TenantContext tenant, UUID projectId, UUID userId) {
        return memberJpa.deleteMembership(projectId, userId, tenant.uuid()) > 0;
    }

    @Override
    public int removeAllMembershipsOf(TenantContext tenant, UUID userId) {
        return memberJpa.deleteAllForUserInTenant(userId, tenant.uuid());
    }
}
