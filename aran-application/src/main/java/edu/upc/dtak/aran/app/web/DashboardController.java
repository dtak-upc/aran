package edu.upc.dtak.aran.app.web;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import edu.upc.dtak.aran.app.identity.CurrentUserResolver;
import edu.upc.dtak.aran.app.web.dto.DashboardDtos.AttentionItemDto;
import edu.upc.dtak.aran.app.web.dto.DashboardDtos.DashboardSummary;
import edu.upc.dtak.aran.app.web.dto.DashboardDtos.ProjectSchema;
import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.DatasetStatus;
import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.GraphVersionPort;
import edu.upc.dtak.aran.core.domain.Project;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.service.IntegrationModelService;
import edu.upc.dtak.aran.core.service.ProjectService;
import edu.upc.dtak.aran.core.service.WorkspaceStatusService;
import edu.upc.dtak.aran.core.service.WorkspaceStatusService.DatasetPlacement;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.ArrayList;
import java.util.List;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * The dashboard's read model: counts the system can actually derive, and what is waiting on a
 * person ({@link WorkspaceStatusService}). Recent activity is {@code GET /api/activity}'s.
 *
 * <p>Counts are computed by walking the existing tenant-scoped ports rather
 * than with dedicated COUNT queries. That is a handful of queries per load and
 * is fine at present scale; when a tenant has enough projects for it to hurt,
 * the fix is count methods on the ports, not caching a number the UI then has
 * to trust.
 */
@Tag(name = "Dashboard")
@RestController
@RequestMapping("/api/dashboard")
@NullMarked
public class DashboardController {

    private final ProjectService projectService;
    private final DataRepositoryRepository repositories;
    private final DatasetRepository datasets;
    private final GraphStore graphStore;
    private final GraphVersionPort versions;
    private final WorkspaceStatusService status;
    private final CurrentUserResolver currentUser;
    private final IntegrationModelService models;

    public DashboardController(ProjectService projectService,
                               DataRepositoryRepository repositories,
                               DatasetRepository datasets,
                               GraphStore graphStore,
                               GraphVersionPort versions,
                               WorkspaceStatusService status,
                               CurrentUserResolver currentUser,
                               IntegrationModelService models) {
        this.projectService = projectService;
        this.repositories = repositories;
        this.datasets = datasets;
        this.graphStore = graphStore;
        this.versions = versions;
        this.status = status;
        this.currentUser = currentUser;
        this.models = models;
    }

    @Operation(operationId = "getDashboardSummary")
    @GetMapping("/summary")
    public DashboardSummary summary() {
        AuthenticatedUser caller = currentUser.require();
        TenantContext tenant = caller.tenant();

        List<Project> visibleProjects = projectService.listReadableProjects(caller).stream()
                .map(ProjectService.ReadableProject::project).toList();

        int repositoryCount = 0;
        int datasetCount = 0;
        int readyDatasetCount = 0;
        List<DatasetPlacement> placements = new ArrayList<>();
        for (Project project : visibleProjects) {
            List<DataRepository> projectRepos = repositories.findAllByProject(tenant, project.id());
            repositoryCount += projectRepos.size();
            for (DataRepository repo : projectRepos) {
                List<Dataset> repoDatasets = datasets.findAllByRepository(tenant, repo.id());
                datasetCount += repoDatasets.size();
                for (Dataset dataset : repoDatasets) {
                    placements.add(new DatasetPlacement(project, repo, dataset));
                    // Compared as the enum it is. This read `"READY".equals(bootstrapStatus())`,
                    // left over from when the column was a String, so the count was 0 for every
                    // tenant — a wrong number that reads as an empty install rather than a bug.
                    if (dataset.bootstrapStatus() == DatasetStatus.READY) {
                        readyDatasetCount++;
                    }
                }
            }
        }

        // Each project has its own live schema and numbers its own versions, so each project's
        // pair is reported beside its id: the client reads the one it works in. A compiled draft
        // nobody has promoted is the one first-run step the other counts cannot see (J1-F2), and
        // only a project's newest version can be it: an older draft was superseded, not left
        // waiting. The attention list names each project's waiting draft.
        List<ProjectSchema> schemas = new ArrayList<>();
        List<GraphVersion> waiting = new ArrayList<>();
        for (Project project : visibleProjects) {
            GraphVersion active = graphStore.currentVersion(tenant, project.id());
            @Nullable GraphVersion draft = versions.findLatest(tenant, project.id())
                    .filter(latest -> "DRAFT".equals(latest.status()))
                    .filter(latest -> active == null || latest.versionNumber() > active.versionNumber())
                    // A newest draft can still be refused: a compile that failed after it
                    // superseded the draft before it. Home must not invite a promote that is refused.
                    .filter(latest -> models.promoteRefusal(tenant, latest).isEmpty())
                    .orElse(null);
            if (draft != null) {
                waiting.add(draft);
            }
            schemas.add(new ProjectSchema(project.id(),
                    active == null ? null : active.versionNumber(),
                    draft == null ? null : draft.versionNumber()));
        }

        WorkspaceStatusService.Status workspace = status.statusOf(caller, visibleProjects, placements, waiting);

        return new DashboardSummary(
                visibleProjects.size(),
                repositoryCount,
                datasetCount,
                readyDatasetCount,
                schemas,
                workspace.enrolledDatasets(),
                workspace.acceptedAlignments(),
                workspace.attention().stream().map(AttentionItemDto::from).toList(),
                workspace.attentionTotal());
    }
}
