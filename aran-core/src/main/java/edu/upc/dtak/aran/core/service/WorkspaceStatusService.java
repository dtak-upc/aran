package edu.upc.dtak.aran.core.service;

import edu.upc.dtak.aran.core.domain.DataProduct;
import edu.upc.dtak.aran.core.domain.DataProductRepository;
import edu.upc.dtak.aran.core.domain.DataProductStatus;
import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetStatus;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.IntegrationModel;
import edu.upc.dtak.aran.core.domain.IntegrationModelRepository;
import edu.upc.dtak.aran.core.domain.IntegrationRun;
import edu.upc.dtak.aran.core.domain.ModelBundle;
import edu.upc.dtak.aran.core.domain.ModelMapping;
import edu.upc.dtak.aran.core.domain.ModelSource;
import edu.upc.dtak.aran.core.domain.Project;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * What the home page says about the state of the workspace beyond its counts (UI audit J1-F2,
 * J1-F11): how far a tenant is down the path from an empty install to a promoted schema, and which
 * objects are waiting on a person.
 *
 * <p>Derived from the state the system holds, never remembered: a failed dataset stops being
 * listed the moment a refresh makes it READY, a stale product the moment it is rebuilt, a draft
 * the moment it is promoted. Nothing here is written, so there is nothing to acknowledge or to
 * get out of date. Everything is scoped to the projects the caller can see — a member is not told
 * about an object of a project they cannot open.
 *
 * <p>The dataset walk is the caller's (the dashboard has already made it for its counts), so the
 * same datasets are not read twice.
 */
@Service
@NullMarked
public class WorkspaceStatusService {

    /** What can be waiting on a person, in the order a person should look at them. */
    public enum AttentionKind {
        DATASET_FAILED, PRODUCT_FAILED, DATASET_DRIFTED, PRODUCT_STALE, SCHEMA_DRAFT
    }

    /**
     * One object that needs a decision or a retry.
     *
     * @param subjectId   the dataset or product; null for a draft schema, which has no row a page
     *                    is named after
     * @param subjectName the object's name as a screen shows it — a dataset's display label when it
     *                    has one ({@link Dataset#shownName}, UI-OD8), its identifier otherwise; the
     *                    link goes by {@code subjectId}, never by this. For a draft, "v3"
     * @param projectId   the project it belongs to
     * @param repositoryId a dataset's repository
     * @param detail      why, when the object recorded it (a product's last error)
     * @param version     a draft's schema version number
     */
    public record AttentionItem(
            AttentionKind kind,
            @Nullable UUID subjectId,
            String subjectName,
            @Nullable UUID projectId,
            @Nullable String projectName,
            @Nullable UUID repositoryId,
            @Nullable String detail,
            @Nullable Integer version
    ) {}

    /** A dataset with where it sits — what the dashboard's walk collects. */
    public record DatasetPlacement(Project project, DataRepository repository, Dataset dataset) {}

    /**
     * @param enrolledDatasets   distinct datasets enrolled in any visible project's integration model
     * @param acceptedAlignments alignments a person accepted, across those models
     * @param attention          at most {@link #ATTENTION_LIMIT} items, most urgent first
     * @param attentionTotal     how many items there are before the cap
     */
    public record Status(int enrolledDatasets, int acceptedAlignments,
                         List<AttentionItem> attention, int attentionTotal) {}

    /** How many items the dashboard lists; the rest are counted, not dropped silently. */
    public static final int ATTENTION_LIMIT = 20;

    /** A failure sentence is for a list row; the full one is on the object's own page. */
    private static final int DETAIL_LIMIT = 240;

    private final DataProductRepository products;
    private final IntegrationModelRepository models;

    public WorkspaceStatusService(DataProductRepository products, IntegrationModelRepository models) {
        this.products = products;
        this.models = models;
    }

    /**
     * @param visibleProjects the projects the caller can see
     * @param datasets        every dataset of those projects, with its repository
     * @param waitingDrafts   per visible project, its newest schema version when that is a DRAFT
     *                        newer than the project's active one — the draft a person could promote
     */
    @Transactional(readOnly = true)
    public Status statusOf(AuthenticatedUser caller, List<Project> visibleProjects,
                           List<DatasetPlacement> datasets, List<GraphVersion> waitingDrafts) {
        TenantContext tenant = caller.tenant();
        Map<UUID, Project> visibleById = visibleProjects.stream()
                .collect(Collectors.toMap(Project::id, Function.identity(), (a, b) -> a));

        List<AttentionItem> items = new ArrayList<>();
        for (DatasetPlacement placement : datasets) {
            DatasetStatus status = placement.dataset().bootstrapStatus();
            if (status == DatasetStatus.FAILED || status == DatasetStatus.DRIFTED) {
                items.add(new AttentionItem(
                        status == DatasetStatus.FAILED ? AttentionKind.DATASET_FAILED : AttentionKind.DATASET_DRIFTED,
                        placement.dataset().id(), placement.dataset().shownName(),
                        placement.project().id(), placement.project().name(),
                        placement.repository().id(), null, null));
            }
        }
        for (Project project : visibleProjects) {
            for (DataProduct product : products.findByProject(tenant, project.id())) {
                if (product.status() == DataProductStatus.FAILED || product.status() == DataProductStatus.STALE) {
                    items.add(new AttentionItem(
                            product.status() == DataProductStatus.FAILED
                                    ? AttentionKind.PRODUCT_FAILED : AttentionKind.PRODUCT_STALE,
                            product.id(), product.name(), project.id(), project.name(), null,
                            product.status() == DataProductStatus.FAILED ? clipped(product.lastError()) : null,
                            null));
                }
            }
        }

        // The models that exist: asking for a project's bundle would create an empty one, and a
        // read of the home page must not write.
        List<IntegrationModel> visibleModels = models.findAllModels(tenant).stream()
                .filter(m -> visibleById.containsKey(m.projectId())).toList();
        Set<UUID> enrolled = new HashSet<>();
        int accepted = 0;
        for (IntegrationModel model : visibleModels) {
            ModelBundle bundle = models.load(tenant, model.projectId());
            bundle.sources().stream().map(ModelSource::datasetId).forEach(enrolled::add);
            accepted += (int) bundle.mappings().stream()
                    .filter(m -> ModelMapping.ACCEPTED.equals(m.status())).count();
        }

        for (GraphVersion draft : waitingDrafts) {
            Project project = visibleById.get(draft.projectId());
            if (project != null) {
                items.add(new AttentionItem(AttentionKind.SCHEMA_DRAFT, null, "v" + draft.versionNumber(),
                        project.id(), project.name(), null, null, draft.versionNumber()));
            }
        }

        items.sort(Comparator.comparing(AttentionItem::kind)
                .thenComparing(i -> i.projectName() == null ? "" : i.projectName())
                .thenComparing(AttentionItem::subjectName));
        List<AttentionItem> shown = items.size() > ATTENTION_LIMIT ? items.subList(0, ATTENTION_LIMIT) : items;
        return new Status(enrolled.size(), accepted, List.copyOf(shown), items.size());
    }

    private static @Nullable String clipped(@Nullable String text) {
        if (text == null || text.isBlank()) {
            return null;
        }
        String oneLine = text.strip();
        return oneLine.length() <= DETAIL_LIMIT ? oneLine : oneLine.substring(0, DETAIL_LIMIT - 1) + "…";
    }
}
