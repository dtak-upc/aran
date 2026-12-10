package edu.upc.dtak.aran.adapter.persistence.jpa;

import edu.upc.dtak.aran.adapter.persistence.entity.AuditEventEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.ColumnProfileRunEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.CubeDefinitionEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.TenantGraphVersionEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.DataProductEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.DataRepositoryEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.DatasetEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.DatasetPendingVersionEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.DatasetRefreshEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.DatasetSchemaFingerprintEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.DeclaredForeignKeyEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.IntegrationModelEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.IntegrationRunEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.JobEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.LicenseEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.ModelConstraintEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.ModelMappingApplicationEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.ModelMappingEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.ModelSourceEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.MembershipEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.ProjectEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.ProjectMemberEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.RepositoryConnectionCheckEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.TenantEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.UserEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.WorksheetEntity;
import edu.upc.dtak.aran.core.domain.ProjectRole;
import edu.upc.dtak.aran.core.domain.worksheet.WorksheetSummary;
import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import edu.upc.dtak.aran.core.domain.DataProductStatus;
import edu.upc.dtak.aran.core.domain.TenantRole;
import org.springframework.data.domain.Limit;
import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

/**
 * Spring Data JPA repositories.
 *
 * <p>These are an <em>internal</em> detail of the persistence adapter — the
 * core never sees them. The hand-written port implementations in this package
 * delegate to these and map entities &harr; core domain records.
 *
 * <p>Kept in one file because they are small, closely related, and only ever
 * used together by the port adapters next to them.
 *
 * <p>Every query on a tenant-scoped entity names the tenant, and the adapters never
 * call an inherited by-id or whole-table method on one; {@code TenantScopedFinderTest}
 * fails on either, outside the exceptions it lists with their reasons.
 */
public final class JpaRepositories {

    private JpaRepositories() {
    }

    /** Users — not tenant-scoped; looked up by Keycloak subject during provisioning. */
    public interface UserJpaRepository extends JpaRepository<UserEntity, UUID> {
        @org.springframework.data.jpa.repository.Query(
                "SELECT u.id, u.lastSeenAt FROM UserEntity u WHERE u.id IN :ids")
        java.util.List<Object[]> lastSeenFor(
                @org.springframework.data.repository.query.Param("ids") java.util.Collection<UUID> ids);

        Optional<UserEntity> findBySubject(String subject);

        /**
         * Whether an account that holds a membership has ever made an authenticated request (the
         * first-run signal). The membership is part of the question: any identity-provider account
         * is stamped on its first request, member or not, and a stranger's stamp must not withdraw
         * the card meant for the owner (C6 round 2). One outer {@code EXISTS} over a correlated inner
         * one, so the database stops at the first row that answers it — a {@code COUNT(u) > 0} would
         * have counted every matching account first.
         */
        @org.springframework.data.jpa.repository.Query(
                "SELECT CASE WHEN EXISTS (SELECT 1 FROM UserEntity u WHERE u.lastSeenAt IS NOT NULL "
                        + "AND EXISTS (SELECT 1 FROM MembershipEntity m WHERE m.userId = u.id)) "
                        + "THEN true ELSE false END")
        boolean existsMemberWithLastSeen();

        /**
         * Stamp last-seen without loading the row. A modifying query rather than a read-then-save
         * because this runs on the authentication path: loading and re-persisting a user to write
         * one timestamp would double the cost of the thing being throttled.
         */
        @org.springframework.data.jpa.repository.Modifying
        @org.springframework.data.jpa.repository.Query(
                "UPDATE UserEntity u SET u.lastSeenAt = :at WHERE u.id = :userId")
        void touchLastSeen(@org.springframework.data.repository.query.Param("userId") UUID userId,
                           @org.springframework.data.repository.query.Param("at") java.time.Instant at);
    }

    /** Tenants — the isolation boundary; not itself tenant-scoped. */
    public interface TenantJpaRepository extends JpaRepository<TenantEntity, UUID> {
        Optional<TenantEntity> findBySlug(String slug);
    }

    /** Memberships — answers "which tenants may this user act in?". */
    public interface MembershipJpaRepository extends JpaRepository<MembershipEntity, UUID> {
        List<MembershipEntity> findByUserId(UUID userId);

        Optional<MembershipEntity> findByUserIdAndTenantId(UUID userId, UUID tenantId);

        List<MembershipEntity> findByTenantId(UUID tenantId);

        /** Count memberships in a tenant — backs {@code UsageCounter.countUsers}. */
        long countByTenantId(UUID tenantId);

        /** Count OWNERs in a tenant — for the last-owner safeguard. */
        long countByTenantIdAndRole(UUID tenantId, TenantRole role);
    }

    /**
     * Projects. Every finder names {@code tenantId} in its own predicate; the
     * visibility-aware queries additionally join {@code project_member}.
     */
    public interface ProjectJpaRepository extends JpaRepository<ProjectEntity, UUID> {

        /**
         * The tenant-safe by-id read. A plain {@code findById(id)} returns whichever row
         * holds that id, whoever owns it; naming {@code tenantId} in the predicate is what
         * makes the read a boundary. {@code CrossTenantByIdIT} pins this.
         */
        Optional<ProjectEntity> findByIdAndTenantId(UUID id, UUID tenantId);

        boolean existsByIdAndTenantId(UUID id, UUID tenantId);

        /**
         * Both visibility queries name {@code tenantId} themselves.
         *
         * <p>{@code project_member} carries no tenant, so filtering on it alone answers
         * "every project this person can see anywhere" — not "every project they can see
         * in the tenant this request is bound to". A user holds one membership (V23), but
         * nothing ties a visibility row's project to that membership's tenant. The tenant
         * bound from the caller's membership row is authoritative, so the second is the
         * only correct answer.
         */
        @Query("""
                select p from ProjectEntity p
                where p.id = :projectId
                  and p.tenantId = :tenantId
                  and exists (
                      select 1 from ProjectMemberEntity pm
                      where pm.projectId = p.id and pm.userId = :userId
                  )
                """)
        Optional<ProjectEntity> findVisibleToUser(@Param("projectId") UUID projectId,
                                                  @Param("userId") UUID userId,
                                                  @Param("tenantId") UUID tenantId);

        @Query("""
                select p from ProjectEntity p
                where p.tenantId = :tenantId
                  and exists (
                      select 1 from ProjectMemberEntity pm
                      where pm.projectId = p.id and pm.userId = :userId
                  )
                order by p.createdAt desc
                """)
        List<ProjectEntity> findAllVisibleToUser(@Param("userId") UUID userId,
                                                 @Param("tenantId") UUID tenantId);

        /** Every project of the tenant — what an organization owner reads. */
        List<ProjectEntity> findAllByTenantIdOrderByCreatedAtDesc(UUID tenantId);

        /**
         * The project's row, locked until the transaction ends. A member change takes it before
         * counting the project's admins, so two admins demoting each other at once are served one
         * after the other and the second sees that it would leave no admin.
         */
        @Lock(LockModeType.PESSIMISTIC_WRITE)
        @Query("select p from ProjectEntity p where p.id = :projectId and p.tenantId = :tenantId")
        Optional<ProjectEntity> lockForMemberChange(@Param("projectId") UUID projectId,
                                                    @Param("tenantId") UUID tenantId);

        /** Count projects in a tenant — backs {@code UsageCounter.countProjects}. */
        long countByTenantId(UUID tenantId);
    }

    /**
     * Project-member visibility rows. {@code project_member} carries no tenant column of its own,
     * so every query reaches the tenant through a subquery on its project: that is what keeps a
     * guessed project id from another tenant out of reach (M-5).
     */
    public interface ProjectMemberJpaRepository extends JpaRepository<ProjectMemberEntity, UUID> {
        @Query("""
                SELECT m FROM ProjectMemberEntity m
                WHERE m.projectId = :projectId
                  AND m.projectId IN (SELECT p.id FROM ProjectEntity p WHERE p.tenantId = :tenantId)
                """)
        List<ProjectMemberEntity> findAllInProject(@Param("projectId") UUID projectId,
                                                   @Param("tenantId") UUID tenantId);

        @Query("""
                SELECT m FROM ProjectMemberEntity m
                WHERE m.projectId = :projectId AND m.userId = :userId
                  AND m.projectId IN (SELECT p.id FROM ProjectEntity p WHERE p.tenantId = :tenantId)
                """)
        Optional<ProjectMemberEntity> findInProject(@Param("projectId") UUID projectId,
                                                    @Param("userId") UUID userId,
                                                    @Param("tenantId") UUID tenantId);

        @Modifying(clearAutomatically = true, flushAutomatically = true)
        @Query("""
                DELETE FROM ProjectMemberEntity m
                WHERE m.projectId = :projectId AND m.userId = :userId
                  AND m.projectId IN (SELECT p.id FROM ProjectEntity p WHERE p.tenantId = :tenantId)
                """)
        int deleteMembership(@Param("projectId") UUID projectId, @Param("userId") UUID userId,
                             @Param("tenantId") UUID tenantId);

        @Query("""
                SELECT m FROM ProjectMemberEntity m
                WHERE m.userId = :userId
                  AND m.projectId IN (SELECT p.id FROM ProjectEntity p WHERE p.tenantId = :tenantId)
                """)
        List<ProjectMemberEntity> findAllForUserInTenant(@Param("userId") UUID userId,
                                                         @Param("tenantId") UUID tenantId);

        @Modifying(clearAutomatically = true, flushAutomatically = true)
        @Query("""
                UPDATE ProjectMemberEntity m SET m.role = :role
                WHERE m.projectId = :projectId AND m.userId = :userId
                  AND m.projectId IN (SELECT p.id FROM ProjectEntity p WHERE p.tenantId = :tenantId)
                """)
        int updateRole(@Param("projectId") UUID projectId, @Param("userId") UUID userId,
                       @Param("role") ProjectRole role, @Param("tenantId") UUID tenantId);

        /** Every visibility row a user holds in one tenant's projects — tenant removal (UI-OD9). */
        @Modifying(clearAutomatically = true, flushAutomatically = true)
        @Query("""
                DELETE FROM ProjectMemberEntity m
                WHERE m.userId = :userId
                  AND m.projectId IN (SELECT p.id FROM ProjectEntity p WHERE p.tenantId = :tenantId)
                """)
        int deleteAllForUserInTenant(@Param("userId") UUID userId, @Param("tenantId") UUID tenantId);
    }

    /**
     * Audit-event entries. Append-only — no update or delete is exposed.
     *
     * <p>The read names {@code tenant_id} itself: an unscoped read returns the most recent
     * events across every tenant in the installation.
     */
    public interface AuditEventJpaRepository extends JpaRepository<AuditEventEntity, UUID> {
        List<AuditEventEntity> findAllByTenantIdOrderByOccurredAtDesc(UUID tenantId, Limit limit);

        /**
         * Whether the tenant recorded {@code action} with one metadata key equal to a value — the
         * reinstatement gate's "did this organization remove that user?" (UI-OD9). Native because
         * JPQL cannot read a JSONB key; tenant-scoped in its own predicate.
         */
        @Query(value = """
                SELECT EXISTS (
                    SELECT 1 FROM audit_event e
                    WHERE e.tenant_id = :tenantId
                      AND e.action = :action
                      AND (e.metadata ->> CAST(:metadataKey AS text)) = :metadataValue)
                """, nativeQuery = true)
        boolean existsByMetadata(@Param("tenantId") UUID tenantId,
                                 @Param("action") String action,
                                 @Param("metadataKey") String metadataKey,
                                 @Param("metadataValue") String metadataValue);
    }

    /** Cloud-mode licenses — one row per tenant, keyed by tenant_id. */
    public interface LicenseJpaRepository extends JpaRepository<LicenseEntity, UUID> {
    }

    /**
     * Data Repositories. Every finder names {@code tenantId}, list queries included (see
     * {@link DatasetJpaRepository} for why).
     */
    public interface DataRepositoryJpaRepository extends JpaRepository<DataRepositoryEntity, UUID> {
        List<DataRepositoryEntity> findAllByProjectIdAndTenantId(UUID projectId, UUID tenantId);

        List<DataRepositoryEntity> findAllByProjectIdInAndTenantId(Collection<UUID> projectIds, UUID tenantId);

        Optional<DataRepositoryEntity> findByIdAndTenantId(UUID id, UUID tenantId);
    }

    /**
     * Datasets. Every finder names {@code tenantId} explicitly, by-id and list alike.
     *
     * <p>By list too, because a list keyed by a parent id is only as scoped as that id: no
     * foreign key ties a dataset's tenant to its repository's, so a repository id alone can
     * reach another tenant's rows. {@code DashboardController.summary} calls both list paths
     * with no transaction; {@code CrossTenantListWithoutTransactionIT} pins them (audit
     * AUTH_IDENTITY-3).
     */
    public interface DatasetJpaRepository extends JpaRepository<DatasetEntity, UUID> {
        List<DatasetEntity> findAllByRepositoryIdAndTenantId(UUID repositoryId, UUID tenantId);

        List<DatasetEntity> findAllByRepositoryIdInAndTenantId(Collection<UUID> repositoryIds, UUID tenantId);

        Optional<DatasetEntity> findByIdAndTenantId(UUID id, UUID tenantId);

        /**
         * {@code [id, snapshotAt]} per dataset, without hydrating the rows: loading the entities
         * would pull every column profile (the collection is EAGER) to read one timestamp each.
         */
        @Query("SELECT d.id, d.snapshotAt FROM DatasetEntity d WHERE d.id IN :ids AND d.tenantId = :tenantId")
        List<Object[]> findSnapshotTimes(@Param("ids") Collection<UUID> ids, @Param("tenantId") UUID tenantId);

        /**
         * The startup sweep's dataset half: every PENDING row becomes FAILED. Tenant-blind for the
         * same reason as {@link JobJpaRepository#failNonTerminal}: nothing is bound at startup.
         */
        @Modifying(clearAutomatically = true, flushAutomatically = true)
        @Query("""
                update DatasetEntity d
                   set d.bootstrapStatus = edu.upc.dtak.aran.core.domain.DatasetStatus.FAILED
                 where d.bootstrapStatus = edu.upc.dtak.aran.core.domain.DatasetStatus.PENDING
                """)
        int failPending();
    }

    /**
     * Jobs. Every finder here names {@code tenantId} explicitly: a plain
     * {@code findById} would happily hand back another tenant's job.
     */
    public interface JobJpaRepository extends JpaRepository<JobEntity, UUID> {
        Optional<JobEntity> findByIdAndTenantId(UUID id, UUID tenantId);

        List<JobEntity> findAllByTenantIdAndProjectIdInOrderByCreatedAtDesc(
                UUID tenantId, Collection<UUID> projectIds, Limit limit);

        List<JobEntity> findAllByTenantIdAndProjectIdAndJobTypeInAndStatusInOrderByCreatedAtDesc(
                UUID tenantId, UUID projectId, Collection<String> jobTypes,
                Collection<edu.upc.dtak.aran.core.domain.JobStatus> statuses);

        /**
         * The startup sweep — the first and only reader of V15's {@code idx_job_status}.
         *
         * <p>Deliberately tenant-blind, unlike every other finder here: it runs before any request,
         * so there is no tenant to scope by, and an orphan left standing in some other tenant is an
         * orphan the UI spins on forever.
         */
        @Modifying(clearAutomatically = true, flushAutomatically = true)
        @Query("""
                update JobEntity j
                   set j.status = edu.upc.dtak.aran.core.domain.JobStatus.FAILED,
                       j.errorCode = :errorCode,
                       j.errorMessage = :errorMessage,
                       j.finishedAt = :finishedAt
                 where j.status in (edu.upc.dtak.aran.core.domain.JobStatus.PENDING,
                                    edu.upc.dtak.aran.core.domain.JobStatus.RUNNING)
                """)
        int failNonTerminal(@Param("errorCode") String errorCode,
                            @Param("errorMessage") String errorMessage,
                            @Param("finishedAt") Instant finishedAt);

        /**
         * Every write after the insert: the row moves only while it is PENDING or RUNNING, so a
         * terminal outcome — the body's or the deadline sweep's, whichever lands first — is final.
         */
        @Modifying(clearAutomatically = true, flushAutomatically = true)
        @Query("""
                update JobEntity j
                   set j.status = :status,
                       j.progressStage = :progressStage,
                       j.progressPercent = :progressPercent,
                       j.result = :result,
                       j.errorCode = :errorCode,
                       j.errorMessage = :errorMessage,
                       j.startedAt = :startedAt,
                       j.finishedAt = :finishedAt
                 where j.id = :id
                   and j.tenantId = :tenantId
                   and j.status in (edu.upc.dtak.aran.core.domain.JobStatus.PENDING,
                                    edu.upc.dtak.aran.core.domain.JobStatus.RUNNING)
                """)
        int updateIfLive(@Param("id") UUID id,
                         @Param("tenantId") UUID tenantId,
                         @Param("status") edu.upc.dtak.aran.core.domain.JobStatus status,
                         @Param("progressStage") String progressStage,
                         @Param("progressPercent") Integer progressPercent,
                         @Param("result") String result,
                         @Param("errorCode") String errorCode,
                         @Param("errorMessage") String errorMessage,
                         @Param("startedAt") Instant startedAt,
                         @Param("finishedAt") Instant finishedAt);

        /** The deadline sweep's read; tenant-blind for the same reason as {@link #failNonTerminal}. */
        @Query("""
                select j from JobEntity j
                 where j.status in (edu.upc.dtak.aran.core.domain.JobStatus.PENDING,
                                    edu.upc.dtak.aran.core.domain.JobStatus.RUNNING)
                   and j.createdAt < :cutoff
                """)
        List<JobEntity> findLiveCreatedBefore(@Param("cutoff") Instant cutoff);
    }

    /**
     * Data products (V18). Every finder names {@code tenantId} explicitly for the same
     * reason {@link JobJpaRepository}'s do.
     */
    public interface DataProductJpaRepository extends JpaRepository<DataProductEntity, UUID> {
        Optional<DataProductEntity> findByIdAndTenantId(UUID id, UUID tenantId);

        List<DataProductEntity> findAllByTenantIdAndProjectIdOrderByCreatedAtDesc(
                UUID tenantId, UUID projectId);

        List<DataProductEntity> findAllByTenantIdAndStatus(UUID tenantId, DataProductStatus status);

        /** Every product of a tenant, across projects — the JDBC `products` schema is tenant-wide. */
        List<DataProductEntity> findAllByTenantIdOrderByCreatedAtAsc(UUID tenantId);

        /**
         * The startup sweep's product half: every MATERIALIZING row becomes FAILED. Tenant-blind
         * for the same reason as {@link JobJpaRepository#failNonTerminal}: nothing is bound at
         * startup.
         */
        @Modifying(clearAutomatically = true, flushAutomatically = true)
        @Query("""
                update DataProductEntity p
                   set p.status = edu.upc.dtak.aran.core.domain.DataProductStatus.FAILED,
                       p.lastError = :error
                 where p.status = edu.upc.dtak.aran.core.domain.DataProductStatus.MATERIALIZING
                """)
        int failMaterializing(@Param("error") String error);

        /**
         * Whose products the startup re-record of virtual columns should look at (UD3.B3).
         * Tenant-blind like {@link #failMaterializing}: nothing is bound at startup.
         */
        @Query("""
                select distinct p.tenantId from DataProductEntity p
                 where p.accessMode = edu.upc.dtak.aran.core.domain.ProductAccessMode.VIRTUAL
                """)
        List<UUID> tenantIdsWithVirtualProducts();
    }

    /**
     * Cubes (V40). Every finder names {@code tenantId} explicitly for the same reason
     * {@link DataProductJpaRepository}'s do.
     */
    public interface CubeDefinitionJpaRepository extends JpaRepository<CubeDefinitionEntity, UUID> {
        Optional<CubeDefinitionEntity> findByIdAndTenantId(UUID id, UUID tenantId);

        /** A project's cubes, newest first — the order {@code CubeRepository.list} promises. */
        List<CubeDefinitionEntity> findAllByTenantIdAndProjectIdOrderByCreatedAtDesc(
                UUID tenantId, UUID projectId);
    }

    /**
     * Saved worksheets (V48). Every finder names {@code tenantId}, like the products' and cubes'.
     */
    public interface WorksheetJpaRepository extends JpaRepository<WorksheetEntity, UUID> {
        Optional<WorksheetEntity> findByIdAndTenantId(UUID id, UUID tenantId);

        /** Several worksheets in one query — a products listing's origins (W-B10). */
        List<WorksheetEntity> findByIdInAndTenantId(Collection<UUID> ids, UUID tenantId);

        /** A project's worksheets without their tabs document — a listing never reads it. */
        @Query("""
                select new edu.upc.dtak.aran.core.domain.worksheet.WorksheetSummary(
                       w.id, w.projectId, w.ownerId, w.title, w.version, w.createdAt, w.updatedAt)
                  from WorksheetEntity w
                 where w.tenantId = :tenantId and w.projectId = :projectId
                 order by w.updatedAt desc
                """)
        List<WorksheetSummary> summaries(@Param("tenantId") UUID tenantId, @Param("projectId") UUID projectId);

        /**
         * One save, as a compare-and-set on {@code version}: the row is replaced only while it is
         * still at {@code expected}, so two saves that read the same version cannot both land.
         *
         * @return 1 when it was replaced, 0 when the version moved on (or the row is gone)
         */
        @Modifying(clearAutomatically = true, flushAutomatically = true)
        @Query("""
                update WorksheetEntity w
                   set w.title = :title, w.tabsJson = :tabsJson, w.version = :version,
                       w.updatedAt = :updatedAt, w.updatedBy = :updatedBy
                 where w.id = :id and w.tenantId = :tenantId and w.version = :expected
                """)
        int compareAndSet(@Param("id") UUID id, @Param("tenantId") UUID tenantId,
                          @Param("expected") long expected, @Param("version") long version,
                          @Param("title") String title, @Param("tabsJson") String tabsJson,
                          @Param("updatedAt") Instant updatedAt, @Param("updatedBy") UUID updatedBy);
    }

    /** API tokens (V21). */
    public interface ApiTokenJpaRepository
            extends JpaRepository<edu.upc.dtak.aran.adapter.persistence.entity.ApiTokenEntity, UUID> {

        Optional<edu.upc.dtak.aran.adapter.persistence.entity.ApiTokenEntity>
                findByIdAndTenantId(UUID id, UUID tenantId);

        List<edu.upc.dtak.aran.adapter.persistence.entity.ApiTokenEntity>
                findAllByTenantIdAndUserIdOrderByCreatedAtDesc(UUID tenantId, UUID userId);

        List<edu.upc.dtak.aran.adapter.persistence.entity.ApiTokenEntity>
                findAllByTenantIdOrderByCreatedAtDesc(UUID tenantId);

        /**
         * Unscoped by design: this is the authentication lookup, and the token is what establishes
         * the tenant. Every other finder here names tenant_id.
         */
        Optional<edu.upc.dtak.aran.adapter.persistence.entity.ApiTokenEntity>
                findByTokenHash(String tokenHash);
    }

    /**
     * Tenant graph versions. Every read names {@code tenant_id} in its own predicate.
     *
     * <p>The unscoped forms these replace — {@code findByStatus},
     * {@code findFirstByOrderByVersionNumberDesc} and
     * {@code findAllByOrderByVersionNumberDesc} — returned whichever tenant's row sorted
     * first across the whole table, and promotion read through them: one tenant's promote
     * read another tenant's graph version, caught only by the write-side guard in
     * {@code EntityMapper.toEntity}.
     */
    public interface TenantGraphVersionJpaRepository extends JpaRepository<TenantGraphVersionEntity, UUID> {
        Optional<TenantGraphVersionEntity> findByIdAndTenantId(UUID id, UUID tenantId);

        Optional<TenantGraphVersionEntity> findByTenantIdAndProjectIdAndStatus(UUID tenantId, UUID projectId,
                                                                               String status);

        Optional<TenantGraphVersionEntity> findFirstByTenantIdAndProjectIdOrderByVersionNumberDesc(UUID tenantId,
                                                                                                   UUID projectId);

        /** All of this project's versions, newest number first. */
        List<TenantGraphVersionEntity> findAllByTenantIdAndProjectIdOrderByVersionNumberDesc(UUID tenantId,
                                                                                            UUID projectId);
    }

    /**
     * Integration models. The by-id and by-project reads name the tenant explicitly (see
     * {@link ProjectJpaRepository#findByIdAndTenantId}); the child finders scope by
     * {@code (tenantId, modelId)} for the same reason.
     */
    public interface IntegrationModelJpaRepository extends JpaRepository<IntegrationModelEntity, UUID> {
        Optional<IntegrationModelEntity> findByIdAndTenantId(UUID id, UUID tenantId);

        Optional<IntegrationModelEntity> findByTenantIdAndProjectId(UUID tenantId, UUID projectId);

        List<IntegrationModelEntity> findAllByTenantId(UUID tenantId);

        /** One more model edit counted; the mark set when {@code requireRebuild}, else kept. */
        @Modifying(clearAutomatically = true, flushAutomatically = true)
        @Query("""
                update IntegrationModelEntity m
                   set m.rebuildSeq = m.rebuildSeq + 1,
                       m.rebuildRequired = (case when :requireRebuild = true then true
                                                 else m.rebuildRequired end),
                       m.updatedAt = :now
                 where m.id = :modelId and m.tenantId = :tenantId
                """)
        int recordChange(@Param("modelId") UUID modelId, @Param("tenantId") UUID tenantId,
                         @Param("requireRebuild") boolean requireRebuild, @Param("now") Instant now);

        @Modifying(clearAutomatically = true, flushAutomatically = true)
        @Query("""
                update IntegrationModelEntity m
                   set m.rebuildRequired = false, m.updatedAt = :now
                 where m.id = :modelId and m.tenantId = :tenantId and m.rebuildSeq = :seq
                """)
        int clearIfUnchanged(@Param("modelId") UUID modelId, @Param("tenantId") UUID tenantId,
                             @Param("seq") long seq, @Param("now") Instant now);

        @Modifying(clearAutomatically = true, flushAutomatically = true)
        @Query("""
                update IntegrationModelEntity m
                   set m.rebuildRequired = :value, m.updatedAt = :now
                 where m.id = :modelId and m.tenantId = :tenantId
                """)
        int setRebuildRequired(@Param("modelId") UUID modelId, @Param("tenantId") UUID tenantId,
                               @Param("value") boolean value, @Param("now") Instant now);
    }

    public interface ModelSourceJpaRepository extends JpaRepository<ModelSourceEntity, UUID> {
        List<ModelSourceEntity> findAllByTenantIdAndModelId(UUID tenantId, UUID modelId);

        Optional<ModelSourceEntity> findByTenantIdAndModelIdAndDatasetIdAndClassIri(
                UUID tenantId, UUID modelId, UUID datasetId, String classIri);

        List<ModelSourceEntity> findAllByTenantIdAndModelIdAndDatasetId(
                UUID tenantId, UUID modelId, UUID datasetId);

        /** Every model's rows for one dataset. Two callers, one reason: a source-schema change
         *  invalidates a stale wrapper seed (V47's drift re-seed) and an EXPANDED verdict (T2's
         *  refresh-tail downgrade) in every model at once, so both are model-agnostic. */
        List<ModelSourceEntity> findAllByTenantIdAndDatasetId(UUID tenantId, UUID datasetId);
    }

    public interface ModelMappingJpaRepository extends JpaRepository<ModelMappingEntity, UUID> {
        List<ModelMappingEntity> findAllByTenantIdAndModelId(UUID tenantId, UUID modelId);

        Optional<ModelMappingEntity> findByTenantIdAndModelIdAndKindAndSourceIriAndTargetIri(
                UUID tenantId, UUID modelId, String kind, String sourceIri, String targetIri);

        Optional<ModelMappingEntity> findByIdAndTenantId(UUID id, UUID tenantId);

        /**
         * Every mapping the tenant owns, across all its models, whose source or target IRI starts
         * with the given prefix — the drift check's "what depends on this dataset?" query.
         *
         * <p>Tenant-wide rather than per-model on purpose: a dataset can be enrolled in several
         * projects, and drift breaks all of them at once. Deliberately over-inclusive — a prefix
         * matches sibling IRIs that merely share a stem — because {@code DriftImpactAnalyzer}
         * re-checks each candidate precisely, and missing a dependent is far worse than
         * considering one extra.
         */
        @Query("SELECT m FROM ModelMappingEntity m WHERE m.tenantId = :tenantId "
                + "AND (m.sourceIri LIKE CONCAT(:prefix, '%') OR m.targetIri LIKE CONCAT(:prefix, '%'))")
        List<ModelMappingEntity> findAllByTenantIdAndIriPrefix(@Param("tenantId") UUID tenantId,
                                                               @Param("prefix") String prefix);
    }

    /** Schema fingerprints (V22). Append-only; the newest row per dataset is the baseline. */
    public interface DatasetSchemaFingerprintJpaRepository
            extends JpaRepository<DatasetSchemaFingerprintEntity, UUID> {

        Optional<DatasetSchemaFingerprintEntity>
                findFirstByTenantIdAndDatasetIdAndCapturedViaOrderByCapturedAtDesc(
                        UUID tenantId, UUID datasetId, String capturedVia);

        List<DatasetSchemaFingerprintEntity> findAllByTenantIdAndDatasetIdOrderByCapturedAtDesc(
                UUID tenantId, UUID datasetId, Limit limit);
    }

    /** Dataset refresh policies (V28). */
    public interface DatasetRefreshJpaRepository extends JpaRepository<DatasetRefreshEntity, UUID> {

        Optional<DatasetRefreshEntity> findByDatasetIdAndTenantId(UUID datasetId, UUID tenantId);

        List<DatasetRefreshEntity> findAllByTenantIdAndRepositoryId(UUID tenantId, UUID repositoryId);

        List<DatasetRefreshEntity> findAllByTenantIdAndRepositoryIdIn(UUID tenantId, Collection<UUID> repositoryIds);

        /**
         * The due rows, locked for this transaction and skipped by any other one.
         *
         * <p>Native because {@code FOR UPDATE SKIP LOCKED} has no JPQL spelling, and it is the
         * whole point: Aran can run several instances against one database, and two schedulers
         * that both read the same due row would extract the same table twice and race for the
         * dataset's snapshot pointer. {@code SKIP LOCKED} makes the second instance take the
         * <em>next</em> due row instead of blocking on the first — which is what makes a second
         * instance useful rather than merely harmless.
         *
         * <p>The caller must advance {@code next_run_at} in the same transaction. Holding the lock
         * without doing so would release it at commit with the row still due.
         */
        @Query(value = """
                SELECT * FROM dataset_refresh
                WHERE next_run_at IS NOT NULL AND next_run_at <= :now
                ORDER BY next_run_at
                LIMIT :limit
                FOR UPDATE SKIP LOCKED
                """, nativeQuery = true)
        List<DatasetRefreshEntity> lockDue(@Param("now") java.time.Instant now, @Param("limit") int limit);
    }

    /**
     * Each repository's last connection check (V46). Keyed by repository id; every finder still
     * names the tenant, since a load by primary key alone would reach another tenant's row.
     */
    public interface RepositoryConnectionCheckJpaRepository
            extends JpaRepository<RepositoryConnectionCheckEntity, UUID> {
        Optional<RepositoryConnectionCheckEntity> findByRepositoryIdAndTenantId(UUID repositoryId, UUID tenantId);

        /**
         * The checks of {@code repositoryIds} that began no earlier than their repository's last
         * save — an older one describes a configuration that save replaced (J2-F19). A row
         * written before V46 has no save time and keeps every check.
         */
        @org.springframework.data.jpa.repository.Query("""
                SELECT c FROM RepositoryConnectionCheckEntity c, DataRepositoryEntity r
                 WHERE r.id = c.repositoryId
                   AND c.tenantId = :tenantId AND r.tenantId = :tenantId
                   AND c.repositoryId IN :repositoryIds
                   AND (r.configSavedAt IS NULL OR c.testedAt >= r.configSavedAt)
                """)
        List<RepositoryConnectionCheckEntity> findCurrentByTenantIdAndRepositoryIdIn(
                @org.springframework.data.repository.query.Param("tenantId") UUID tenantId,
                @org.springframework.data.repository.query.Param("repositoryIds")
                java.util.Collection<UUID> repositoryIds);
    }

    /** A held new version of an upload, one per dataset (V50). Every finder names the tenant. */
    public interface DatasetPendingVersionJpaRepository
            extends JpaRepository<DatasetPendingVersionEntity, UUID> {
        Optional<DatasetPendingVersionEntity> findByDatasetIdAndTenantId(UUID datasetId, UUID tenantId);

        List<DatasetPendingVersionEntity> findAllByTenantIdAndDatasetIdIn(UUID tenantId, Collection<UUID> datasetIds);

        /** The row for these bytes only — {@code PendingDatasetVersionRepository#deleteIfSnapshot}. */
        @Modifying(clearAutomatically = true, flushAutomatically = true)
        @Query("DELETE FROM DatasetPendingVersionEntity v WHERE v.datasetId = :datasetId"
                + " AND v.tenantId = :tenantId AND v.snapshotId = :snapshotId")
        int deleteHeld(@Param("datasetId") UUID datasetId, @Param("tenantId") UUID tenantId,
                       @Param("snapshotId") String snapshotId);
    }

    /**
     * What a profiling run observed per generation (V51). Every finder names the tenant; the
     * generation lookup is a query rather than a derived finder because {@code class_iri} is NULL
     * for the snapshot generation and a derived {@code classIri = ?} would never match it.
     */
    public interface ColumnProfileRunJpaRepository extends JpaRepository<ColumnProfileRunEntity, UUID> {
        List<ColumnProfileRunEntity> findAllByDatasetIdAndTenantId(UUID datasetId, UUID tenantId);

        @Query("SELECT r FROM ColumnProfileRunEntity r WHERE r.datasetId = :datasetId AND r.tenantId = :tenantId"
                + " AND r.subject = :subject AND ((:classIri IS NULL AND r.classIri IS NULL) OR r.classIri = :classIri)")
        Optional<ColumnProfileRunEntity> findGeneration(@Param("datasetId") UUID datasetId,
                                                        @Param("tenantId") UUID tenantId,
                                                        @Param("subject") String subject,
                                                        @Param("classIri") String classIri);
    }

    /** Declared foreign keys harvested from a live relational catalog (V33, Phase 4B). */
    public interface DeclaredForeignKeyJpaRepository extends JpaRepository<DeclaredForeignKeyEntity, UUID> {

        /** Every declared FK for the tenant — MappingCatalogOperator's per-catalog-build read. */
        List<DeclaredForeignKeyEntity> findAllByTenantId(UUID tenantId);

        /** One repository's current rows — HarvestPersistenceService's replace-scope read. */
        List<DeclaredForeignKeyEntity> findAllByTenantIdAndRepositoryId(UUID tenantId, UUID repositoryId);
    }

    public interface ModelConstraintJpaRepository extends JpaRepository<ModelConstraintEntity, UUID> {
        /** Oldest first: a list in heap order moved on the page each time a rule was updated. */
        List<ModelConstraintEntity> findAllByTenantIdAndModelIdOrderByCreatedAtAscIdAsc(UUID tenantId, UUID modelId);

        Optional<ModelConstraintEntity> findByIdAndTenantId(UUID id, UUID tenantId);

        /** Every enforced constraint of one model: a project's queries apply its own model's rules. */
        List<ModelConstraintEntity> findAllByTenantIdAndModelIdAndEnforcedTrue(UUID tenantId, UUID modelId);
    }

    /** Integration runs (V19). By-id reads name the tenant explicitly, like the other adapters. */
    public interface IntegrationRunJpaRepository extends JpaRepository<IntegrationRunEntity, UUID> {
        Optional<IntegrationRunEntity> findByIdAndTenantId(UUID id, UUID tenantId);

        List<IntegrationRunEntity> findAllByTenantIdAndModelIdAndStatusOrderByUpdatedAtDesc(
                UUID tenantId, UUID modelId, String status);

        /** The model's most recently updated run in {@code status}, without loading the rest. */
        Optional<IntegrationRunEntity> findFirstByTenantIdAndModelIdAndStatusOrderByUpdatedAtDesc(
                UUID tenantId, UUID modelId, String status);

        /** At most one run records a given draft version — each run writes its own draft. */
        Optional<IntegrationRunEntity> findFirstByTenantIdAndDraftVersionId(UUID tenantId, UUID draftVersionId);

        /**
         * The startup sweep's integration-run half: every RUNNING run becomes FAILED, as a failed
         * compile leaves it. Tenant-blind for the same reason as
         * {@link JobJpaRepository#failNonTerminal}: nothing is bound at startup.
         */
        @Modifying(clearAutomatically = true, flushAutomatically = true)
        @Query("""
                update IntegrationRunEntity r
                   set r.status = :failed,
                       r.errorCode = :errorCode,
                       r.errorMessage = :errorMessage,
                       r.updatedAt = :updatedAt
                 where r.status = :running
                """)
        int failRunning(@Param("running") String running,
                        @Param("failed") String failed,
                        @Param("errorCode") String errorCode,
                        @Param("errorMessage") String errorMessage,
                        @Param("updatedAt") Instant updatedAt);
    }

    /** Mapping application state (V19). One row per mapping. */
    public interface ModelMappingApplicationJpaRepository
            extends JpaRepository<ModelMappingApplicationEntity, UUID> {
        Optional<ModelMappingApplicationEntity> findByTenantIdAndMappingId(UUID tenantId, UUID mappingId);

        /** Every application row recorded by a run — used to undo an abandoned draft's records. */
        List<ModelMappingApplicationEntity> findAllByTenantIdAndRunId(UUID tenantId, UUID runId);

        List<ModelMappingApplicationEntity> findAllByTenantIdAndModelId(UUID tenantId, UUID modelId);

        /**
         * ACCEPTED mappings whose application row is in {@code state}, for a model — the
         * join the incremental payload builder reads (accepted-PENDING and accepted-DEFERRED).
         * Both sides name the tenant: the foreign key from an application row to its mapping is
         * not composite with {@code tenant_id}, so nothing makes the two rows' tenants agree.
         */
        @Query("""
                select m from ModelMappingEntity m, ModelMappingApplicationEntity a
                where m.id = a.mappingId
                  and a.tenantId = :tenantId and m.tenantId = :tenantId and a.modelId = :modelId
                  and a.state = :state and m.status = 'ACCEPTED'
                """)
        List<ModelMappingEntity> findAcceptedMappingsInState(
                @Param("tenantId") UUID tenantId, @Param("modelId") UUID modelId,
                @Param("state") String state);
    }
}
