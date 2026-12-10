package edu.upc.dtak.aran.app.web;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import edu.upc.dtak.aran.app.identity.CurrentUserResolver;
import edu.upc.dtak.aran.app.web.dto.DataRepositoryDtos.DataRepositoryResponse;
import edu.upc.dtak.aran.app.web.dto.DatasetDtos.DatasetResponse;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.service.DataRepositoryService;
import edu.upc.dtak.aran.core.service.DatasetService;
import edu.upc.dtak.aran.core.source.SingerTapCatalog;
import java.util.List;
import org.jspecify.annotations.NullMarked;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * The workspace's source lists across every project the caller can see (UI audit J8-F2, the
 * aggregate half; UI Tier C7).
 *
 * <p>The Repositories, Datasets and project-detail views listed these by asking each project for
 * its repositories and each repository for its datasets — one request per source, re-paid on
 * every visit, and a partial answer whenever one of them was slow. These two reads answer the
 * same question at once, with the same visibility (project membership) and the same wire shapes
 * as the per-project routes, so a client joins them by {@code projectId}/{@code repositoryId}
 * exactly as it joined the per-project answers. Nothing is dialed: a repository carries its last
 * recorded check, never a fresh probe (J2-F19).
 */
@Tag(name = "Datasets")
@RestController
@RequestMapping("/api")
@NullMarked
public class VisibleSourcesController {

    private final DataRepositoryService repositoryService;
    private final DatasetService datasetService;
    private final CurrentUserResolver currentUser;
    /** Only the catalogue knows which of a tap's settings are secret, and so must be masked. */
    private final SingerTapCatalog taps;

    private final DatasetResponses responses;

    public VisibleSourcesController(DataRepositoryService repositoryService,
                                    DatasetService datasetService,
                                    CurrentUserResolver currentUser,
                                    SingerTapCatalog taps,
                                    DatasetResponses responses) {
        this.repositoryService = repositoryService;
        this.datasetService = datasetService;
        this.currentUser = currentUser;
        this.taps = taps;
        this.responses = responses;
    }

    /** Every repository of every visible project, each with its last connection check. */
    @Operation(operationId = "listVisibleRepositories")
    @GetMapping("/repositories")
    public List<DataRepositoryResponse> listVisibleRepositories() {
        AuthenticatedUser caller = currentUser.require();
        return repositoryService.listVisibleRepositoriesWithLastCheck(caller).stream()
                .map(listed -> DataRepositoryResponse.from(listed.repository(), taps, listed.lastCheck()))
                .toList();
    }

    /**
     * Every dataset of every visible project's repositories, each with how it is read, its label,
     * a version held for review, and its upstream's freshness (C3, J2-F17/J2-F23).
     */
    @Operation(operationId = "listVisibleDatasets")
    @GetMapping("/datasets")
    public List<DatasetResponse> listVisibleDatasets() {
        AuthenticatedUser caller = currentUser.require();
        return responses.list(caller.tenant(),
                datasetService.listVisibleDatasets(caller).stream()
                        .map(listed -> new DatasetResponses.Row(listed.dataset(), listed.repository()))
                        .toList());
    }
}
