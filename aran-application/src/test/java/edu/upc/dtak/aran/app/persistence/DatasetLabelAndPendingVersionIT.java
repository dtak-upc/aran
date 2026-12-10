package edu.upc.dtak.aran.app.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import edu.upc.dtak.aran.app.BaseIntegrationTest;
import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.DatasetStatus;
import edu.upc.dtak.aran.core.domain.FileSystemRepository;
import edu.upc.dtak.aran.core.domain.PendingDatasetVersion;
import edu.upc.dtak.aran.core.domain.PendingDatasetVersionRepository;
import edu.upc.dtak.aran.core.domain.Project;
import edu.upc.dtak.aran.core.domain.ProjectRepository;
import edu.upc.dtak.aran.core.domain.SnapshotReferenceRepository;
import edu.upc.dtak.aran.core.domain.Tenant;
import edu.upc.dtak.aran.core.domain.TenantRepository;
import edu.upc.dtak.aran.core.domain.User;
import edu.upc.dtak.aran.core.domain.UserRepository;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * V50 against a real PostgreSQL: the display label over the immutable identifier (UI-OD8) and the
 * held new version of an upload (J2-F23).
 */
@DisplayName("V50 — dataset display label and held versions, on Postgres")
class DatasetLabelAndPendingVersionIT extends BaseIntegrationTest {

    @Autowired ProjectRepository projects;
    @Autowired DataRepositoryRepository repositories;
    @Autowired DatasetRepository datasets;
    @Autowired PendingDatasetVersionRepository pendingVersions;
    @Autowired TenantRepository tenants;
    @Autowired UserRepository users;
    @Autowired SnapshotReferenceRepository snapshotReferences;

    @jakarta.persistence.PersistenceContext
    jakarta.persistence.EntityManager entityManager;

    private record Fixture(TenantContext ctx, UUID tenantId, UUID userId, UUID repositoryId) {}

    private Fixture fixture() {
        String suffix = UUID.randomUUID().toString().substring(0, 8);
        UUID userId = UUID.randomUUID();
        users.save(new User(userId, "sub-" + suffix, suffix + "@test.com", "Test User", Instant.now()));
        UUID tenantId = UUID.randomUUID();
        tenants.save(new Tenant(tenantId, "tenant-" + suffix, "Tenant", Instant.now()));
        TenantContext ctx = new TenantContext(tenantId.toString());
        Project project = projects.save(ctx, new Project(
                UUID.randomUUID(), tenantId, "Project-" + suffix, "", userId, Instant.now()));
        DataRepository repo = repositories.save(ctx, new FileSystemRepository(
                UUID.randomUUID(), project.id(), tenantId, "repo-" + suffix, ""));
        return new Fixture(ctx, tenantId, userId, repo.id());
    }

    private void flushAndClear() {
        entityManager.flush();
        entityManager.clear();
    }

    @Test
    @Transactional
    @DisplayName("an insert stores the label; relabel changes it; a job's save of a copy it read earlier does not put the old one back")
    void theLabelSurvivesAStaleSave() {
        Fixture f = fixture();
        UUID id = UUID.randomUUID();
        datasets.save(f.ctx(), new Dataset(id, f.repositoryId(), "acm", "", "snap-1", List.of(), null,
                DatasetStatus.READY, "ACM papers"));
        flushAndClear();
        assertThat(datasets.findById(f.ctx(), id).orElseThrow().displayLabel()).isEqualTo("ACM papers");

        // What a bootstrap or profiling job does: read the row, work for a while, save a copy.
        Dataset readByAJob = datasets.findById(f.ctx(), id).orElseThrow();
        flushAndClear();
        datasets.relabel(f.ctx(), id, "ACM papers (2026)");
        flushAndClear();
        datasets.save(f.ctx(), new Dataset(readByAJob.id(), readByAJob.repositoryId(), readByAJob.name(),
                readByAJob.description(), "snap-2", readByAJob.columns(), readByAJob.graphJson(),
                DatasetStatus.READY));
        flushAndClear();

        Dataset now = datasets.findById(f.ctx(), id).orElseThrow();
        assertThat(now.snapshotId()).isEqualTo("snap-2");
        assertThat(now.displayLabel()).as("the person's relabel, not the job's stale copy")
                .isEqualTo("ACM papers (2026)");
        assertThat(now.name()).isEqualTo("acm");

        datasets.relabel(f.ctx(), id, null);
        flushAndClear();
        assertThat(datasets.findById(f.ctx(), id).orElseThrow().shownName()).isEqualTo("acm");
    }

    @Test
    @Transactional
    @DisplayName("a held version is one row per dataset: a second replaces the first, and it dies with its dataset")
    void aHeldVersionIsOnePerDataset() {
        Fixture f = fixture();
        UUID id = UUID.randomUUID();
        datasets.save(f.ctx(), new Dataset(id, f.repositoryId(), "acm", "", "snap-1"));
        Instant at = Instant.now().truncatedTo(ChronoUnit.MILLIS);

        pendingVersions.save(f.ctx(), new PendingDatasetVersion(id, f.tenantId(), "snap-2", "acm_v2.csv", at, f.userId()));
        flushAndClear();
        pendingVersions.save(f.ctx(), new PendingDatasetVersion(id, f.tenantId(), "snap-3", "acm_v3.csv", at, f.userId()));
        flushAndClear();

        PendingDatasetVersion held = pendingVersions.find(f.ctx(), id).orElseThrow();
        assertThat(held.snapshotId()).isEqualTo("snap-3");
        assertThat(held.filename()).isEqualTo("acm_v3.csv");
        assertThat(held.uploadedBy()).isEqualTo(f.userId());
        assertThat(pendingVersions.findAll(f.ctx(), List.of(id, UUID.randomUUID()))).hasSize(1);
        assertThat(pendingVersions.find(new TenantContext(UUID.randomUUID().toString()), id))
                .as("another tenant cannot see it").isEmpty();

        datasets.delete(f.ctx(), id);
        flushAndClear();
        assertThat(pendingVersions.find(f.ctx(), id)).as("ON DELETE CASCADE").isEmpty();
    }

    @Test
    @Transactional
    @DisplayName("a held version's copy counts as referenced, so the Storage page never calls a file under review reclaimable")
    void aHeldVersionsCopyIsReferenced() {
        Fixture f = fixture();
        UUID id = UUID.randomUUID();
        datasets.save(f.ctx(), new Dataset(id, f.repositoryId(), "acm", "", "snap-1"));
        pendingVersions.save(f.ctx(), new PendingDatasetVersion(id, f.tenantId(), "snap-held", "acm_v2.csv",
                Instant.now(), f.userId()));
        flushAndClear();

        assertThat(snapshotReferences.referencedSnapshotIds(f.ctx())).contains("snap-1", "snap-held");
        assertThat(snapshotReferences.referencedSnapshotIds(new TenantContext(UUID.randomUUID().toString())))
                .as("another tenant's question does not see it").doesNotContain("snap-held");
    }

    @Test
    @Transactional
    @DisplayName("another tenant can neither read, list, delete nor overwrite a tenant's held version (C3 review)")
    void aHeldVersionIsTenantIsolated() {
        Fixture a = fixture();
        Fixture b = fixture();
        UUID id = UUID.randomUUID();
        datasets.save(a.ctx(), new Dataset(id, a.repositoryId(), "acm", "", "snap-1"));
        pendingVersions.save(a.ctx(), new PendingDatasetVersion(id, a.tenantId(), "snap-2", "acm_v2.csv",
                Instant.now(), a.userId()));
        flushAndClear();

        assertThat(pendingVersions.find(b.ctx(), id)).isEmpty();
        assertThat(pendingVersions.findAll(b.ctx(), List.of(id))).isEmpty();

        pendingVersions.delete(b.ctx(), id);
        flushAndClear();
        assertThat(pendingVersions.find(a.ctx(), id)).as("B's delete reached nothing").isPresent();

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> pendingVersions.save(b.ctx(),
                        new PendingDatasetVersion(id, b.tenantId(), "snap-evil", null, Instant.now(), b.userId())))
                .as("A's dataset id under B's tenant").isInstanceOf(IllegalArgumentException.class);
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> pendingVersions.save(b.ctx(),
                        new PendingDatasetVersion(id, a.tenantId(), "snap-evil", null, Instant.now(), b.userId())))
                .as("a row naming another tenant than the caller's").isInstanceOf(IllegalArgumentException.class);
        flushAndClear();
        assertThat(pendingVersions.find(a.ctx(), id).orElseThrow().snapshotId()).isEqualTo("snap-2");
    }

    @Test
    @Transactional
    @DisplayName("the release an apply makes deletes the held row for its own bytes only, in its own tenant (C3 review 3)")
    void deleteIfSnapshotMatchesTheBytesAndTheTenant() {
        Fixture a = fixture();
        Fixture b = fixture();
        UUID id = UUID.randomUUID();
        datasets.save(a.ctx(), new Dataset(id, a.repositoryId(), "acm", "", "snap-1"));
        pendingVersions.save(a.ctx(), new PendingDatasetVersion(id, a.tenantId(), "snap-held", null, Instant.now(), null));
        flushAndClear();

        assertThat(pendingVersions.deleteIfSnapshot(a.ctx(), id, "snap-other"))
                .as("a different version's bytes were applied: this row is not theirs to release").isFalse();
        assertThat(pendingVersions.deleteIfSnapshot(b.ctx(), id, "snap-held"))
                .as("another tenant's release reaches nothing").isFalse();
        flushAndClear();
        assertThat(pendingVersions.find(a.ctx(), id)).isPresent();

        assertThat(pendingVersions.deleteIfSnapshot(a.ctx(), id, "snap-held")).isTrue();
        flushAndClear();
        assertThat(pendingVersions.find(a.ctx(), id)).isEmpty();
        assertThat(pendingVersions.deleteIfSnapshot(a.ctx(), id, "snap-held")).as("nothing left to release").isFalse();
    }

    @Test
    @Transactional
    @DisplayName("discarding a held version deletes its row and nothing else")
    void discardDeletesTheRow() {
        Fixture f = fixture();
        UUID id = UUID.randomUUID();
        datasets.save(f.ctx(), new Dataset(id, f.repositoryId(), "acm", "", "snap-1"));
        pendingVersions.save(f.ctx(), new PendingDatasetVersion(id, f.tenantId(), "snap-2", null, Instant.now(), null));
        flushAndClear();

        pendingVersions.delete(f.ctx(), id);
        flushAndClear();

        assertThat(pendingVersions.find(f.ctx(), id)).isEmpty();
        assertThat(datasets.findById(f.ctx(), id)).isPresent();
    }
}
