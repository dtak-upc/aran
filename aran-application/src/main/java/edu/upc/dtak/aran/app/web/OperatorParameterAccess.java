package edu.upc.dtak.aran.app.web;

import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.identity.ProjectAccess;
import edu.upc.dtak.aran.core.operator.Operator;
import edu.upc.dtak.aran.core.service.ProjectRoleRequiredException;
import edu.upc.dtak.aran.core.service.ResourceNotFoundException;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import edu.upc.dtak.aran.core.util.Ids;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.springframework.stereotype.Component;

/**
 * The project gate for the operator API's parameters. An operator looks a dataset up by tenant
 * only, so without this a member of one project could bootstrap, profile or join another
 * project's dataset by naming its id. The rule is the REST routes' own ({@link ProjectAccess}): a
 * dataset belongs to its repository's project, a project the caller may not read answers the same
 * 404 as one that does not exist, and an operation that changes ({@link Operator#publicOperations})
 * needs an editor or admin of every project its parameters name.
 */
@Component
@NullMarked
class OperatorParameterAccess {

    /** Parameters that name a dataset. A callable operation may declare no other such name. */
    static final Set<String> DATASET_PARAMETERS = Set.of("datasetId", "datasetIdA", "datasetIdB");

    /** Parameters that name a project; {@code submit} files the job under it. */
    static final Set<String> PROJECT_PARAMETERS = Set.of("projectId");

    /** The refusal of a project parameter that is missing or is not an id, worded the same both ways. */
    static final String PROJECT_REQUIRED = "A project is required: pass projectId, the id of a project you"
            + " can read.";

    /**
     * Parameters that name a lake snapshot. A snapshot carries no project of its own, and a query
     * plan prints every snapshot id of the tenant's active schema, so one is accepted only as the
     * current snapshot of the {@code datasetId} in the same request, which the dataset rule gates.
     */
    static final Set<String> SNAPSHOT_PARAMETERS = Set.of("snapshotId");

    private final DatasetRepository datasets;
    private final DataRepositoryRepository repositories;
    private final ProjectAccess projectAccess;

    OperatorParameterAccess(DatasetRepository datasets, DataRepositoryRepository repositories,
                            ProjectAccess projectAccess) {
        this.datasets = datasets;
        this.repositories = repositories;
        this.projectAccess = projectAccess;
    }

    /**
     * @param need what the operation declares it needs of the projects it names
     * @throws ResourceNotFoundException when a parameter names a dataset or project the caller
     *         cannot read, a dataset id that is not one, or a snapshot that is not the named
     *         dataset's current one
     * @throws ProjectRoleRequiredException when the operation changes and the caller reads a
     *         named project without being one of its editors or admins
     * @return the one project the parameters name, through a dataset or a project id; null when
     *         they name none
     * @throws IllegalArgumentException when a snapshot is named without its dataset, a project
     *         parameter is not an id, or the parameters name more than one project
     */
    @Nullable UUID requireAccess(AuthenticatedUser caller, Map<String, String> parameters,
                                 ProjectAccess.Need need) {
        Set<UUID> named = new java.util.HashSet<>();
        parameters.forEach((name, value) -> {
            if (value == null || value.isBlank()) {
                return;
            }
            if (DATASET_PARAMETERS.contains(name)) {
                named.add(requireDataset(caller, value, need).projectId());
            } else if (SNAPSHOT_PARAMETERS.contains(name)) {
                requireDatasetsSnapshot(caller, value, parameters.get("datasetId"), need);
            } else if (PROJECT_PARAMETERS.contains(name)) {
                // Refused rather than skipped: the query engine reads the live schema of the project
                // it is given, so an id the gate let through unchecked would reach it.
                UUID projectId = Ids.parseOrNull(value);
                if (projectId == null) {
                    throw new IllegalArgumentException(PROJECT_REQUIRED);
                }
                requireProject(caller, projectId, need);
                named.add(projectId);
            }
        });
        // A project reads only its own datasets, also for a person who can read several: a join
        // discovery over two projects' datasets, or a job filed under one project for another's
        // dataset, would carry one project's data into the other.
        if (named.size() > 1) {
            throw new IllegalArgumentException(ONE_PROJECT);
        }
        return named.isEmpty() ? null : named.iterator().next();
    }

    /** The refusal of a request whose datasets and project are not all of one project. */
    static final String ONE_PROJECT = "The datasets and the project one request names must all belong to"
            + " one project: a project reads only its own datasets.";

    private void requireProject(AuthenticatedUser caller, UUID projectId, ProjectAccess.Need need) {
        switch (need) {
            case READ -> projectAccess.requireReadable(caller, projectId);
            case CHANGE -> projectAccess.requireEditable(caller, projectId);
        }
    }

    private void requireDatasetsSnapshot(AuthenticatedUser caller, String snapshotId,
                                         @Nullable String datasetIdValue, ProjectAccess.Need need) {
        if (datasetIdValue == null || datasetIdValue.isBlank()) {
            throw new IllegalArgumentException("A snapshotId is accepted only with the datasetId it"
                    + " belongs to");
        }
        Dataset dataset = requireDataset(caller, datasetIdValue, need).dataset();
        if (!snapshotId.equals(dataset.snapshotId())) {
            throw new ResourceNotFoundException("Snapshot " + snapshotId + " is not the current snapshot"
                    + " of dataset " + datasetIdValue);
        }
    }

    private record Placed(Dataset dataset, UUID projectId) {}

    private Placed requireDataset(AuthenticatedUser caller, String value, ProjectAccess.Need need) {
        UUID datasetId = Ids.parseOrNull(value);
        TenantContext tenant = caller.tenant();
        Dataset dataset = datasetId == null ? null : datasets.findById(tenant, datasetId).orElse(null);
        UUID projectId = dataset == null ? null : repositories.findById(tenant, dataset.repositoryId())
                .map(r -> r.projectId())
                .orElse(null);
        if (dataset == null || projectId == null) {
            throw new ResourceNotFoundException("Dataset not found: " + value);
        }
        try {
            requireProject(caller, projectId, need);
        } catch (ResourceNotFoundException notVisible) {
            // The project's id is not the caller's to learn; the dataset is simply not found.
            throw new ResourceNotFoundException("Dataset not found: " + value);
        }
        return new Placed(dataset, projectId);
    }
}
