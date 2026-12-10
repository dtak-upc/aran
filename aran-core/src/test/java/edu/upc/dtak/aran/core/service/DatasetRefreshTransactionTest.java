package edu.upc.dtak.aran.core.service;

import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRefresh;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.DatasetStatus;
import edu.upc.dtak.aran.core.domain.Membership;
import edu.upc.dtak.aran.core.domain.ParquetExtract;
import edu.upc.dtak.aran.core.domain.RelationalDatabaseRepository;
import edu.upc.dtak.aran.core.domain.TableExtractor;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.domain.User;
import edu.upc.dtak.aran.core.domain.UserRepository;
import edu.upc.dtak.aran.core.fake.CapturingLakeClient;
import edu.upc.dtak.aran.core.fake.InMemoryDatasetRefreshRepository;
import edu.upc.dtak.aran.core.fake.InMemoryJobRepository;
import edu.upc.dtak.aran.core.fake.NoopBootstrapOperator;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.EnableTransactionManagement;
import org.springframework.transaction.support.AbstractPlatformTransactionManager;
import org.springframework.transaction.support.DefaultTransactionStatus;
import org.springframework.transaction.support.SmartTransactionObject;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * A refresh's claim meets Spring's transactions: the job is handed to the executor only after the
 * submitting transaction commits, so a claim taken in a transaction that rolls back has no job body
 * to release it. Without these, one refused or failing row in a scheduler poll rolled back the
 * whole poll and left every sibling's claim held until a restart, so each later refresh of those
 * datasets was refused as busy with nothing running.
 *
 * <p>The two services are the real classes behind real transactional proxies, over a transaction
 * manager that keeps the rollback-only mark the way a JPA one does; everything below them is a fake.
 */
class DatasetRefreshTransactionTest {

    private static final UUID TENANT = UUID.randomUUID();
    private static final UUID PROJECT = UUID.randomUUID();
    private static final UUID REPOSITORY = UUID.randomUUID();
    private static final UUID UNREACHABLE = UUID.randomUUID();
    private static final UUID CREATOR = UUID.randomUUID();
    private static final Instant NOW = Instant.parse("2026-12-09T10:00:00Z");

    private final Map<UUID, Dataset> stored = new ConcurrentHashMap<>();
    private final List<Runnable> handedToExecutor = new ArrayList<>();
    private final InMemoryDatasetRefreshRepository refreshStore = new InMemoryDatasetRefreshRepository();
    private AnnotationConfigApplicationContext context;
    private DatasetService datasets;
    private DatasetRefreshService refreshes;

    /** Keeps the rollback-only mark on the transaction, as JpaTransactionManager's object does. */
    static final class MarkingTransactionManager extends AbstractPlatformTransactionManager {
        @java.io.Serial
        private static final long serialVersionUID = 1L;

        static final class Mark {
            boolean rollbackOnly;
        }

        static final class Tx implements SmartTransactionObject {
            Mark mark;
            boolean existing;

            @Override public boolean isRollbackOnly() {
                return mark != null && mark.rollbackOnly;
            }

            @Override public void flush() { }
        }

        @Override protected Object doGetTransaction() {
            Tx tx = new Tx();
            tx.mark = (Mark) TransactionSynchronizationManager.getResource(this);
            tx.existing = tx.mark != null;
            return tx;
        }

        @Override protected boolean isExistingTransaction(Object transaction) {
            return ((Tx) transaction).existing;
        }

        @Override protected void doBegin(Object transaction, TransactionDefinition definition) {
            Tx tx = (Tx) transaction;
            tx.mark = new Mark();
            TransactionSynchronizationManager.bindResource(this, tx.mark);
        }

        @Override protected Object doSuspend(Object transaction) {
            ((Tx) transaction).mark = null;
            return TransactionSynchronizationManager.unbindResource(this);
        }

        @Override protected void doResume(Object transaction, Object suspended) {
            TransactionSynchronizationManager.bindResource(this, suspended);
        }

        @Override protected void doCommit(DefaultTransactionStatus status) { }

        @Override protected void doRollback(DefaultTransactionStatus status) { }

        @Override protected void doSetRollbackOnly(DefaultTransactionStatus status) {
            ((Tx) status.getTransaction()).mark.rollbackOnly = true;
        }

        @Override protected void doCleanupAfterCompletion(Object transaction) {
            TransactionSynchronizationManager.unbindResourceIfPossible(this);
        }
    }

    @Configuration
    @EnableTransactionManagement(proxyTargetClass = true)
    static class Wiring {
        @Bean MarkingTransactionManager transactionManager() {
            return new MarkingTransactionManager();
        }
    }

    @BeforeEach
    void setUp() {
        DatasetRepository datasetRepository = mock(DatasetRepository.class);
        when(datasetRepository.save(any(), any())).thenAnswer(inv -> {
            Dataset d = inv.getArgument(1);
            stored.put(d.id(), d);
            return d;
        });
        when(datasetRepository.findById(any(), any()))
                .thenAnswer(inv -> Optional.ofNullable(stored.get(inv.<UUID>getArgument(1))));
        DataRepositoryService repositoryService = mock(DataRepositoryService.class);
        when(repositoryService.getRepository(any(), any(), eq(REPOSITORY), any())).thenReturn(repo(REPOSITORY));
        when(repositoryService.getRepository(any(), any(), eq(UNREACHABLE), any())).thenReturn(repo(UNREACHABLE));
        when(repositoryService.listAvailableDatasets(any(), any(), eq(REPOSITORY), any())).thenReturn(List.of("orders"));
        when(repositoryService.listAvailableDatasets(any(), any(), eq(UNREACHABLE), any()))
                .thenThrow(new IllegalStateException("the source database did not answer"));
        UserRepository users = mock(UserRepository.class);
        when(users.findById(CREATOR)).thenReturn(Optional.of(new User(CREATOR, "sub", "a@b.c", "Creator", NOW)));
        IdentityService identity = mock(IdentityService.class);
        when(identity.soleMembership(CREATOR)).thenReturn(Optional.of(
                new Membership(UUID.randomUUID(), CREATOR, TENANT, TenantRole.OWNER, NOW)));

        // The executor only queues: whatever reaches it was dispatched after a commit.
        JobService jobs = new JobService(new InMemoryJobRepository(), handedToExecutor::add, (id, job) -> { });
        TableExtractor extractor = (repository, table, maxBytes) ->
                new ParquetExtract("PAR1-refreshed".getBytes(StandardCharsets.UTF_8), 7);
        DatasetService datasetService = DatasetServiceFixture
                .over(datasetRepository, repositoryService, new CapturingLakeClient())
                .operators(new NoopBootstrapOperator()).jobService(jobs)
                .tableExtractor(Optional.of(extractor)).refreshes(Optional.of(refreshStore))
                .build();

        context = new AnnotationConfigApplicationContext();
        context.register(Wiring.class);
        context.registerBean(DatasetService.class, () -> datasetService);
        context.registerBean(DatasetRefreshService.class, () -> new DatasetRefreshService(
                refreshStore, context.getBean(DatasetService.class), repositoryService, identity, users));
        context.refresh();
        datasets = context.getBean(DatasetService.class);
        refreshes = context.getBean(DatasetRefreshService.class);
    }

    @AfterEach
    void tearDown() {
        context.close();
    }

    private static RelationalDatabaseRepository repo(UUID id) {
        return new RelationalDatabaseRepository(id, PROJECT, TENANT, "MySQL box", "",
                "MYSQL", "db.internal", 3306, "sales", "u", "p", null, false);
    }

    private static AuthenticatedUser caller() {
        return new AuthenticatedUser(CREATOR, "sub", TENANT, TenantRole.OWNER);
    }

    /** A dataset with a copy and a refresh the next poll finds due. */
    private UUID dueDataset(UUID repositoryId) {
        UUID id = UUID.randomUUID();
        stored.put(id, new Dataset(id, repositoryId, "orders", "", "snap-previous", List.of(), null, DatasetStatus.READY));
        DatasetRefresh scheduled = DatasetRefresh.manual(id, TENANT, repositoryId, PROJECT, CREATOR, "orders");
        refreshStore.save(new TenantContext(TENANT.toString()), scheduled);
        refreshStore.due.add(scheduled);
        return id;
    }

    private boolean claimIsFree(UUID datasetId) {
        try {
            datasets.claimCopy(new TenantContext(TENANT.toString()), datasetId, DatasetService.CopyWork.REFRESH, "");
        } catch (ConflictException busy) {
            return false;
        }
        datasets.releaseCopy(datasetId);
        return true;
    }

    private void runWhatWasDispatched() {
        List<Runnable> queued = List.copyOf(handedToExecutor);
        handedToExecutor.clear();
        queued.forEach(Runnable::run);
    }

    @Test
    @DisplayName("a refresh submitted in a transaction that rolls back never runs, so its claim is let go with the transaction")
    void a_rolled_back_submission_releases_the_claim() {
        UUID dataset = dueDataset(REPOSITORY);

        new TransactionTemplate(context.getBean(MarkingTransactionManager.class)).executeWithoutResult(status -> {
            datasets.refreshDataset(caller(), PROJECT, REPOSITORY, dataset,
                    refreshStore.byDataset.get(dataset));
            status.setRollbackOnly();
        });

        assertThat(handedToExecutor).describedAs("no job runs for a submission that was rolled back").isEmpty();
        assertThat(claimIsFree(dataset))
                .describedAs("nothing runs that could release it, so a held claim would refuse every refresh until a restart")
                .isTrue();
    }

    @Test
    @DisplayName("a scheduler poll with one busy and one unreachable dataset still starts the others and frees their claims when they end")
    void one_refused_row_does_not_roll_back_its_siblings() {
        UUID first = dueDataset(REPOSITORY);
        UUID busy = dueDataset(REPOSITORY);
        UUID unreachable = dueDataset(UNREACHABLE);
        UUID last = dueDataset(REPOSITORY);
        // A Refresh now of this one is running.
        datasets.claimCopy(new TenantContext(TENANT.toString()), busy, DatasetService.CopyWork.REFRESH, "");

        assertThatCode(() -> assertThat(refreshes.runDue(NOW)).isEqualTo(2)).doesNotThrowAnyException();

        assertThat(handedToExecutor).describedAs("the two good rows' jobs were committed and dispatched").hasSize(2);
        runWhatWasDispatched();
        assertThat(stored.get(first).snapshotId()).isNotEqualTo("snap-previous");
        assertThat(stored.get(last).snapshotId()).isNotEqualTo("snap-previous");
        assertThat(claimIsFree(first)).isTrue();
        assertThat(claimIsFree(last)).isTrue();
        assertThat(claimIsFree(unreachable)).isTrue();
        assertThat(claimIsFree(busy)).describedAs("still the running refresh's").isFalse();
        assertThat(refreshStore.byDataset.get(unreachable).lastError())
                .describedAs("the unreachable row's reason survives the poll")
                .isEqualTo("the source database did not answer");
        assertThat(refreshStore.byDataset.get(busy).lastError()).describedAs("a skip is not a failure").isNull();
    }
}
