package edu.upc.dtak.aran.operators.queryengine;

import edu.upc.dtak.aran.core.domain.BuildProvenance;
import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRefreshRepository;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.RelationalDatabaseRepository;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import edu.upc.dtak.aran.operators.queryengine.SourceResolver.LeafRead;
import edu.upc.dtak.aran.operators.queryengine.SourceResolver.Snapshot;
import edu.upc.dtak.aran.operators.queryengine.plan.PlanScans;
import org.apache.calcite.rel.RelNode;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Function;

/**
 * What the query engine knows about a dataset's access paths, read from its row, its repository
 * and its refresh row: the access mode a source is read with before placement, whether it is
 * dual-access, the placement decision among a plan's dual-access leaves, the catalog's per-source
 * facts and a build's provenance. One home, so the plan view, the catalog, placement and the
 * provenance record answer "is this dataset live?" from the same rule as the resolver.
 */
@NullMarked
final class DatasetAccess {

    private static final Logger log = LoggerFactory.getLogger(DatasetAccess.class);

    private final DatasetRepository datasetRepository;
    private final DataRepositoryRepository dataRepositoryRepository;
    private final @Nullable DatasetRefreshRepository datasetRefreshRepository;
    private final PlacementConfig placementConfig;

    DatasetAccess(DatasetRepository datasetRepository,
                  DataRepositoryRepository dataRepositoryRepository,
                  @Nullable DatasetRefreshRepository datasetRefreshRepository,
                  PlacementConfig placementConfig) {
        this.datasetRepository = datasetRepository;
        this.dataRepositoryRepository = dataRepositoryRepository;
        this.datasetRefreshRepository = datasetRefreshRepository;
        this.placementConfig = placementConfig;
    }

    /**
     * The build's provenance document ({@link BuildProvenance}): the datasets the plan reads, each
     * live or from a copy (and which copy, and when it was taken), and the planner's own account of
     * whether it ran out of budget. Fail-open: a lookup that fails yields
     * {@link BuildProvenance#unavailableDocument} instead of an exception, so the product is built
     * all the same — recording what happened must never decide whether it does — and its record says
     * it could not be made, rather than leaving the previous build's account standing over rows it
     * did not read (UD2.B2).
     *
     * <p>What a leaf says is what the resolver <em>did</em> ({@code reads}, recorded as it bound
     * each dataset): placement's forced snapshot leaf is the dataset ROW's copy, a failure that made
     * the resolver fail open is named in the leaf's reason, and a read the resolver never made for a
     * leaf falls back to what it would have been told — a placement decision, else the
     * {@link SourceAccess} default ({@link #defaultAccess}, the plan view's own definition), with a
     * snapshot-served leaf reading the copy the ACTIVE graph pinned.
     */
    String buildProvenance(
            TenantContext tenant, MappingCatalog cat, RelNode optimized,
            edu.upc.dtak.aran.operators.queryengine.plan.Planning planning,
            Map<String, edu.upc.dtak.aran.operators.queryengine.plan.PlacementDecider.Decision> placement,
            Map<String, Snapshot> snapshots, Map<String, LeafRead> reads) {
        try {
            List<String> datasets = PlanScans.leafDatasets(PlanScans.of(optimized, cat, Map.of()));
            List<UUID> ids = new ArrayList<>();
            for (String ds : datasets) {
                try {
                    ids.add(UUID.fromString(ds));
                } catch (IllegalArgumentException ignored) {
                    // not a dataset id: reported as unknown below
                }
            }
            Map<UUID, java.time.Instant> attached = datasetRepository.snapshotTimes(tenant, ids);
            List<BuildProvenance.Leaf> leaves = new ArrayList<>();
            for (String ds : datasets) {
                leaves.add(provenanceLeaf(tenant, ds, placement.get(ds), snapshots, attached, reads.get(ds)));
            }
            return new BuildProvenance(planningAccount(planning), leaves).toJson();
        } catch (Exception e) {
            log.warn("Build provenance could not be recorded; the product is built without it", e);
            return BuildProvenance.unavailableDocument(
                    "the datasets this build read could not be looked up when it was recorded");
        }
    }

    /** The optimizer's account in the shape the document stores — core's own record, so the names cannot drift. */
    private static BuildProvenance.Planning planningAccount(
            edu.upc.dtak.aran.operators.queryengine.plan.Planning planning) {
        return BuildProvenance.Planning.of(planning.degradation().name(),
                planning.tripped() == null ? null : planning.tripped().name(),
                planning.productions(), planning.budget());
    }

    private BuildProvenance.Leaf provenanceLeaf(
            TenantContext tenant, String datasetId,
            edu.upc.dtak.aran.operators.queryengine.plan.PlacementDecider.@Nullable Decision decision,
            Map<String, Snapshot> snapshots, Map<UUID, java.time.Instant> attached,
            @Nullable LeafRead actual) {
        try {
            Dataset dataset = datasetRow(tenant, datasetId).orElse(null);
            if (dataset == null) {
                return BuildProvenance.Leaf.unknown(datasetId);
            }
            DataRepository repo = repositoryOf(tenant, dataset);
            String repoName = repo == null ? null : repo.name();
            String reason = decision != null ? decision.reason() : null;
            if (actual != null) {
                // What the resolver bound, which can differ from the decision it was handed: the
                // deviation is part of the account, in the leaf's own reason.
                String why = reason == null ? actual.note()
                        : actual.note() == null ? reason : reason + "; " + actual.note();
                if (BuildProvenance.LIVE.equals(actual.access())) {
                    return new BuildProvenance.Leaf(datasetId, dataset.name(), repoName, BuildProvenance.LIVE,
                            null, null, why);
                }
                String read = actual.snapshotId();
                java.time.Instant copyAt = read != null && read.equals(dataset.snapshotId())
                        ? rowCopyTime(tenant, dataset, attached.get(dataset.id())) : null;
                return new BuildProvenance.Leaf(datasetId, dataset.name(), repoName, BuildProvenance.COPY,
                        read, copyAt, why);
            }
            // The resolver made no read for this leaf: say what it would have been told.
            String mode = decision != null ? decision.chosen() : defaultAccess(dataset, repo);
            if ("FEDERATED".equals(mode)) {
                return new BuildProvenance.Leaf(datasetId, dataset.name(), repoName, BuildProvenance.LIVE,
                        null, null, reason);
            }
            if (!"MATERIALIZED".equals(mode)) {
                return new BuildProvenance.Leaf(datasetId, dataset.name(), repoName, BuildProvenance.UNKNOWN,
                        null, null, reason);
            }
            Snapshot pinned = snapshots.get(datasetId);
            String served = decision != null ? dataset.snapshotId() : pinned == null ? null : pinned.snapshotId();
            // The row's copy has a recorded age; a pin the row has since moved past does not.
            java.time.Instant copyAt = served != null && served.equals(dataset.snapshotId())
                    ? rowCopyTime(tenant, dataset, attached.get(dataset.id())) : null;
            return new BuildProvenance.Leaf(datasetId, dataset.name(), repoName, BuildProvenance.COPY,
                    served, copyAt, reason);
        } catch (Exception e) {
            log.debug("Provenance of dataset {} could not be read — reported as unknown", datasetId, e);
            return BuildProvenance.Leaf.unknown(datasetId);
        }
    }

    /** When the dataset row's current copy was taken: the later of its attach and its last refresh. */
    private java.time.@Nullable Instant rowCopyTime(TenantContext tenant, Dataset dataset,
                                                    java.time.@Nullable Instant attachedAt) {
        java.time.Instant refreshedAt = datasetRefreshRepository == null ? null
                : datasetRefreshRepository.findByDataset(tenant, dataset.id())
                        .map(edu.upc.dtak.aran.core.domain.DatasetRefresh::lastRefreshAt).orElse(null);
        if (attachedAt == null) {
            return refreshedAt;
        }
        return refreshedAt != null && refreshedAt.isAfter(attachedAt) ? refreshedAt : attachedAt;
    }

    // ── physical placement (λ, Option A) ──

    /**
     * The per-query placement decision for every dual-access dataset the optimized plan touches:
     * snapshot leaf or live leaf, chosen by transfer-aware cost ({@link PlacementDecider}),
     * legality decided here first — <b>freshness gates legality, cost picks among legal
     * plans</b>. Fail-open: any error returns the empty map and every dataset keeps its
     * {@code SourceAccess} default, so placement can degrade a plan, never break a query.
     */
    Map<String, edu.upc.dtak.aran.operators.queryengine.plan.PlacementDecider.Decision>
            decidePlacement(TenantContext tenant, RelNode optimized) {
        if (!placementConfig.enabled()) {
            return Map.of();
        }
        try {
            Map<String, edu.upc.dtak.aran.operators.queryengine.plan.PlacementDecider.Candidate>
                    candidates = dualAccessCandidates(tenant,
                            edu.upc.dtak.aran.operators.queryengine.plan.PlacementDecider
                                    .leafDatasets(optimized));
            if (candidates.isEmpty()) {
                return Map.of();
            }
            return edu.upc.dtak.aran.operators.queryengine.plan.PlacementDecider.decide(
                    optimized, candidates,
                    placementConfig.liveLambda(), placementConfig.localLambda());
        } catch (Exception e) {
            log.warn("Placement decision failed — every dataset keeps its default access mode", e);
            return Map.of();
        }
    }

    /**
     * Which of the PLAN's datasets hold both paths: a maintained lake copy on the dataset ROW —
     * the artifact a forced snapshot leaf actually serves and the legality gate measures — AND a
     * live upstream the resolver can dial. Today that is exactly one shape: a table imported
     * from a relational repository whose {@code federated} flag is on and whose engine has a
     * scanner (the import keeps {@code dataset.name()} = the remote relation). Object-storage
     * and Iceberg copies are NOT candidates: their bootstrap-over-the-copy overwrites the
     * live-path graph facts ({@code nx:iterator} becomes {@code "row"}), so both paths never
     * coexist — registered, not forgotten. Probes only {@code datasetIds} (the plan's own
     * leaves), so the cost is proportional to the query, not the tenant.
     */
    private Map<String, edu.upc.dtak.aran.operators.queryengine.plan.PlacementDecider.Candidate>
            dualAccessCandidates(TenantContext tenant, java.util.Set<String> datasetIds) {
        Map<String, edu.upc.dtak.aran.operators.queryengine.plan.PlacementDecider.Candidate> out =
                new LinkedHashMap<>();
        for (String dsRaw : datasetIds) {
            try {
                Dataset dataset = datasetRow(tenant, dsRaw).orElse(null);
                if (dataset == null || !hasLakeCopy(dataset)) {
                    continue; // no row copy — the live path is the only path, nothing to decide
                }
                DataRepository repo = repositoryOf(tenant, dataset);
                if (!isDualAccess(dataset, repo)) {
                    continue; // no live path — the copy is the only path, nothing to decide
                }
                out.put(dsRaw, snapshotLegality(tenant, dataset.id(), dsRaw));
            } catch (Exception ex) {
                log.debug("Dual-access probe failed for dataset {} — default access keeps",
                        dsRaw, ex);
            }
        }
        return out;
    }

    /**
     * Whether this dataset's lake copy may legally serve a query — the freshness gate, decided
     * from the copy's own declared {@code RefreshPolicy}, never from cost:
     *
     * <ul>
     *   <li>{@code Every(interval)}, refreshed within {@code staleGraceFactor × interval} (one
     *       skipped scheduler tick tolerated — "the interval is a floor") → <b>legal</b>: the
     *       user declared a staleness bound and the system is honoring it.</li>
     *   <li>{@code Every} but stale beyond the grace bound → illegal: the promise is broken, so
     *       the copy must not silently substitute for the live source it lags.</li>
     *   <li>{@code Manual}, or no refresh row at all → illegal. On a repository whose
     *       {@code federated} flag says "serve live", a copy with no declared bound is a one-off
     *       import, not a maintained mirror — substituting it would trade declared freshness for
     *       speed without the user ever saying so. Declaring an {@code Every} policy is how a
     *       user opts a copy into placement.</li>
     * </ul>
     */
    private edu.upc.dtak.aran.operators.queryengine.plan.PlacementDecider.Candidate
            snapshotLegality(TenantContext tenant, UUID datasetId, String datasetIdRaw) {
        if (datasetRefreshRepository == null) {
            return new edu.upc.dtak.aran.operators.queryengine.plan.PlacementDecider.Candidate(
                    datasetIdRaw, false, "no refresh store wired — copy freshness unknowable");
        }
        // The gate itself is core's CopyServing — one definition, also read by a product page's
        // account of its freshness (UI Tier C1 review), so the page and the planner cannot disagree
        // on which copies may serve. Never-refreshed Every copies are illegal there too (declaring
        // the bound is not meeting it — the review finding this method once carried).
        edu.upc.dtak.aran.core.source.CopyServing serving = edu.upc.dtak.aran.core.source.CopyServing.of(
                datasetRefreshRepository.findByDataset(tenant, datasetId).orElse(null),
                java.time.Instant.now(), placementConfig.staleGraceFactor());
        return new edu.upc.dtak.aran.operators.queryengine.plan.PlacementDecider.Candidate(
                datasetIdRaw, serving.legal(), serving.reason());
    }

    /** The chosen access modes as the resolver override map — datasetId → AccessMode name. */
    static Map<String, String> accessOverrides(
            Map<String, edu.upc.dtak.aran.operators.queryengine.plan.PlacementDecider.Decision>
                    placement) {
        Map<String, String> out = new LinkedHashMap<>();
        placement.forEach((ds, d) -> out.put(ds, d.chosen()));
        return out;
    }

    /**
     * Dataset → access-mode string for plan annotation. The same SourceAccess.resolve the
     * snapshot resolver uses at execution — two answers to "is this dataset live?" would
     * let the plan view disagree with what actually ran.
     */
    private java.util.function.Function<String, String> accessLabels(TenantContext tenant) {
        java.util.Map<String, String> memo = new java.util.HashMap<>();
        return datasetId -> memo.computeIfAbsent(datasetId, ds -> {
            try {
                Dataset dataset = datasetRow(tenant, ds).orElse(null);
                if (dataset != null) {
                    return defaultAccess(dataset, repositoryOf(tenant, dataset));
                }
            } catch (Exception e) {
                log.warn("Access-mode lookup failed for dataset {} — annotating UNKNOWN", ds, e);
            }
            return "UNKNOWN";
        });
    }

    /**
     * A dataset's access mode before any placement decision. Same per-dataset signal the execution
     * resolver uses (a copied object-storage dataset has a snapshot on its row) — so neither the
     * plan view nor the catalog can call FEDERATED a source the resolver then reads MATERIALIZED,
     * or vice versa.
     */
    static edu.upc.dtak.aran.core.source.AccessMode accessMode(
            Dataset dataset, @Nullable DataRepository repo) {
        return edu.upc.dtak.aran.core.source.SourceAccess
                .resolve(repo, dataset.name(), dataset.snapshotId() != null);
    }

    /** {@link #accessMode} by name — what the plan view, the catalog and a build's provenance print. */
    private static String defaultAccess(Dataset dataset, @Nullable DataRepository repo) {
        return accessMode(dataset, repo).name();
    }

    /**
     * What the catalog says about a source's dataset (W-B4). {@link #UNKNOWN} when the row cannot
     * be read: a catalog that fails because one dataset row is missing tells the user nothing.
     */
    record SourceFacts(@Nullable String datasetName, String access, boolean dualAccess,
                               @Nullable String copyRefreshedAt) {
        static final SourceFacts UNKNOWN = new SourceFacts(null, "UNKNOWN", false, null);
    }

    /** {@link SourceFacts} per dataset id, memoised for one catalog build. */
    Function<String, SourceFacts> sourceFacts(TenantContext tenant) {
        Map<String, SourceFacts> memo = new HashMap<>();
        return datasetId -> memo.computeIfAbsent(datasetId, ds -> {
            try {
                Dataset dataset = datasetRow(tenant, ds).orElse(null);
                if (dataset == null) {
                    return SourceFacts.UNKNOWN;
                }
                DataRepository repo = repositoryOf(tenant, dataset);
                String refreshedAt = null;
                if (hasLakeCopy(dataset) && datasetRefreshRepository != null) {
                    refreshedAt = datasetRefreshRepository.findByDataset(tenant, dataset.id())
                            .map(edu.upc.dtak.aran.core.domain.DatasetRefresh::lastRefreshAt)
                            .map(java.time.Instant::toString)
                            .orElse(null);
                }
                return new SourceFacts(dataset.name(), defaultAccess(dataset, repo),
                        isDualAccess(dataset, repo), refreshedAt);
            } catch (Exception e) {
                log.warn("Catalog facts for dataset {} could not be read — reported as unknown", ds, e);
                return SourceFacts.UNKNOWN;
            }
        });
    }

    /**
     * The dataset row a catalog dataset id names. A non-UUID id throws
     * {@link IllegalArgumentException}; each caller has its own fallback for that and for a failed read.
     */
    Optional<Dataset> datasetRow(TenantContext tenant, String datasetId) {
        return datasetRepository.findById(tenant, UUID.fromString(datasetId));
    }

    @Nullable DataRepository repositoryOf(TenantContext tenant, Dataset dataset) {
        return dataRepositoryRepository.findById(tenant, dataset.repositoryId()).orElse(null);
    }

    static boolean hasLakeCopy(Dataset dataset) {
        return dataset.snapshotId() != null && !dataset.snapshotId().isBlank();
    }

    /**
     * Whether a dataset holds both paths a placement decision chooses between: a maintained lake
     * copy on its row AND a live upstream the resolver can dial — today exactly a table imported
     * from a federated relational repository whose engine has a scanner. One definition for the
     * placement candidates and the catalog's {@code dualAccess}, so the catalog cannot call a
     * source dual-access that placement never considers, or the reverse.
     */
    private static boolean isDualAccess(Dataset dataset, @Nullable DataRepository repo) {
        return hasLakeCopy(dataset)
                && repo instanceof RelationalDatabaseRepository rel && rel.federated()
                && edu.upc.dtak.aran.core.domain.drift.FederatedScanExpression
                        .forRepository(rel, dataset.name()) != null;
    }

    /**
     * As {@link #accessLabels(TenantContext)}, but a placement decision wins over the
     * {@code SourceAccess} default — the same one-decision rule the base method's javadoc pins:
     * the executor honors the chosen mode ({@link SourceResolver#snapshotResolver}'s override
     * map), so the annotation must say the same thing or the plan view lies about what ran.
     */
    java.util.function.Function<String, String> accessLabels(TenantContext tenant,
            Map<String, edu.upc.dtak.aran.operators.queryengine.plan.PlacementDecider.Decision>
                    placement) {
        java.util.function.Function<String, String> defaults = accessLabels(tenant);
        return datasetId -> {
            var decision = placement.get(datasetId);
            return decision != null ? decision.chosen() : defaults.apply(datasetId);
        };
    }
}
