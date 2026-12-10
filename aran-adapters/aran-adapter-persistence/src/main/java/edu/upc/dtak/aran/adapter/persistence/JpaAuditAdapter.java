package edu.upc.dtak.aran.adapter.persistence;

import tools.jackson.core.JacksonException;
import tools.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.adapter.persistence.entity.AuditEventEntity;
import edu.upc.dtak.aran.adapter.persistence.jpa.JpaRepositories.AuditEventJpaRepository;
import edu.upc.dtak.aran.core.domain.AuditEvent;
import edu.upc.dtak.aran.core.domain.AuditPort;
import edu.upc.dtak.aran.core.domain.AuditSearch;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import jakarta.persistence.EntityManager;
import jakarta.persistence.PersistenceContext;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Component;

/**
 * JPA-backed implementation of the core {@link AuditPort}.
 *
 * <p>Every read names {@code tenant_id} in its own predicate: an unscoped read here would
 * return the most recent audit events across every tenant in the installation.
 *
 * <p>Serialises {@link AuditEvent#metadata()} to JSON for the JSONB column.
 * Uses Jackson directly rather than rolling a String map encoder — Jackson is
 * already on the classpath via spring-boot-starter-web in the application.
 */
@Component
@NullMarked
class JpaAuditAdapter implements AuditPort {

    private final AuditEventJpaRepository jpa;
    private final ObjectMapper objectMapper;

    @PersistenceContext
    private EntityManager entityManager;

    JpaAuditAdapter(AuditEventJpaRepository jpa,
                    ObjectMapper objectMapper) {
        this.jpa = jpa;
        this.objectMapper = objectMapper;
    }

    @Override
    public AuditEvent record(TenantContext tenant, AuditEvent event) {
        // Port-boundary invariant, matching the write-side guards in JpaJobRepository:51 and
        // JpaDataProductRepository:36 — this adapter was the only one of the three missing it.
        //
        // It cannot fire today: the sole caller (AuditService.recordRaw) builds the
        // TenantContext out of the same id it puts in the event, so the two agree by
        // construction. That is precisely why it is worth stating — the pairing is currently an
        // unwritten convention, and an audit row filed under the wrong tenant would corrupt the
        // one table whose job is to say who did what. Deliberately NOT compared against the
        // ambient TenantContextHolder: recordRaw exists for platform-admin actions and for
        // tenant creation itself, which legitimately run outside any bound tenant scope.
        UUID tenantId = tenant.uuid();
        if (!event.tenantId().equals(tenantId)) {
            throw new IllegalArgumentException(
                    "AuditEvent tenant ID does not match the transactional tenant context");
        }
        String metadataJson = toJson(event.metadata());
        AuditEventEntity saved = jpa.save(new AuditEventEntity(
                event.id(),
                event.tenantId(),
                event.actorId(),
                event.action(),
                event.targetType(),
                event.targetId(),
                metadataJson,
                event.occurredAt()
        ));
        return toDomain(saved);
    }

    @Override
    public List<AuditEvent> recent(TenantContext tenant, int limit) {
        return jpa
                .findAllByTenantIdOrderByOccurredAtDesc(
                        tenant.uuid(), Limit.of(limit))
                .stream()
                .map(this::toDomain)
                .toList();
    }

    @Override
    public boolean exists(TenantContext tenant, String action, String metadataKey,
                          String metadataValue) {
        return jpa.existsByMetadata(tenant.uuid(), action, metadataKey,
                metadataValue);
    }

    /**
     * The Activity page's read. Native because JPQL cannot read a JSONB key, and built
     * from only the predicates the search asks for: every optional filter is a clause that is
     * absent when unset, never {@code (:x IS NULL OR …)}, which Postgres cannot plan an index
     * range for. {@code idx_audit_event_tenant_occurred} serves the tenant and the order; the
     * rest filter what it yields. {@code id} breaks ties so a keyset page never skips or repeats
     * a line recorded in the same instant.
     */
    @Override
    @SuppressWarnings("unchecked")
    public List<AuditEvent> search(TenantContext tenant, AuditSearch search) {
        if (search.projectIds() != null && search.projectIds().isEmpty()) {
            return List.of();
        }
        StringBuilder sql = new StringBuilder("SELECT e.* FROM audit_event e WHERE e.tenant_id = :tenantId");
        if (search.projectIds() != null) {
            sql.append(" AND ((e.target_type = 'project' AND e.target_id IN (:projectIds))"
                    + " OR (e.metadata ->> 'projectId') IN (:projectIdTexts))");
        }
        if (!search.actions().isEmpty()) {
            sql.append(" AND e.action IN (:actions)");
        }
        if (search.actorId() != null) {
            sql.append(" AND e.actor_id = :actorId");
        }
        if (search.from() != null) {
            sql.append(" AND e.occurred_at >= :from");
        }
        if (search.to() != null) {
            sql.append(" AND e.occurred_at < :to");
        }
        if (search.beforeAt() != null) {
            sql.append(" AND (e.occurred_at < :beforeAt OR (e.occurred_at = :beforeAt AND e.id < :beforeId))");
        }
        sql.append(" ORDER BY e.occurred_at DESC, e.id DESC LIMIT :limit");

        var query = entityManager.createNativeQuery(sql.toString(), AuditEventEntity.class)
                .setParameter("tenantId", tenant.uuid())
                .setParameter("limit", search.limit());
        if (search.projectIds() != null) {
            query.setParameter("projectIds", List.copyOf(search.projectIds()));
            query.setParameter("projectIdTexts", search.projectIds().stream().map(UUID::toString).toList());
        }
        if (!search.actions().isEmpty()) {
            query.setParameter("actions", List.copyOf(search.actions()));
        }
        if (search.actorId() != null) {
            query.setParameter("actorId", search.actorId());
        }
        if (search.from() != null) {
            query.setParameter("from", search.from());
        }
        if (search.to() != null) {
            query.setParameter("to", search.to());
        }
        if (search.beforeAt() != null) {
            query.setParameter("beforeAt", search.beforeAt());
            query.setParameter("beforeId", search.beforeId());
        }
        List<AuditEventEntity> rows = query.getResultList();
        List<AuditEvent> events = new ArrayList<>(rows.size());
        for (AuditEventEntity row : rows) {
            events.add(toDomain(row));
        }
        return events;
    }

    private String toJson(Map<String, String> metadata) {
        try {
            return objectMapper.writeValueAsString(metadata);
        } catch (JacksonException ex) {
            // Map<String,String> serialisation cannot realistically fail; if it
            // does it is a bug, not a runtime condition to handle.
            throw new IllegalStateException("failed to serialise audit metadata", ex);
        }
    }

    @SuppressWarnings("unchecked")
    private Map<String, String> fromJson(String json) {
        try {
            return objectMapper.readValue(json, Map.class);
        } catch (JacksonException ex) {
            throw new IllegalStateException("corrupt audit metadata JSON", ex);
        }
    }

    private AuditEvent toDomain(AuditEventEntity e) {
        return new AuditEvent(
                e.getId(),
                e.getTenantId(),
                e.getActorId(),
                e.getAction(),
                e.getTargetType(),
                e.getTargetId(),
                fromJson(e.getMetadata()),
                e.getOccurredAt()
        );
    }
}
