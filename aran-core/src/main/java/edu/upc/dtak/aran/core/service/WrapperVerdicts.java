package edu.upc.dtak.aran.core.service;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.domain.IntegrationModelRepository;
import edu.upc.dtak.aran.core.domain.ModelSource;
import edu.upc.dtak.aran.core.domain.NxVocab;
import edu.upc.dtak.aran.core.domain.WrapperSqlValidator;
import edu.upc.dtak.aran.core.operator.OperatorOrchestrator;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.Property;
import org.apache.jena.rdf.model.Resource;
import org.apache.jena.rdf.model.Statement;
import org.apache.jena.vocabulary.RDFS;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * The wrapper-verdict lifecycle of {@link IntegrationModelService}: the verify-wrapper verdict a
 * save computes, its re-verification at a full rebuild, its downgrade when a refresh makes it
 * stale, and the compile-time refusal of an edited wrapper whose source dropped a column it reads.
 * None of it touches mappings, constraints, runs or products; the service keeps the public entry
 * points and delegates here.
 */
@NullMarked
final class WrapperVerdicts {

    // The service's category, not this class's: these lines were always the service's, and
    // whoever filters or captures its log keeps seeing them.
    private static final Logger log = LoggerFactory.getLogger(IntegrationModelService.class);

    private final IntegrationModelRepository repository;
    private final OperatorOrchestrator orchestrator;
    private final ObjectMapper objectMapper;
    private final SchemaGraphReader graphs;

    WrapperVerdicts(IntegrationModelRepository repository, OperatorOrchestrator orchestrator,
                    ObjectMapper objectMapper, SchemaGraphReader graphs) {
        this.repository = repository;
        this.orchestrator = orchestrator;
        this.objectMapper = objectMapper;
        this.graphs = graphs;
    }

    /**
     * What a save of {@code sql} would store and what it would refuse: verify-wrapper's verdict,
     * with columns the source itself dropped excused. The caller has already screened the text.
     */
    IntegrationModelService.WrapperCheck check(TenantContext tenant, UUID projectId, UUID datasetId,
                                               String classIri, String sql) {
        WrapperVerdict verdict = excuseColumnsTheSourceDropped(tenant, datasetId, classIri,
                verifyWrapper(tenant, projectId, datasetId, classIri, sql));
        return new IntegrationModelService.WrapperCheck(refusalsOf(verdict), verdict.status(),
                verdict.reason());
    }

    /** Why a save of this verdict's text is refused, in the order a save checks. */
    private static List<String> refusalsOf(WrapperVerdict verdict) {
        List<String> refusals = new ArrayList<>();
        // The class's u_ view selects these by name, so the save would succeed and every
        // query over the class would then fail with a binder error. Refused here, where the
        // person who renamed or dropped the alias is still looking at it.
        if (!verdict.missingColumns().isEmpty()) {
            refusals.add("the wrapper no longer outputs "
                    + verdict.missingColumns().size() + " column(s) its class reads: "
                    + String.join(", ", verdict.missingColumns())
                    + " — keep each one aliased exactly as the generated wrapper does"
                    + " (AS \"<property IRI>\").");
        }
        // verify-wrapper reports this only when its snapshot bound, is the dataset's current
        // copy, and DuckDB named the text's own binding (a misspelt raw column, an unknown
        // function) as the failure — so every query over the class would fail the same way.
        if (verdict.bindError() != null) {
            refusals.add("the wrapper does not run over its dataset's data: " + verdict.bindError());
        }
        return refusals;
    }

    /** See {@link IntegrationModelService#markWrapperVerdictsStale}. */
    void markWrapperVerdictsStale(TenantContext tenant, UUID datasetId) {
        int downgraded = repository.downgradeExpandedWrappers(tenant, datasetId,
                WrapperVerdict.staleReason("the snapshot was refreshed after this verdict was"
                        + " computed — it will be re-verified at the next compile"));
        if (downgraded > 0) {
            log.info("Downgraded {} EXPANDED wrapper verdict(s) of dataset {} after refresh",
                    downgraded, datasetId);
        }
    }

    /**
     * Re-verifies wrapper expansion verdicts (V41, V47)
     * at compile, returning the sources with their fresh verdicts so the caller's payload never
     * carries a stale one. An {@code EXPANDED} verdict is a round-trip fingerprint of the
     * snapshot present when the wrapper was SAVED — a refresh or an engine bump invalidates it
     * silently, and the graph stamp is a copy, not a re-verify. Three shapes are (re)verified:
     *
     * <ul>
     *   <li>{@code EXPANDED} — the staleness case. If the re-verify itself cannot run, the row is
     *       DOWNGRADED to {@code OPAQUE}/"stale: could not re-verify…" rather than left standing:
     *       an expansion certificate nobody could check is not a certificate.</li>
     *   <li>{@code null} — bootstrap-seeded wrappers: only an edited save ever verified, so the
     *       common generated {@code SELECT * FROM ${SNAPSHOT}} never earned a verdict at all.</li>
     *   <li>{@code OPAQUE} with a retryable reason ("verify unavailable…", "stale:…") — the class
     *       may simply not have been in the ACTIVE catalog yet (first enrolment pre-promote, and
     *       V41's residue rows); after a promote the retry converges to a real verdict.</li>
     * </ul>
     *
     * <p>A content-determined {@code OPAQUE} (round-trip mismatch, aggregate shape, forbidden
     * construct) is NOT re-verified: opaque is the safe verdict, and paying a snapshot resolve
     * plus two full scans per compile to maybe upgrade one is not worth the compile latency.
     * Failures never fail the compile: {@link #verifyWrapper} folds everything into an OPAQUE
     * verdict, and a persist failure keeps the old row with a WARN.
     */
    List<ModelSource> refreshWrapperVerdicts(TenantContext tenant, UUID projectId, List<ModelSource> sources) {
        List<ModelSource> out = new ArrayList<>(sources.size());
        int reverified = 0;
        long startedAt = System.nanoTime();
        for (ModelSource s : sources) {
            if (s.wrapperSql() == null || s.wrapperSql().isBlank() || !verdictNeedsRefresh(s)) {
                out.add(s);
                continue;
            }
            try {
                WrapperVerdict fresh = excuseColumnsTheSourceDropped(tenant, s.datasetId(),
                        s.classIri(), verifyWrapper(tenant, projectId, s.datasetId(), s.classIri(),
                                s.wrapperSql()));
                String status = fresh.status();
                String reason = fresh.reason();
                if (ModelSource.EXPANDED.equals(s.expansionStatus()) && WrapperVerdict.isUnavailable(reason)) {
                    // Keep the retryable "stale:" prefix (see verdictNeedsRefresh) so a later
                    // compile — after the outage, after the promote — picks it up again.
                    reason = WrapperVerdict.stale("could not re-verify — " + reason).reason();
                    status = ModelSource.OPAQUE;
                }
                // `wrapperEdited` is carried through unchanged (V47), in the stored row and in the
                // payload: a re-verify re-reads the SAME text against a possibly-newer snapshot,
                // so it can change the verdict but never who wrote the wrapper. Writing through
                // the user-edit path instead marked every seeded wrapper edited, so a later
                // source-schema change refused the compile instead of re-seeding it.
                repository.updateWrapperVerdict(tenant, s.modelId(), s.datasetId(), s.classIri(),
                        status, reason);
                out.add(new ModelSource(s.id(), s.tenantId(), s.modelId(), s.datasetId(),
                        s.classIri(), s.wrapperSql(), status, reason, s.wrapperEdited()));
                reverified++;
            } catch (RuntimeException e) {
                log.warn("Wrapper verdict refresh failed for dataset {} class {} — keeping the"
                        + " stored verdict for this compile", s.datasetId(), s.classIri(), e);
                out.add(s);
            }
        }
        if (reverified > 0) {
            log.info("Re-verified {} wrapper verdict(s) at compile in {} ms", reverified,
                    (System.nanoTime() - startedAt) / 1_000_000);
        }
        return out;
    }

    /** See {@link #refreshWrapperVerdicts}: EXPANDED, never-verified, and retryable-OPAQUE rows. */
    private static boolean verdictNeedsRefresh(ModelSource s) {
        String status = s.expansionStatus();
        if (status == null || ModelSource.EXPANDED.equals(status)) {
            return true;
        }
        return ModelSource.OPAQUE.equals(status) && WrapperVerdict.isRetryable(s.expansionReason());
    }

    /**
     * Ask {@code query-engine}'s {@code verify-wrapper} operation whether {@code sql} plans
     * safely over its real snapshot — the same orchestrator round-trip
     * {@code IntegrationModelService.validateExpression} already uses for
     * {@code validate-constraint}, because {@code query-engine} is a Calcite/DuckDB module core
     * cannot depend on directly.
     *
     * <p>{@code verify-wrapper} is designed to never fail as an operator — every operational
     * problem it hits folds into an {@code OPAQUE} verdict with a reason — but from here the
     * orchestrator call is still a registry/dispatch boundary, so a {@code success=false} result
     * (defensive: today's operator never returns one) or an outright thrown exception both
     * degrade to the same {@code OPAQUE} shape rather than ever turning a wrapper save into a
     * failed request. A user who cannot get a verdict right now must still be able to save
     * their SQL.
     */
    private WrapperVerdict verifyWrapper(TenantContext tenant, UUID projectId, UUID datasetId, String classIri,
                                         String sql) {
        try {
            Map<String, String> params = new LinkedHashMap<>();
            params.put("projectId", projectId.toString());
            params.put("datasetId", datasetId.toString());
            params.put("classIri", classIri);
            params.put("sql", sql);
            OperatorRequest request = new OperatorRequest(tenant.value(), null, "verify-wrapper", params);
            OperatorResult result = orchestrator.execute("query-engine", request);
            if (!result.success()) {
                return WrapperVerdict.unavailable(errorDetail(result));
            }
            String status = result.data().getOrDefault("status", ModelSource.OPAQUE);
            String reason = result.data().get("reason");
            String missing = result.data().get("missingColumns");
            String bindError = result.data().get("bindError");
            return new WrapperVerdict(status, reason == null || reason.isBlank() ? null : reason,
                    missing == null || missing.isBlank() ? List.of() : List.of(missing.split("\n")),
                    sourceColumnsOf(result.data().get("missingSourceColumns")),
                    bindError == null || bindError.isBlank() ? null : bindError);
        } catch (RuntimeException e) {
            log.warn("verify-wrapper invocation failed for dataset {} class {} — saving as OPAQUE",
                    datasetId, classIri, e);
            return WrapperVerdict.unavailable(
                    e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName());
        }
    }

    /**
     * {@code verify-wrapper}'s {@code missingSourceColumns} (missing column IRI → raw source
     * column). Unreadable means no column can be excused, so the save refuses as it would have.
     */
    private Map<String, String> sourceColumnsOf(@Nullable String json) {
        if (json == null || json.isBlank()) {
            return Map.of();
        }
        try {
            return objectMapper.readValue(json, new TypeReference<Map<String, String>>() { });
        } catch (com.fasterxml.jackson.core.JacksonException e) {
            log.warn("verify-wrapper returned unreadable missingSourceColumns: {}", e.getMessage());
            return Map.of();
        }
    }

    private static String errorDetail(OperatorResult result) {
        return result.errorMessageOr(result.errorCodeOr("unknown error"));
    }

    /**
     * Refuse to compile an EDITED wrapper that names a source column the dataset has since lost
     * (V47) — the other half of {@link IntegrationModelService#reseedUneditedWrappers}, for the
     * wrappers re-seeding must never touch.
     *
     * <p><b>Runs before anything destructive, and the call ORDER is the guarantee — not a
     * detail.</b> Both compile paths must call this before {@link
     * IntegrationModelRepository#supersedeDraftRuns}, not only before {@code startRun}: superseding
     * retires any outstanding DRAFT run to SUPERSEDED and returns its mapping applications to
     * PENDING, so a compile refused after it would have destroyed a compiled-but-unpromoted draft
     * the user could still have promoted — punishing them for an unrelated stale wrapper. Checked
     * first, nothing is recorded, nothing is superseded, nothing is drafted, nothing is promoted,
     * and the schema version currently serving queries keeps serving them. What the user gets instead
     * of DuckDB's {@code Binder Error: Referenced column "city" not found in FROM clause!} at
     * query time — carrying the wrapper's SQL and naming neither the dataset nor the repair — is a
     * message at compile time naming the dataset, the class, the columns that went away and the
     * columns that replaced them.
     *
     * <p><b>Deliberately conservative: it only fires on a column that provably existed and
     * provably went away.</b> "Old" is what the ACTIVE schema graph records for this source class
     * ({@code nx:sourceRef} on its properties — the physical column names), "new" is what the
     * freshly bootstrapped source graph records, and only the difference is looked for, as an
     * exact identifier token, in the wrapper text. A false positive here would fail a legitimate
     * compile, which is worse than the defect: so nothing is inferred about identifiers in general
     * (a function name, a struct path, an alias), and a class with no promoted history — nothing
     * to have lost — is skipped entirely.
     *
     * <p><b>Known limit, precisely scoped:</b> {@code JsonBootstrap} writes {@code nx:sourceRef}
     * as either a bare relative key or {@code key[*]} — never a dotted path. A bare key is a single
     * identifier token, so a removed <em>scalar</em> JSON leaf IS caught here exactly like a CSV
     * column. What is missed is the <b>array-leaf shape {@code key[*]}</b>, which no tokenisation
     * of the wrapper can produce (the wrapper reaches it through {@code UNNEST} and a row alias),
     * so a removed array leaf still fails at query time as before. Flat sources — CSV, PARQUET,
     * every relational import, which is where V47 was found — are covered in full.
     */
    void rejectStaleEditedWrappers(TenantContext tenant, UUID projectId, List<ModelSource> sources) {
        List<ModelSource> edited = sources.stream()
                .filter(s -> s.wrapperEdited() && s.wrapperSql() != null && !s.wrapperSql().isBlank())
                .toList();
        if (edited.isEmpty()) {
            return;
        }
        Model active = graphs.activeSchemaGraph(tenant, projectId);
        Map<UUID, Model> sourceGraphs = new LinkedHashMap<>();
        for (ModelSource s : edited) {
            Set<String> promotedRefs = sourceRefsOf(active, s.classIri());
            if (promotedRefs.isEmpty()) {
                continue; // never promoted, or no recorded columns — nothing can have been lost
            }
            Model sourceGraph = sourceGraphs.computeIfAbsent(
                    s.datasetId(), id -> graphs.constructSourceGraph(tenant, id));
            Set<String> currentRefs = sourceRefsOf(sourceGraph, s.classIri());
            if (currentRefs.isEmpty()) {
                continue; // the source graph says nothing about this class — do not guess
            }
            Set<String> removed = new LinkedHashSet<>(promotedRefs);
            currentRefs.forEach(removed::remove);
            if (removed.isEmpty()) {
                continue;
            }
            Set<String> mentioned = WrapperSqlValidator.identifierTokens(s.wrapperSql());
            List<String> stale = removed.stream()
                    .filter(col -> mentioned.contains(col.toLowerCase(java.util.Locale.ROOT)))
                    .sorted()
                    .toList();
            if (stale.isEmpty()) {
                continue;
            }
            throw new JobFailureException("WRAPPER_STALE",
                    "Dataset " + s.datasetId() + ": the edited wrapper for class " + s.classIri()
                            + " references column(s) the source no longer has: "
                            + String.join(", ", stale)
                            + ". The source's columns are now: "
                            + currentRefs.stream().sorted().collect(java.util.stream.Collectors.joining(", "))
                            + ". Edit the wrapper on the Wrapper tab and compile again; the active"
                            + " schema keeps serving queries until you do.",
                    Map.of("datasetId", s.datasetId().toString(), "classIri", s.classIri(),
                            "columns", String.join(",", stale)));
        }
    }

    /**
     * The drift half of the save-time column check. {@code verify-wrapper} reads a class's columns
     * from the ACTIVE schema, which after a source refresh still maps the columns the source lost —
     * so, unexcused, the check refused exactly the edit {@link #rejectStaleEditedWrappers}'
     * {@code WRAPPER_STALE} message asks for, and an edited wrapper over a drifted source had no
     * repair path short of un-enrolling the dataset. A missing column whose raw source column (its
     * ACTIVE {@code nx:sourceRef}, which verify reports alongside) the dataset's current source
     * graph no longer declares — the same promoted-minus-current difference the compile refusal
     * diffs — is not missing, it goes away at the next rebuild; a rename or drop of a column the
     * source still has stays refused.
     *
     * <p>A verdict left with nothing missing is saved retryable ({@code "stale:"}, see
     * {@link #verdictNeedsRefresh}) rather than with the operator's "does not output" reason: it
     * was computed against a class shape the next compile replaces, and a non-retryable reason
     * would outlive that compile and mislabel the wrapper's badge for good. The compile-time
     * re-verify applies the same excuse, since it too runs against the pre-rebuild ACTIVE schema.
     */
    private WrapperVerdict excuseColumnsTheSourceDropped(TenantContext tenant, UUID datasetId,
                                                         String classIri, WrapperVerdict verdict) {
        if (verdict.missingSourceColumns().isEmpty()) {
            return verdict;
        }
        Set<String> currentRefs = sourceRefsOf(graphs.constructSourceGraph(tenant, datasetId), classIri);
        if (currentRefs.isEmpty()) {
            return verdict; // the source graph says nothing about this class — do not guess
        }
        List<String> dropped = new ArrayList<>();
        List<String> stillMissing = new ArrayList<>();
        for (String column : verdict.missingColumns()) {
            String raw = verdict.missingSourceColumns().get(column);
            if (raw != null && !currentRefs.contains(raw)) {
                dropped.add(raw);
            } else {
                stillMissing.add(column);
            }
        }
        if (dropped.isEmpty()) {
            return verdict;
        }
        if (!stillMissing.isEmpty()) {
            return new WrapperVerdict(verdict.status(), verdict.reason(), stillMissing);
        }
        return WrapperVerdict.stale("saved while the active schema still maps"
                + " column(s) the source no longer has (" + String.join(", ", dropped)
                + ") — it will be re-verified at the next compile");
    }

    /** The physical column names ({@code nx:sourceRef}) the graph records for one source class. */
    private static Set<String> sourceRefsOf(Model graph, String classIri) {
        Set<String> refs = new LinkedHashSet<>();
        Property sourceRef = graph.createProperty(NxVocab.SOURCE_REF);
        Resource cls = graph.getResource(classIri);
        for (Statement domain : graph.listStatements(null, RDFS.domain, cls).toList()) {
            Statement ref = domain.getSubject().getProperty(sourceRef);
            if (ref != null && ref.getObject().isLiteral()) {
                refs.add(ref.getString());
            }
        }
        return refs;
    }

    /**
     * The verdict {@link #verifyWrapper} computes, persisted alongside the wrapper it verified.
     *
     * <p>{@code reason} is capped here — the one place every construction site funnels through —
     * to {@link #REASON_MAX_LENGTH} characters, matching V30's {@code expansion_reason
     * VARCHAR(512)} column width; if that column width ever changes, update
     * {@link #REASON_MAX_LENGTH} alongside it. Every reason text below is free-form and
     * unbounded — an operator error message, the operator's own passthrough reason, or a caught
     * exception's message — and this is a {@code setWrapper} contract, not a display nicety: an
     * oversized diagnostic must never make Postgres reject the row, which would fail the save
     * for the sql edit itself over nothing but how long the explanation of a verify problem
     * happened to be — exactly the scenario "the save must always succeed" exists to cover.
     *
     * <p>Two reason prefixes mark an {@code OPAQUE} verdict as retryable — about the moment it was
     * computed, not about the wrapper — and a compile re-verifies such a row: "verify unavailable"
     * (the operator could not be asked) and "stale:" (the verdict described a snapshot or a class
     * shape that has since moved). Stored rows carry them, so the spellings cannot change.
     */
    private record WrapperVerdict(String status, @Nullable String reason,
                                  List<String> missingColumns,
                                  Map<String, String> missingSourceColumns,
                                  @Nullable String bindError) {
        private static final int REASON_MAX_LENGTH = 512;
        private static final String UNAVAILABLE = "verify unavailable";
        private static final String STALE = "stale:";

        private WrapperVerdict {
            if (reason != null && reason.length() > REASON_MAX_LENGTH) {
                reason = reason.substring(0, REASON_MAX_LENGTH - 1) + "…";
            }
            missingColumns = List.copyOf(missingColumns);
            missingSourceColumns = Map.copyOf(missingSourceColumns);
        }

        private WrapperVerdict(String status, @Nullable String reason, List<String> missingColumns) {
            this(status, reason, missingColumns, Map.of(), null);
        }

        private WrapperVerdict(String status, @Nullable String reason) {
            this(status, reason, List.of());
        }

        /** OPAQUE because verify-wrapper could not be asked; a compile retries it. */
        static WrapperVerdict unavailable(String detail) {
            return new WrapperVerdict(ModelSource.OPAQUE, UNAVAILABLE + ": " + detail);
        }

        /** OPAQUE because what the verdict described has moved on; a compile retries it. */
        static WrapperVerdict stale(String detail) {
            return new WrapperVerdict(ModelSource.OPAQUE, staleReason(detail));
        }

        static String staleReason(String detail) {
            return STALE + " " + detail;
        }

        static boolean isUnavailable(@Nullable String reason) {
            return reason != null && reason.startsWith(UNAVAILABLE);
        }

        static boolean isRetryable(@Nullable String reason) {
            return reason != null && (reason.startsWith(UNAVAILABLE) || reason.startsWith(STALE));
        }
    }
}
