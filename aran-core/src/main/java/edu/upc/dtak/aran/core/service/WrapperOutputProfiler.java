package edu.upc.dtak.aran.core.service;

import edu.upc.dtak.aran.core.domain.ColumnProfile;
import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.ModelSource;
import edu.upc.dtak.aran.core.domain.WrapperSqlValidator;
import edu.upc.dtak.aran.core.operator.OperatorOrchestrator;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.service.IntegrationModelService.CompiledWrapperFact;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Phase 3B (Task 3): the compile tail's wrapper-output profiling, for {@link
 * IntegrationModelService}'s two compile paths — over a dataset's lake snapshot, or, for a
 * dataset served federated, over the same live binding queries use.
 */
@NullMarked
final class WrapperOutputProfiler {

    // The service's category, not this class's: these WARNs were always the compile tail's, and
    // whoever filters or captures the service's log keeps seeing them.
    private static final Logger log = LoggerFactory.getLogger(IntegrationModelService.class);

    private final GraphStore graphStore;
    private final OperatorOrchestrator orchestrator;
    private final DatasetRepository datasetRepository;
    /** Gap 2 follow-up: needed only to gate federated wrapper-output profiling (is this dataset
     * actually served federated?); null in a build (or test) assembled without the persistence
     * adapter — that path then WARN-skips. */
    private final @Nullable DataRepositoryRepository dataRepositoryRepository;

    WrapperOutputProfiler(GraphStore graphStore, OperatorOrchestrator orchestrator,
                          DatasetRepository datasetRepository,
                          @Nullable DataRepositoryRepository dataRepositoryRepository) {
        this.graphStore = graphStore;
        this.orchestrator = orchestrator;
        this.datasetRepository = datasetRepository;
        this.dataRepositoryRepository = dataRepositoryRepository;
    }

    /**
     * After a successful compile, invoke wrapper-output profiling (query-engine's {@code profile}
     * operation, {@code subject=WRAPPER_OUTPUT}) for every source class in the just-compiled draft
     * whose verdict is NOT EXPANDED — today, simply every class the draft carries no
     * {@code nx:wrapperExpansion}{@code =EXPANDED} triple for, i.e. every OPAQUE one.
     *
     * <p>Reads the DRAFT graph directly ({@link GraphStore#readVersion}), not the active promoted
     * graph {@code MappingCatalogOperator} serves: a compile produces a draft that has not
     * necessarily been promoted yet, and profiling should not wait on that — by the time someone
     * promotes it, the evidence should already be there.
     *
     * <p>Every failure along the way — a bad draft id, a dataset with no recorded snapshot, an
     * unreachable freyja, freyja's own 400 for an unprofilable wrapper output — is logged WARN and
     * swallowed, never rethrown. A compile must never fail, or even report a degraded result,
     * because profiling hiccuped: the compiled schema is already correct and usable without it,
     * and the next compile (or a later wrapper edit) tries again.
     */
    void afterCompile(TenantContext tenant, @Nullable UUID actor, @Nullable String draftVersionIdRaw) {
        if (draftVersionIdRaw == null || draftVersionIdRaw.isBlank()) {
            return;
        }
        List<CompiledWrapperFact> facts;
        try {
            UUID draftVersionId = UUID.fromString(draftVersionIdRaw);
            facts = IntegrationModelService.readCompiledWrapperFacts(
                    graphStore.readVersion(tenant, draftVersionId));
        } catch (RuntimeException e) {
            log.warn("Wrapper-output profiling skipped for draft '{}': {}", draftVersionIdRaw,
                    e.getMessage(), e);
            return;
        }
        // Per-fact, not around the whole loop: the loop's own body used to share one catch, so one
        // class's profiling blowing up silently starved every class after it in the same compile
        // of the profiling this call exists to trigger for them too.
        for (CompiledWrapperFact fact : facts) {
            try {
                profileOneWrapperOutput(tenant, actor, fact);
            } catch (RuntimeException e) {
                log.warn("Wrapper-output profiling failed for class '{}' (dataset '{}'): {}",
                        fact.classIri(), fact.datasetIdRaw(), e.getMessage(), e);
            }
        }
    }

    /**
     * Screens, resolves the dataset's snapshot, and invokes the profiling orchestrator for one
     * NOT-EXPANDED class. Every early return is a WARN, never an exception — see
     * {@link #afterCompile}'s own javadoc for why.
     */
    private void profileOneWrapperOutput(TenantContext tenant, @Nullable UUID actor, CompiledWrapperFact fact) {
        if (ModelSource.EXPANDED.equals(fact.expansionStatus())) {
            return; // already verified to plan over its own src_ relation; SNAPSHOT profiles suffice.
        }
        if (fact.wrapperSql().isBlank()) {
            return;
        }

        // Defence in depth, same discipline as WrapperVerifier.verify: this text is
        // about to run against a real, unrestricted DuckDB connection (via freyja/the lake), so it
        // gets the same fail-closed screen every other SQL-executing path applies here, ahead of
        // the orchestrator call, independent of whatever screening it may already have passed when
        // it was first saved (setWrapper, or a trusted bootstrap-generated wrapper).
        String forbidden = WrapperSqlValidator.findForbiddenConstruct(fact.wrapperSql());
        if (forbidden != null) {
            log.warn("Skipping wrapper-output profiling for class '{}' (dataset '{}'): {}",
                    fact.classIri(), fact.datasetIdRaw(), forbidden);
            return;
        }

        UUID datasetId;
        try {
            datasetId = UUID.fromString(fact.datasetIdRaw());
        } catch (IllegalArgumentException e) {
            log.warn("Skipping wrapper-output profiling for class '{}': dataset id '{}' is not a UUID",
                    fact.classIri(), fact.datasetIdRaw());
            return;
        }

        Dataset dataset = datasetRepository.findById(tenant, datasetId).orElse(null);
        if (dataset == null) {
            log.warn("Skipping wrapper-output profiling for class '{}': dataset '{}' not found",
                    fact.classIri(), datasetId);
            return;
        }
        if (dataset.snapshotId() == null) {
            // Gap 2 follow-up: no lake snapshot is not "nothing to profile" — a FEDERATED dataset
            // is profiled by executing the suite over the same live binding queries use. Anything
            // else (a registered-but-never-materialized dataset) keeps the honest WARN-skip.
            profileFederatedWrapperOutput(tenant, actor, fact, dataset, datasetId);
            return;
        }

        Map<String, String> params = profileParams("snapshotId", dataset.snapshotId(), fact, datasetId,
                ColumnProfile.SUBJECT_WRAPPER_OUTPUT);
        OperatorRequest request = new OperatorRequest(tenant.value(), actor, "profile", params);
        OperatorResult result = orchestrator.execute("profiling", request);
        if (!result.success()) {
            // Surfaces freyja's own reason verbatim (e.g. its 400 for a wrapper output column
            // literally named "snapshot") rather than a generic failure message.
            log.warn("Wrapper-output profiling failed for class '{}' (dataset '{}'): {}",
                    fact.classIri(), datasetId,
                    result.errorMessageOr(result.errorCode()));
        }
    }

    /**
     * Profile a FEDERATED class's wrapper output (Gap 2 follow-up, per the design ruling):
     * profiling is a suite of SQL over the wrapper-as-view, so it executes over the <b>same live
     * binding queries use</b> — the profiling operator builds the dataset's scan
     * ({@code FederatedProfilingBinding}: the {@code iceberg_scan}, or the read from the read-only
     * attached catalog, plus its connection setup), freyja runs the suite against the source in
     * place, and only aggregate results cross the wire. Nothing is staged to the lake, whatever
     * the source's size, and the persisted evidence ({@code ColumnProfile.SUBJECT_FEDERATED_LIVE})
     * is exact over the full relation at profile time.
     *
     * <p>Same best-effort contract as the snapshot path: every early exit is a WARN, never an
     * exception — a compile must not fail because profiling could not run.
     */
    private void profileFederatedWrapperOutput(TenantContext tenant, @Nullable UUID actor,
            CompiledWrapperFact fact, Dataset dataset, UUID datasetId) {
        if (dataRepositoryRepository == null) {
            log.warn("Skipping federated wrapper-output profiling for class '{}': this build has"
                    + " no repository store wired", fact.classIri());
            return;
        }
        DataRepository repo = dataRepositoryRepository
                .findById(tenant, dataset.repositoryId()).orElse(null);
        if (edu.upc.dtak.aran.core.source.SourceAccess.resolve(repo, dataset.name(), false)
                != edu.upc.dtak.aran.core.source.AccessMode.FEDERATED) {
            log.warn("Skipping wrapper-output profiling for class '{}': dataset '{}' has no"
                    + " recorded snapshot and is not served federated", fact.classIri(), datasetId);
            return;
        }

        Map<String, String> params = profileParams("federated", "true", fact, datasetId,
                ColumnProfile.SUBJECT_FEDERATED_LIVE);
        OperatorResult result = orchestrator.execute("profiling",
                new OperatorRequest(tenant.value(), actor, "profile", params));
        if (!result.success()) {
            log.warn("Federated wrapper-output profiling failed for class '{}' (dataset '{}'): {}",
                    fact.classIri(), datasetId,
                    result.errorMessageOr(result.errorCode()));
        }
    }

    /**
     * The profile request both paths send. {@code where} — the snapshot to read, or
     * {@code federated=true} — is the one entry that differs, and {@code subject} must be the one
     * the profiling operator derives for that path, or it refuses the request.
     */
    private static Map<String, String> profileParams(String whereKey, String whereValue,
                                                     CompiledWrapperFact fact, UUID datasetId,
                                                     String subject) {
        Map<String, String> params = new LinkedHashMap<>();
        params.put(whereKey, whereValue);
        params.put("datasetId", datasetId.toString());
        params.put("wrapperSql", fact.wrapperSql());
        params.put("classIri", fact.classIri());
        params.put("subject", subject);
        params.put("varcharOnly", "false");
        return params;
    }
}
