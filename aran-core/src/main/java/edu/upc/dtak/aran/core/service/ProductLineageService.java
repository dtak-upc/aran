package edu.upc.dtak.aran.core.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.domain.DataProduct;
import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRefresh;
import edu.upc.dtak.aran.core.domain.DatasetRefreshRepository;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.GraphVersionPort;
import edu.upc.dtak.aran.core.operator.OperatorOrchestrator;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.source.CopyServing;
import edu.upc.dtak.aran.core.source.DatasetAccessMode;
import edu.upc.dtak.aran.core.source.RefreshPolicy;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import edu.upc.dtak.aran.core.util.Ids;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

/**
 * What a data product reads, and which products read what (UI Tier C1) — the "Schema / Used by"
 * facts of the object pages, answered by the query engine without executing anything.
 *
 * <ul>
 *   <li>{@link #sources}: the datasets one product's plan reads ({@code rewrite-oql}'s
 *       {@code leafDatasets}), each with how it is read and how old its copy is — so a VIRTUAL
 *       product is called "live" only when every leaf is read live, and a month-old upload says so
 *       (audit J6-F2).</li>
 *   <li>{@link #references}: for many products at once, the classes and datasets each one's OQL
 *       names ({@code oql-references}: one catalog read, lowering only — never Volcano, P1) — the
 *       reverse lookup behind a dataset's and a class's "Used by" (J2-F14, J4-F19).</li>
 * </ul>
 */
@Service
@NullMarked
public class ProductLineageService {

    private static final ObjectMapper JSON = new ObjectMapper();

    /**
     * The {@code rewrite-oql} parameter that asks the engine to also name the snapshot the ACTIVE
     * graph pins for each leaf ({@code leafSnapshots}). Internal to Aran: the public operator API
     * refuses it ({@code Operator.internalParameters}).
     */
    public static final String WITH_LEAF_SNAPSHOTS = "withLeafSnapshots";

    /**
     * The engine's answers that are facts about the product: its query was refused (a parse error,
     * a name the active schema does not have), or there is no promoted schema to plan it against.
     * Any other failure — the engine erred, Fuseki was unreachable — is a read that failed and is
     * thrown, so the page offers Retry instead of calling a sound definition broken (review 2 of C1).
     */
    private static final java.util.Set<String> PLAN_REFUSALS = java.util.Set.of("INVALID_OQL", "NO_SCHEMA");

    private final DataProductService products;
    private final OperatorOrchestrator orchestrator;
    private final DatasetRepository datasets;
    private final DataRepositoryRepository repositories;
    private final DatasetRefreshRepository refreshes;
    /** Names the ACTIVE schema version a snapshot-served read is pinned at. */
    private final GraphVersionPort graphVersions;
    /** The placement switch and grace factor the query engine reads ({@code aran.query.placement.*}). */
    private final boolean placementEnabled;
    private final double staleGraceFactor;
    private final Clock clock;

    /** The shipped placement defaults — what tests assemble. */
    public ProductLineageService(DataProductService products, OperatorOrchestrator orchestrator,
                                 DatasetRepository datasets, DataRepositoryRepository repositories,
                                 DatasetRefreshRepository refreshes, GraphVersionPort graphVersions) {
        this(products, orchestrator, datasets, repositories, refreshes, graphVersions, true, 2.0,
                Clock.systemUTC());
    }

    @org.springframework.beans.factory.annotation.Autowired
    public ProductLineageService(DataProductService products, OperatorOrchestrator orchestrator,
                                 DatasetRepository datasets, DataRepositoryRepository repositories,
                                 DatasetRefreshRepository refreshes, GraphVersionPort graphVersions,
                                 @Value("${aran.query.placement.enabled:true}") boolean placementEnabled,
                                 @Value("${aran.query.placement.stale-grace-factor:2.0}") double staleGraceFactor) {
        this(products, orchestrator, datasets, repositories, refreshes, graphVersions, placementEnabled,
                staleGraceFactor, Clock.systemUTC());
    }

    ProductLineageService(DataProductService products, OperatorOrchestrator orchestrator,
                          DatasetRepository datasets, DataRepositoryRepository repositories,
                          DatasetRefreshRepository refreshes, GraphVersionPort graphVersions,
                          boolean placementEnabled, double staleGraceFactor, Clock clock) {
        this.products = products;
        this.orchestrator = orchestrator;
        this.datasets = datasets;
        this.repositories = repositories;
        this.refreshes = refreshes;
        this.graphVersions = graphVersions;
        this.placementEnabled = placementEnabled;
        this.staleGraceFactor = staleGraceFactor;
        this.clock = clock;
    }

    /**
     * One dataset a product's plan reads.
     *
     * @param access    how queries read it now ({@link DatasetAccessMode}); null when its row could
     *                  not be read (deleted since the schema was promoted)
     * @param copyAt    when the copy {@code copyServes} names was taken — the later of its last
     *                  refresh and the moment the copy was attached (V49); null when it has no
     *                  copy, the copy predates the record, or a read serves a pinned copy that is
     *                  no longer the row's (its own age is not recorded anywhere)
     * @param copyHow   {@code REFRESHED} or {@code ATTACHED}, naming which of the two {@code copyAt} is
     * @param refreshEverySeconds the copy's refresh interval when it has a schedule; null for none
     * @param copyMayServe for a {@code LIVE_WITH_COPY} leaf, whether the planner may serve its copy
     *                     now ({@link CopyServing}, and placement switched on) — false means every
     *                     read of it is live whatever the copy's age; null for any other access
     * @param copyNotServedBecause when {@code copyMayServe} is false, which rule said so: {@code
     *                     PLACEMENT_OFF} (placement is switched off on this deployment), or the
     *                     gate's own {@link CopyServing.Verdict} — {@code NO_SCHEDULE}, {@code
     *                     NEVER_REFRESHED} or {@code STALE}. The page words it; it no longer guesses
     *                     (review 2 of C1). Null when the copy may serve, or for any other access
     * @param copyServes   which artifact {@code copyAt} measures, so the age names what it is the
     *                     age of: {@code PINNED} — a snapshot-served leaf, which every read and
     *                     build serves from the copy the ACTIVE schema graph pinned at the last
     *                     promote, whatever the dataset row's copy has become since; {@code ROW} —
     *                     a dual-access leaf, where the placement gate measures and a forced
     *                     snapshot serves the dataset row's own copy; null — nothing is read from
     *                     a copy (live, or the row is gone)
     * @param newerCopyAt  for a {@code PINNED} leaf whose row has since taken a newer copy: when it
     *                     was taken. No read serves it until the next promote pins it — so it is a
     *                     fact about the dataset, never the age of what is read. Null otherwise
     */
    public record Leaf(String datasetId, @Nullable String datasetName, @Nullable UUID repositoryId,
                       @Nullable String repositoryName, @Nullable UUID projectId,
                       @Nullable DatasetAccessMode access, @Nullable Instant copyAt, @Nullable String copyHow,
                       @Nullable Long refreshEverySeconds, @Nullable Boolean copyMayServe,
                       @Nullable String copyNotServedBecause, @Nullable String copyServes,
                       @Nullable Instant newerCopyAt) {}

    /**
     * @param planned whether the product's OQL planned against the ACTIVE schema; when it did not,
     *                {@code reason} says why and there are no leaves — a product that no longer
     *                plans reads nothing, and its page must say that rather than list stale ones
     * @param schemaVersion the ACTIVE schema version a {@code PINNED} leaf is pinned at, and
     * @param promotedAt    when it was promoted — a pinned copy was taken before then, so it is at
     *                      least that old. Both null when no leaf serves a pin, or when the
     *                      version cannot be read
     */
    public record ProductSources(boolean planned, @Nullable String reason, List<Leaf> leaves,
                                 @Nullable Integer schemaVersion, @Nullable Instant promotedAt) {}

    /**
     * The datasets this product's plan reads, with each one's access and copy age (J6-F2).
     *
     * @throws IllegalStateException when the engine failed for a reason other than refusing the
     *         product's query ({@link #PLAN_REFUSALS}) — a failed read, not a fact about the product
     */
    public ProductSources sources(TenantContext tenant, UUID projectId, UUID productId) {
        DataProduct product = products.get(tenant, projectId, productId);
        OperatorResult result = orchestrator.execute("query-engine", new OperatorRequest(
                tenant.value(), null, "rewrite-oql", Map.of("oql", product.oql(), WITH_LEAF_SNAPSHOTS, "true",
                        "projectId", product.projectId().toString())));
        if (!result.success()) {
            String reason = result.errorMessageOr(String.valueOf(result.errorCode()));
            if (!PLAN_REFUSALS.contains(result.errorCode())) {
                throw new IllegalStateException("The query engine could not plan the product to see what it reads: "
                        + reason);
            }
            return new ProductSources(false, reason, List.of(), null, null);
        }
        List<String> ids = stringArray(result.data().get("leafDatasets"));
        // A key the engine did not send is an unknown pin, never "the row's copy": the age shown is
        // the age of what a read serves or it is not shown (review 3 of C1).
        Map<String, String> pins = stringMap(result.data().get("leafSnapshots"));
        List<UUID> uuids = ids.stream().map(Ids::parseOrNull).filter(java.util.Objects::nonNull).toList();
        Map<UUID, Instant> attached = datasets.snapshotTimes(tenant, uuids);
        Map<UUID, Optional<DataRepository>> repositoryCache = new HashMap<>();
        List<Leaf> leaves = new ArrayList<>();
        for (String id : ids) {
            UUID uuid = Ids.parseOrNull(id);
            Dataset dataset = uuid == null ? null : datasets.findById(tenant, uuid).orElse(null);
            if (dataset == null) {
                leaves.add(new Leaf(id, null, null, null, null, null, null, null, null, null, null, null, null));
                continue;
            }
            DataRepository repository = repositoryCache
                    .computeIfAbsent(dataset.repositoryId(), rid -> repositories.findById(tenant, rid))
                    .orElse(null);
            // A leaf outside the product's own project is listed like a row that is gone: by id
            // only. A reader of this project may not read that one, and a schema compiled before
            // enrolment was checked per project can still name it.
            if (repository == null || !product.projectId().equals(repository.projectId())) {
                leaves.add(new Leaf(id, null, null, null, null, null, null, null, null, null, null, null, null));
                continue;
            }
            DatasetRefresh refresh = refreshes.findByDataset(tenant, dataset.id()).orElse(null);
            Instant attachedAt = dataset.snapshotId() == null ? null : attached.get(dataset.id());
            Instant refreshedAt = dataset.snapshotId() == null || refresh == null ? null : refresh.lastRefreshAt();
            Instant rowCopyAt = later(attachedAt, refreshedAt);
            Long every = refresh != null && refresh.policy() instanceof RefreshPolicy.Every e
                    ? e.interval().toSeconds() : null;
            DatasetAccessMode access = DatasetAccessMode.of(repository, dataset);
            // Which artifact the age is of. A snapshot-served leaf is read from the copy the ACTIVE
            // graph pinned at the last promote — QueryEngineOperator's resolver default — and a
            // refresh or re-import moves the row's copy without moving the pin, so the row's age
            // is the age of a copy no read uses unless the two are the same snapshot. A dual-access
            // leaf's served copy, when placement serves one, is the row's (the gate measures it).
            String serves = access == DatasetAccessMode.SNAPSHOT ? "PINNED"
                    : access == DatasetAccessMode.LIVE_WITH_COPY ? "ROW" : null;
            Instant copyAt = rowCopyAt;
            Instant newerCopyAt = null;
            if ("PINNED".equals(serves) && !java.util.Objects.equals(pins.get(id), dataset.snapshotId())) {
                copyAt = null;
                newerCopyAt = rowCopyAt;
            }
            String copyHow = copyAt == null ? null : copyAt.equals(refreshedAt) ? "REFRESHED" : "ATTACHED";
            // Only a dual-access leaf has a choice to make; whether its copy is one the planner may
            // serve is the placement gate's answer, not "it has a copy" (review of C1) — and why not
            // is the gate's too, never a guess on the page (review 2 of C1).
            Boolean copyMayServe = null;
            String notServed = null;
            if (access == DatasetAccessMode.LIVE_WITH_COPY) {
                CopyServing serving = CopyServing.of(refresh, clock.instant(), staleGraceFactor);
                copyMayServe = placementEnabled && serving.legal();
                notServed = !placementEnabled ? "PLACEMENT_OFF"
                        : serving.legal() ? null : serving.verdict().name();
            }
            leaves.add(new Leaf(id, dataset.name(), dataset.repositoryId(), repository.name(),
                    repository.projectId(), access, copyAt, copyHow, every, copyMayServe, notServed, serves, newerCopyAt));
        }
        // The version a pinned copy belongs to — read only when a pin is being reported.
        GraphVersion active = leaves.stream().anyMatch(l -> "PINNED".equals(l.copyServes()))
                ? graphVersions.findCurrentActive(tenant, product.projectId()).orElse(null) : null;
        return new ProductSources(true, null, leaves,
                active == null ? null : active.versionNumber(), active == null ? null : active.promotedAt());
    }

    /**
     * What one product's OQL names, as {@code oql-references} answers it.
     *
     * @param resolves false when the OQL no longer resolves against the ACTIVE schema; {@code
     *                 message} then says why and the lists are empty
     */
    public record ProductReference(UUID productId, boolean resolves, @Nullable String message,
                                   List<String> classIris, List<String> datasetIds) {}

    /**
     * The classes and datasets each product's OQL names, in one engine call. Empty when there is
     * nothing to ask, and empty when no schema is promoted (nothing can be read through one).
     *
     * @throws IllegalStateException when the engine refuses the whole call for another reason
     */
    public List<ProductReference> references(TenantContext tenant, Collection<DataProduct> of) {
        // One call per project: each product's OQL resolves against its own project's live schema.
        Map<UUID, List<DataProduct>> byProject = new java.util.LinkedHashMap<>();
        for (DataProduct product : of) {
            byProject.computeIfAbsent(product.projectId(), k -> new ArrayList<>()).add(product);
        }
        List<ProductReference> out = new ArrayList<>();
        byProject.forEach((projectId, list) -> out.addAll(references(tenant, projectId, list)));
        return out;
    }

    private List<ProductReference> references(TenantContext tenant, UUID projectId, List<DataProduct> list) {
        String oqls;
        try {
            oqls = JSON.writeValueAsString(list.stream().map(DataProduct::oql).toList());
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            throw new IllegalStateException("could not encode the products' OQL", e);
        }
        OperatorResult result = orchestrator.execute("query-engine", new OperatorRequest(
                tenant.value(), null, "oql-references", Map.of("oqls", oqls, "projectId", projectId.toString())));
        if (!result.success()) {
            if ("NO_SCHEMA".equals(result.errorCode())) {
                return List.of();
            }
            throw new IllegalStateException("The query engine could not read what the products use: "
                    + result.errorMessageOr(result.errorCode()));
        }
        JsonNode refs;
        try {
            refs = JSON.readTree(result.data().getOrDefault("references", "[]"));
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            throw new IllegalStateException("the query engine answered references that are not JSON", e);
        }
        List<ProductReference> out = new ArrayList<>();
        for (int i = 0; i < list.size(); i++) {
            JsonNode ref = refs.path(i);
            UUID productId = list.get(i).id();
            if (!"ok".equals(ref.path("status").asText())) {
                out.add(new ProductReference(productId, false,
                        ref.path("message").asText("the query does not resolve"), List.of(), List.of()));
                continue;
            }
            List<String> classIris = new ArrayList<>();
            ref.path("classes").forEach(c -> classIris.add(c.path("iri").asText()));
            List<String> datasetIds = new ArrayList<>();
            ref.path("datasetIds").forEach(d -> datasetIds.add(d.asText()));
            out.add(new ProductReference(productId, true, null, classIris, datasetIds));
        }
        return out;
    }

    private static @Nullable Instant later(@Nullable Instant a, @Nullable Instant b) {
        if (a == null) {
            return b;
        }
        if (b == null) {
            return a;
        }
        return a.isAfter(b) ? a : b;
    }

    private static List<String> stringArray(@Nullable String json) {
        if (json == null || json.isBlank()) {
            return List.of();
        }
        try {
            return List.of(JSON.readValue(json, String[].class));
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            throw new IllegalStateException("the query engine answered leafDatasets that are not a JSON array", e);
        }
    }

    private static Map<String, String> stringMap(@Nullable String json) {
        if (json == null || json.isBlank()) {
            return Map.of();
        }
        try {
            Map<String, String> out = new HashMap<>();
            JSON.readTree(json).fields().forEachRemaining(e -> out.put(e.getKey(), e.getValue().asText()));
            return out;
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            throw new IllegalStateException("the query engine answered leafSnapshots that are not a JSON object", e);
        }
    }
}
