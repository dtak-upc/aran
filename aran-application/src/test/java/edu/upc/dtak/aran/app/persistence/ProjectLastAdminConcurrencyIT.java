package edu.upc.dtak.aran.app.persistence;

import edu.upc.dtak.aran.app.BaseIntegrationTest;
import edu.upc.dtak.aran.app.testsupport.TenantSeeder;
import edu.upc.dtak.aran.core.domain.LicensePlan;
import edu.upc.dtak.aran.core.domain.ProjectMember;
import edu.upc.dtak.aran.core.domain.ProjectRole;
import edu.upc.dtak.aran.core.domain.TenantRepository;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.domain.UserRepository;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.licensing.LicenseAdminPort;
import edu.upc.dtak.aran.core.service.ConflictException;
import edu.upc.dtak.aran.core.service.ProjectRoleRequiredException;
import edu.upc.dtak.aran.core.service.ProjectService;
import java.time.Duration;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The last-admin rule holds under concurrency: a member change locks the project's row before it
 * reads any member. Each test holds the first change's transaction open after it has demoted an
 * admin, then runs the second; without the lock the second sees the uncommitted demotion's old
 * state, passes the last-admin check, and both commit, leaving a project nobody in it can manage.
 */
@DisplayName("Project members — concurrent demotions leave the project an admin")
class ProjectLastAdminConcurrencyIT extends BaseIntegrationTest {

    @Autowired ProjectService projectService;
    @Autowired TenantRepository tenants;
    @Autowired UserRepository users;
    @Autowired LicenseAdminPort licenseAdmin;
    @Autowired PlatformTransactionManager transactionManager;

    private UUID amyId;
    private UUID benId;
    private AuthenticatedUser amy;
    private AuthenticatedUser ben;
    private AuthenticatedUser owner;
    private UUID project;

    @BeforeEach
    void setUp() {
        TenantSeeder seeder = new TenantSeeder(tenants, users, licenseAdmin);
        TenantSeeder.Seeded seeded = seeder.tenant("lastadmin", "Last admin", LicensePlan.PRO);
        UUID tenantId = seeded.tenantId();
        String suffix = seeded.suffix();
        amyId = seeder.member(tenantId, "amy-" + suffix, "Amy", TenantRole.MEMBER).user().id();
        benId = seeder.member(tenantId, "ben-" + suffix, "Ben", TenantRole.MEMBER).user().id();
        UUID ownerId = seeder.member(tenantId, "ola-" + suffix, "Ola", TenantRole.OWNER).user().id();
        amy = new AuthenticatedUser(amyId, "amy-" + suffix, tenantId, TenantRole.MEMBER);
        ben = new AuthenticatedUser(benId, "ben-" + suffix, tenantId, TenantRole.MEMBER);
        owner = new AuthenticatedUser(ownerId, "ola-" + suffix, tenantId, TenantRole.OWNER);

        project = projectService.createProject(amy, "admins-" + suffix, "").id();
        projectService.addMember(amy, project, benId, ProjectRole.ADMIN);
    }

    @Test
    @DisplayName("an owner demoting the other admin waits for the first demotion, then is refused as the last admin")
    void ownerDemotionWaitsAndIsRefused() throws Exception {
        CompletableFuture<ProjectMember> second = whileFirstHeldOpen(
                () -> projectService.setMemberRole(amy, project, benId, ProjectRole.VIEWER),
                () -> projectService.setMemberRole(owner, project, amyId, ProjectRole.VIEWER));

        assertThat(second).failsWithin(Duration.ofSeconds(30))
                .withThrowableOfType(ExecutionException.class)
                .havingCause()
                .isInstanceOf(ConflictException.class)
                .withMessageContaining("last admin");
        assertOnlyAdminIs(amyId);
    }

    @Test
    @DisplayName("two admins demoting each other at once: the second is no longer an admin when its turn comes")
    void mutualDemotionLeavesOneAdmin() throws Exception {
        CompletableFuture<ProjectMember> second = whileFirstHeldOpen(
                () -> projectService.setMemberRole(amy, project, benId, ProjectRole.VIEWER),
                () -> projectService.setMemberRole(ben, project, amyId, ProjectRole.VIEWER));

        assertThat(second).failsWithin(Duration.ofSeconds(30))
                .withThrowableOfType(ExecutionException.class)
                .havingCause()
                .isInstanceOf(ProjectRoleRequiredException.class);
        assertOnlyAdminIs(amyId);
    }

    /**
     * Runs {@code first} in a transaction held open after it returns, starts {@code second}, checks
     * that the second waits on the first, then lets the first commit.
     */
    private CompletableFuture<ProjectMember> whileFirstHeldOpen(Runnable first,
                                                                java.util.function.Supplier<ProjectMember> second)
            throws Exception {
        CountDownLatch firstDone = new CountDownLatch(1);
        CountDownLatch releaseFirst = new CountDownLatch(1);
        TransactionTemplate tx = new TransactionTemplate(transactionManager);
        CompletableFuture<Void> held = CompletableFuture.runAsync(() -> tx.executeWithoutResult(status -> {
            first.run();
            firstDone.countDown();
            try {
                releaseFirst.await(30, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }));
        assertThat(firstDone.await(30, TimeUnit.SECONDS)).isTrue();

        CompletableFuture<ProjectMember> secondRun = CompletableFuture.supplyAsync(second);
        // The lock makes the second change wait while the first holds the project row.
        Thread.sleep(Duration.ofSeconds(1));
        boolean finishedEarly = secondRun.isDone();
        releaseFirst.countDown();
        held.get(30, TimeUnit.SECONDS);
        assertThat(finishedEarly).as("the second change waited for the first").isFalse();
        return secondRun;
    }

    private void assertOnlyAdminIs(UUID userId) {
        assertThat(projectService.listMembers(amy, project))
                .filteredOn(m -> m.role() == ProjectRole.ADMIN)
                .extracting(ProjectMember::userId).containsExactly(userId);
    }
}
