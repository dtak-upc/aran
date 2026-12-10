package edu.upc.dtak.aran.core.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetStatus;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.GraphVersionPort;
import edu.upc.dtak.aran.core.domain.IntegrationModel;
import edu.upc.dtak.aran.core.domain.IntegrationModelRepository;
import edu.upc.dtak.aran.core.domain.IntegrationRun;
import edu.upc.dtak.aran.core.domain.ModelSource;
import edu.upc.dtak.aran.core.operator.OperatorOrchestrator;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.source.DatasetAccessMode;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

/**
 * Whether queries read a dataset yet, and which copy: one answer per dataset for the dataset list.
 *
 * <p>A query over the integrated schema reads only what the project's ACTIVE version holds, and
 * reads a snapshot-held dataset from the copy that version pins. A refresh or a new upload moves
 * the dataset row's copy and leaves the pin alone; only a full rebuild that is then promoted moves
 * it. So the row cannot say what a query reads, and this asks the project's graphs (the query
 * engine's {@code dataset-reach}, since aran-core does not walk graphs) and its model.
 *
 * <p>Copies are compared by id, never by time: an incremental add carries every other dataset's
 * pin over into a new version, and a rollback puts old pins under a newer promote time.
 */
@Service
@NullMarked
public class DatasetReachService {

    private static final Logger log = LoggerFactory.getLogger(DatasetReachService.class);
    private static final ObjectMapper JSON = new ObjectMapper();

    public enum State {
        NOT_BOOTSTRAPPED, NOT_ENROLLED, NOT_COMPILED, IN_DRAFT, LIVE, LIVE_OLDER_COPY, LIVE_LEAVING, UNKNOWN
    }

    /**
     * @param versionNumber      the ACTIVE version that reads it (the LIVE states)
     * @param draftVersionNumber the DRAFT version that holds it (IN_DRAFT), or, for an earlier copy,
     *                           the draft that already pins the newest one
     * @param classes            the integrated classes it feeds in the ACTIVE version, by local name
     */
    public record DatasetReach(State state, @Nullable Integer versionNumber, @Nullable Integer draftVersionNumber,
                               List<String> classes) {
        static DatasetReach of(State state) {
            return new DatasetReach(state, null, null, List.of());
        }
    }

    /** One listed dataset and the repository it belongs to, whose project it is read in. */
    public record Listed(Dataset dataset, DataRepository repository) {}

    /** What one project's graphs hold: dataset id to pinned copy (null when read live). */
    record ProjectGraphs(@Nullable Integer activeVersionNumber, Map<String, ActiveEntry> active,
                         @Nullable Integer draftVersionNumber, Map<String, @Nullable String> draft) {}

    record ActiveEntry(@Nullable String pinnedSnapshotId, List<String> classes) {}

    private final OperatorOrchestrator orchestrator;
    private final IntegrationModelRepository models;
    private final GraphVersionPort graphVersions;

    public DatasetReachService(OperatorOrchestrator orchestrator, IntegrationModelRepository models,
                               GraphVersionPort graphVersions) {
        this.orchestrator = orchestrator;
        this.models = models;
        this.graphVersions = graphVersions;
    }

    /**
     * Each dataset's reach, read against its own repository's project only. One engine call per
     * project, whatever the number of datasets. A project whose graphs or model cannot be read
     * gives {@link State#UNKNOWN} for its datasets and never fails the list.
     */
    public Map<UUID, DatasetReach> reachOf(TenantContext tenant, List<Listed> listed) {
        Map<UUID, List<Listed>> byProject = new LinkedHashMap<>();
        listed.forEach(l -> byProject.computeIfAbsent(l.repository().projectId(), p -> new ArrayList<>()).add(l));
        Map<UUID, DatasetReach> out = new HashMap<>();
        if (byProject.isEmpty()) {
            return out;
        }
        Map<UUID, IntegrationModel> modelByProject = new HashMap<>();
        try {
            // Only models that exist: asking for a project's bundle would create an empty one, and a
            // read of a list must not write.
            models.findAllModels(tenant).forEach(m -> modelByProject.put(m.projectId(), m));
        } catch (RuntimeException e) {
            log.warn("dataset reach: the models could not be read: {}", e.getMessage());
            listed.forEach(l -> out.put(l.dataset().id(), DatasetReach.of(State.UNKNOWN)));
            return out;
        }
        byProject.forEach((projectId, rows) -> {
            Set<UUID> enrolled = new HashSet<>();
            ProjectGraphs graphs;
            try {
                IntegrationModel model = modelByProject.get(projectId);
                @Nullable GraphVersion draft = null;
                if (model != null) {
                    models.load(tenant, projectId).sources().stream().map(ModelSource::datasetId).forEach(enrolled::add);
                    draft = models.latestDraftRun(tenant, model.id())
                            .map(IntegrationRun::draftVersionId)
                            .flatMap(id -> graphVersions.findById(tenant, id))
                            // The run is a draft only while its version is: a promoted or replaced
                            // version is not waiting for anything.
                            .filter(v -> "DRAFT".equals(v.status()))
                            .orElse(null);
                }
                graphs = graphs(tenant, projectId, draft);
            } catch (RuntimeException e) {
                log.warn("dataset reach: project {} could not be read: {}", projectId, e.getMessage());
                graphs = null;
            }
            for (Listed l : rows) {
                out.put(l.dataset().id(), decide(l.dataset(), DatasetAccessMode.of(l.repository(), l.dataset()),
                        enrolled.contains(l.dataset().id()), graphs));
            }
        });
        return out;
    }

    private ProjectGraphs graphs(TenantContext tenant, UUID projectId, @Nullable GraphVersion draft) {
        Map<String, String> params = new HashMap<>();
        params.put("projectId", projectId.toString());
        if (draft != null) {
            params.put("draftVersionId", draft.id().toString());
        }
        OperatorResult result = orchestrator.execute("query-engine",
                new OperatorRequest(tenant.value(), null, "dataset-reach", params));
        if (!result.success()) {
            throw new IllegalStateException(result.errorMessageOr(String.valueOf(result.errorCode())));
        }
        try {
            JsonNode reach = JSON.readTree(String.valueOf(result.data().get("reach")));
            Map<String, ActiveEntry> active = new HashMap<>();
            reach.path("active").fields().forEachRemaining(e -> {
                List<String> classes = new ArrayList<>();
                e.getValue().path("classes").forEach(c -> classes.add(c.asText()));
                active.put(e.getKey(), new ActiveEntry(textOrNull(e.getValue().get("pinnedSnapshotId")), classes));
            });
            Map<String, @Nullable String> draftPins = new HashMap<>();
            reach.path("draft").fields().forEachRemaining(e ->
                    draftPins.put(e.getKey(), textOrNull(e.getValue().get("pinnedSnapshotId"))));
            JsonNode number = reach.get("activeVersionNumber");
            return new ProjectGraphs(number == null || number.isNull() ? null : number.asInt(), active,
                    draft == null ? null : draft.versionNumber(), draftPins);
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            throw new IllegalStateException("the query engine's dataset reach could not be read", e);
        }
    }

    private static @Nullable String textOrNull(@Nullable JsonNode node) {
        return node == null || node.isNull() ? null : node.asText();
    }

    /**
     * The one rule. {@code graphs} null means the project could not be read.
     *
     * <p>The ACTIVE version is asked first: a dataset it holds is read whatever its row says now —
     * a refresh that is running or failed leaves the promoted copy in place.
     */
    static DatasetReach decide(Dataset dataset, DatasetAccessMode access, boolean enrolled,
                               @Nullable ProjectGraphs graphs) {
        if (graphs == null) {
            return DatasetReach.of(State.UNKNOWN);
        }
        String id = dataset.id().toString();
        ActiveEntry live = graphs.active().get(id);
        if (live != null) {
            if (!enrolled) {
                return new DatasetReach(State.LIVE_LEAVING, graphs.activeVersionNumber(), null, live.classes());
            }
            // Only a dataset read from its copy alone reads the pinned one: a dataset read live, or
            // live with a copy the planner may serve, is served the row's copy when it is served one.
            if (access == DatasetAccessMode.SNAPSHOT && live.pinnedSnapshotId() != null
                    && !live.pinnedSnapshotId().equals(dataset.snapshotId())) {
                boolean draftHasNewest = graphs.draft().containsKey(id)
                        && Objects.equals(graphs.draft().get(id), dataset.snapshotId());
                return new DatasetReach(State.LIVE_OLDER_COPY, graphs.activeVersionNumber(),
                        draftHasNewest ? graphs.draftVersionNumber() : null, live.classes());
            }
            return new DatasetReach(State.LIVE, graphs.activeVersionNumber(), null, live.classes());
        }
        DatasetStatus status = dataset.bootstrapStatus();
        if (status != DatasetStatus.READY && status != DatasetStatus.DRIFTED) {
            return DatasetReach.of(State.NOT_BOOTSTRAPPED);
        }
        if (graphs.draft().containsKey(id)) {
            return new DatasetReach(State.IN_DRAFT, null, graphs.draftVersionNumber(), List.of());
        }
        return DatasetReach.of(enrolled ? State.NOT_COMPILED : State.NOT_ENROLLED);
    }
}
