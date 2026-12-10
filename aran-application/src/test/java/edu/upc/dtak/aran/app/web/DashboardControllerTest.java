package edu.upc.dtak.aran.app.web;

import edu.upc.dtak.aran.app.identity.CurrentUserResolver;
import edu.upc.dtak.aran.app.web.dto.DashboardDtos.DashboardSummary;
import edu.upc.dtak.aran.app.web.dto.DashboardDtos.ProjectSchema;
import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.DatasetStatus;
import edu.upc.dtak.aran.core.domain.FileSystemRepository;
import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.GraphVersionPort;
import edu.upc.dtak.aran.core.domain.Project;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.service.IntegrationModelService;
import edu.upc.dtak.aran.core.service.PromoteConflictException;
import edu.upc.dtak.aran.core.service.ProjectService;
import edu.upc.dtak.aran.core.service.WorkspaceStatusService;
import edu.upc.dtak.aran.core.service.WorkspaceStatusService.AttentionItem;
import edu.upc.dtak.aran.core.service.WorkspaceStatusService.AttentionKind;
import edu.upc.dtak.aran.core.service.WorkspaceStatusService.DatasetPlacement;
import edu.upc.dtak.aran.core.service.WorkspaceStatusService.Status;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * The dashboard's read model, over stubbed ports.
 *
 * <p>Exists because {@code readyDatasets} was silently 0 for every tenant: the count compared the
 * string {@code "READY"} with a {@link DatasetStatus}, which no dataset can ever equal. A number
 * that is always zero looks like an empty install rather than a bug, so nothing but an assertion
 * over a seeded mix of statuses can hold it honest.
 */
@DisplayName("Dashboard summary — the counts it derives from the ports")
class DashboardControllerTest {

    private static final UUID TENANT = UUID.fromString("11111111-0000-0000-0000-00000000000d");
    private static final UUID USER = UUID.fromString("22222222-0000-0000-0000-00000000000d");
    private static final UUID PROJECT = UUID.fromString("33333333-0000-0000-0000-00000000000d");
    private static final UUID REPO = UUID.fromString("44444444-0000-0000-0000-00000000000d");

    private final ProjectService projectService = mock(ProjectService.class);
    private final DataRepositoryRepository repositories = mock(DataRepositoryRepository.class);
    private final DatasetRepository datasets = mock(DatasetRepository.class);
    private final GraphStore graphStore = mock(GraphStore.class);
    private final GraphVersionPort versions = mock(GraphVersionPort.class);
    private final WorkspaceStatusService status = mock(WorkspaceStatusService.class);
    private final CurrentUserResolver currentUser = mock(CurrentUserResolver.class);
    private final IntegrationModelService models = mock(IntegrationModelService.class);

    private DashboardController controller;

    private static AuthenticatedUser caller() {
        return new AuthenticatedUser(USER, "subject", TENANT, TenantRole.OWNER);
    }

    private static Project project() {
        return new Project(PROJECT, TENANT, "papers", "", USER, Instant.EPOCH,
                "#000000", "PRIVATE", "ACTIVE", 0);
    }

    private static DataRepository repository() {
        return new FileSystemRepository(REPO, PROJECT, TENANT, "uploads", "");
    }

    private static Dataset dataset(String name, DatasetStatus status) {
        return new Dataset(UUID.randomUUID(), REPO, name, "", null, List.of(), null, status);
    }

    @BeforeEach
    void setUp() {
        when(currentUser.require()).thenReturn(caller());
        when(projectService.listReadableProjects(any())).thenReturn(List.of(new edu.upc.dtak.aran.core.service.ProjectService.ReadableProject(project(), edu.upc.dtak.aran.core.identity.ProjectAccess.EffectiveRole.ADMIN)));
        when(repositories.findAllByProject(any(), eq(PROJECT))).thenReturn(List.of(repository()));
        when(status.statusOf(any(), any(), any(), any())).thenReturn(new Status(0, 0, List.of(), 0));
        controller = new DashboardController(projectService, repositories, datasets, graphStore,
                versions, status, currentUser, models);
    }

    @Test
    @DisplayName("readyDatasets counts the bootstrapped ones, not zero and not all of them")
    void countsOnlyReadyDatasets() {
        when(datasets.findAllByRepository(any(), eq(REPO))).thenReturn(List.of(
                dataset("ready-one", DatasetStatus.READY),
                dataset("ready-two", DatasetStatus.READY),
                dataset("still-running", DatasetStatus.RUNNING),
                dataset("failed", DatasetStatus.FAILED),
                dataset("drifted", DatasetStatus.DRIFTED),
                // Pre-bootstrap rows carry no status at all; they are not ready either.
                dataset("never-bootstrapped", null)));

        DashboardSummary summary = controller.summary();

        assertThat(summary.datasets()).isEqualTo(6);
        assertThat(summary.readyDatasets()).isEqualTo(2);
        assertThat(summary.projects()).isEqualTo(1);
        assertThat(summary.repositories()).isEqualTo(1);
    }

    @Test
    @DisplayName("no ready dataset counts zero — the honest zero, not the accidental one")
    void countsZeroWhenNothingIsReady() {
        when(datasets.findAllByRepository(any(), eq(REPO)))
                .thenReturn(List.of(dataset("still-running", DatasetStatus.RUNNING)));

        assertThat(controller.summary().readyDatasets()).isZero();
    }

    private static GraphVersion version(int number, String status) {
        return new GraphVersion(UUID.randomUUID(), TENANT, PROJECT, number, status, Instant.EPOCH, null, null, null);
    }

    @Test
    @DisplayName("a compiled draft newer than the active version is reported, so the first-run steps can say 'promote vN' (J1-F2)")
    void reportsADraftAwaitingPromotion() {
        when(datasets.findAllByRepository(any(), eq(REPO))).thenReturn(List.of());
        when(graphStore.currentVersion(any(), any())).thenReturn(version(2, "ACTIVE"));
        when(versions.findLatest(any(), eq(PROJECT))).thenReturn(Optional.of(version(3, "DRAFT")));

        DashboardSummary summary = controller.summary();

        assertThat(summary.projectSchemas()).containsExactly(new ProjectSchema(PROJECT, 2, 3));
    }

    @Test
    @DisplayName("a draft a newer compile replaced is not reported or handed on as waiting: its promote would be refused")
    void aSupersededDraftIsNotWaiting() {
        when(datasets.findAllByRepository(any(), eq(REPO))).thenReturn(List.of());
        when(graphStore.currentVersion(any(), any())).thenReturn(version(2, "ACTIVE"));
        GraphVersion replaced = version(3, "DRAFT");
        when(versions.findLatest(any(), eq(PROJECT))).thenReturn(Optional.of(replaced));
        when(models.promoteRefusal(any(), eq(replaced))).thenReturn(Optional.of(new PromoteConflictException(
                PromoteConflictException.DRAFT_SUPERSEDED, "This draft was superseded by a newer compile.")));

        assertThat(controller.summary().projectSchemas()).containsExactly(new ProjectSchema(PROJECT, 2, null));
        verify(status).statusOf(any(), any(), any(), eq(List.of()));
    }

    @Test
    @DisplayName("no draft is reported when the newest version is the active one")
    void noDraftWhenTheLatestIsActive() {
        when(datasets.findAllByRepository(any(), eq(REPO))).thenReturn(List.of());
        GraphVersion active = version(4, "ACTIVE");
        when(graphStore.currentVersion(any(), any())).thenReturn(active);
        when(versions.findLatest(any(), eq(PROJECT))).thenReturn(Optional.of(active));

        assertThat(controller.summary().projectSchemas()).containsExactly(new ProjectSchema(PROJECT, 4, null));
    }

    private static final UUID OTHER_PROJECT = UUID.fromString("33333333-0000-0000-0000-00000000000e");

    @Test
    @DisplayName("each readable project reports its own versions beside its id, never the highest number across projects")
    void eachProjectReportsItsOwnVersions() {
        Project other = new Project(OTHER_PROJECT, TENANT, "finance", "", USER, Instant.EPOCH,
                "#000000", "PRIVATE", "ACTIVE", 0);
        when(projectService.listReadableProjects(any())).thenReturn(List.of(
                new ProjectService.ReadableProject(project(), edu.upc.dtak.aran.core.identity.ProjectAccess.EffectiveRole.ADMIN),
                new ProjectService.ReadableProject(other, edu.upc.dtak.aran.core.identity.ProjectAccess.EffectiveRole.VIEWER)));
        when(datasets.findAllByRepository(any(), eq(REPO))).thenReturn(List.of());
        // papers: v1 active and v2 waiting; finance: v7 active, nothing waiting.
        when(graphStore.currentVersion(any(), eq(PROJECT))).thenReturn(version(1, "ACTIVE"));
        when(versions.findLatest(any(), eq(PROJECT))).thenReturn(Optional.of(version(2, "DRAFT")));
        GraphVersion financeActive = new GraphVersion(UUID.randomUUID(), TENANT, OTHER_PROJECT, 7, "ACTIVE",
                Instant.EPOCH, null, null, null);
        when(graphStore.currentVersion(any(), eq(OTHER_PROJECT))).thenReturn(financeActive);
        when(versions.findLatest(any(), eq(OTHER_PROJECT))).thenReturn(Optional.of(financeActive));

        assertThat(controller.summary().projectSchemas()).containsExactly(
                new ProjectSchema(PROJECT, 1, 2),
                new ProjectSchema(OTHER_PROJECT, 7, null));
    }

    @Test
    @DisplayName("a project before its first promote reports no active version")
    void aProjectWithNothingPromoted() {
        when(datasets.findAllByRepository(any(), eq(REPO))).thenReturn(List.of());
        when(graphStore.currentVersion(any(), any())).thenReturn(null);
        when(versions.findLatest(any(), eq(PROJECT))).thenReturn(Optional.empty());

        assertThat(controller.summary().projectSchemas()).containsExactly(new ProjectSchema(PROJECT, null, null));
    }

    @Test
    @DisplayName("the status service is handed every dataset with its project and repository, and the draft only when it waits")
    void handsTheServiceWhatItWalked() {
        Dataset failed = dataset("failed", DatasetStatus.FAILED);
        when(datasets.findAllByRepository(any(), eq(REPO))).thenReturn(List.of(failed));
        GraphVersion waiting = version(3, "DRAFT");
        when(graphStore.currentVersion(any(), any())).thenReturn(version(2, "ACTIVE"));
        when(versions.findLatest(any(), eq(PROJECT))).thenReturn(Optional.of(waiting));

        controller.summary();

        @SuppressWarnings("unchecked")
        org.mockito.ArgumentCaptor<List<DatasetPlacement>> placements = org.mockito.ArgumentCaptor.forClass(List.class);
        verify(status).statusOf(any(), eq(List.of(project())), placements.capture(), eq(List.of(waiting)));
        assertThat(placements.getValue()).singleElement().satisfies(p -> {
            assertThat(p.dataset()).isEqualTo(failed);
            assertThat(p.project().id()).isEqualTo(PROJECT);
            assertThat(p.repository().id()).isEqualTo(REPO);
        });
    }

    @Test
    @DisplayName("no draft is handed on when the newest version is the active one")
    void noDraftIsHandedOn() {
        when(datasets.findAllByRepository(any(), eq(REPO))).thenReturn(List.of());
        GraphVersion active = version(4, "ACTIVE");
        when(graphStore.currentVersion(any(), any())).thenReturn(active);
        when(versions.findLatest(any(), eq(PROJECT))).thenReturn(Optional.of(active));

        controller.summary();

        verify(status).statusOf(any(), any(), any(), eq(List.of()));
    }

    @Test
    @DisplayName("the summary carries what the status service found: onboarding counts and the attention list with its total")
    void summaryCarriesTheStatus() {
        when(datasets.findAllByRepository(any(), eq(REPO))).thenReturn(List.of());
        UUID subject = UUID.randomUUID();
        when(status.statusOf(any(), any(), any(), any())).thenReturn(new Status(2, 3,
                List.of(new AttentionItem(AttentionKind.DATASET_FAILED, subject, "acm.csv", PROJECT, "papers",
                        REPO, null, null)), 7));

        DashboardSummary summary = controller.summary();

        assertThat(summary.enrolledDatasets()).isEqualTo(2);
        assertThat(summary.acceptedAlignments()).isEqualTo(3);
        assertThat(summary.attentionTotal()).isEqualTo(7);
        assertThat(summary.attention()).singleElement().satisfies(item -> {
            assertThat(item.kind()).isEqualTo(AttentionKind.DATASET_FAILED);
            assertThat(item.subjectId()).isEqualTo(subject);
            assertThat(item.projectName()).isEqualTo("papers");
            assertThat(item.repositoryId()).isEqualTo(REPO);
        });
    }
}
