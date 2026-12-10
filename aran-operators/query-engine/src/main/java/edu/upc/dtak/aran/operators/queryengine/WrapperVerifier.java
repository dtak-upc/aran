package edu.upc.dtak.aran.operators.queryengine;

import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.ModelSource;
import edu.upc.dtak.aran.core.domain.WrapperSqlValidator;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import edu.upc.dtak.aran.core.util.Credentials;
import edu.upc.dtak.aran.core.util.DuckDbSession;
import edu.upc.dtak.aran.operators.queryengine.SourceResolver.ResolutionContext;
import edu.upc.dtak.aran.operators.queryengine.SourceResolver.Snapshot;
import edu.upc.dtak.aran.operators.queryengine.plan.PlanExecutor;
import edu.upc.dtak.aran.operators.queryengine.plan.WrapperExpansion;
import org.apache.calcite.rel.RelNode;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.sql.Connection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * The {@code verify-wrapper} operation: whether a candidate wrapper text may earn
 * {@code EXPANDED}, checked against the catalog's own source view and the data it reads.
 */
@NullMarked
final class WrapperVerifier {

    private static final Logger log = LoggerFactory.getLogger(WrapperVerifier.class);

    private final MappingCatalogOperator catalogOperator;
    private final DatasetAccess datasetAccess;
    private final ObjectMapper mapper;
    private final SourceResolver sourceResolver;

    WrapperVerifier(MappingCatalogOperator catalogOperator, DatasetAccess datasetAccess,
                    ObjectMapper mapper, SourceResolver sourceResolver) {
        this.catalogOperator = catalogOperator;
        this.datasetAccess = datasetAccess;
        this.mapper = mapper;
        this.sourceResolver = sourceResolver;
    }

    /**
     * Verify a candidate wrapper SQL text against the real snapshot before it is saved: does the
     * text plan cleanly over its {@code src_} relation ({@link WrapperExpansion#probe}), and if
     * so, do the user's own text and Calcite's unparse of the probed tree produce the same rows
     * when both are run against the data ({@link RoundTrip#verify})? {@code EXPANDED} only when
     * both hold; {@code OPAQUE} with a reason otherwise.
     *
     * <p>Internal, like {@code materialize-oql}: {@code IntegrationModelService}'s wrapper save
     * path drives this through the orchestrator (core cannot depend on Calcite or DuckDB), the
     * same way {@code validate-constraint} backs the constraint editor.
     *
     * <p>The probe runs first and touches only Calcite, over an ad-hoc {@link MappingCatalog.SourceView}
     * built from the catalog's own entry for {@code (datasetId, classIri)} — its
     * {@code columnMap}/{@code columnTypes}/{@code sourceRefs}/{@code profiles}, but the
     * <em>request's</em> {@code sql}, since that is the text under test and may not be saved
     * anywhere yet. An empty probe means the text cannot possibly round-trip, so it opens a real
     * DuckDB connection — a snapshot resolve, a lake download on a cache miss — only when the
     * class maps columns out of the wrapper: whether the text still outputs them is a question
     * only DuckDB can answer for SQL Calcite cannot plan, and a wrapper that drops one saves
     * fine and then fails every query over its class. A missing column comes back as an
     * {@code OPAQUE} verdict with a {@code missingColumns} entry, and a text that does not bind at
     * all (a misspelt raw column) with a {@code bindError} entry — see {@link #checkColumns} for
     * when that is provably the text's — and the save path refuses both.
     *
     * <p>Every operational failure — blank parameters, no such class/dataset in the active
     * schema, no snapshot recorded, a resolver error, a DuckDB error opening the fresh connection
     * or creating its {@code src_} view — is folded into an {@code OPAQUE} verdict carrying a
     * {@code "verify unavailable: "}-prefixed reason, exactly like a probe that does not plan:
     * the caller wants an answer to "can this wrapper be optimized", and "the check itself could
     * not run" is a "not right now", not a different kind of response the UI has to special-case
     * as an operator failure.
     *
     * <p>{@code sql} is attacker-reachable text that runs on a real, unrestricted DuckDB
     * connection whenever the probe succeeds or the class maps columns out of it — the column
     * check runs it even when Calcite cannot plan it — so it gets the same two layers every other
     * SQL-accepting path in {@link QueryEngineOperator} applies, in the same order: {@link WrapperSqlValidator}'s
     * token screen first (the fail-closed gate — checked before the catalog is even read), then
     * the connection's own filesystem lockdown ({@link DuckDbExecutor#lockDownFilesystem}) once
     * the {@code src_} view exists.
     */
    OperatorResult verify(TenantContext tenant, UUID projectId, OperatorRequest request) {
        String datasetId = request.parameters().getOrDefault("datasetId", "").trim();
        String classIri = request.parameters().getOrDefault("classIri", "").trim();
        String sql = request.parameters().getOrDefault("sql", "").trim();
        try {
            if (datasetId.isEmpty() || classIri.isEmpty() || sql.isEmpty()) {
                return verifyWrapperVerdict(ModelSource.OPAQUE,
                        "verify unavailable: datasetId, classIri and sql are all required.");
            }

            // The same fail-closed token screen every other SQL-accepting path in this operator
            // applies (rejectIfNotReadOnly, rejectConstraintExpression) — load-bearing here, not
            // defence in depth. WrapperExpansion.probe's narrow one-table Calcite schema happens
            // to reject read_csv_auto and friends too, but only because Calcite's default operator
            // table does not recognise DuckDB's readers/scanners as functions at all — an accident
            // of what Calcite's parser knows, not a security boundary this class asserts or tests,
            // and spec §2.5 is explicit that the token screen must stay the fail-closed gate
            // regardless of parseability, not a downstream consequence of it. Checked before the
            // catalog is even read, same discipline as rejectConstraintExpression: a screen
            // skippable by naming an unknown class/dataset is not a screen (see
            // ConstraintInjectionTest.screenIsNotSkippedForUnknownClasses).
            String forbidden = WrapperSqlValidator.findForbiddenConstruct(sql);
            if (forbidden != null) {
                return verifyWrapperVerdict(ModelSource.OPAQUE,
                        "forbidden construct: " + forbidden);
            }
            // The token screen alone lets through statements that are not a wrapper at all —
            // ATTACH, SET, COPY … TO, or two statements joined by ';' — and the column check
            // below executes the text. Only the wrapper shape
            // save itself enforces (one SELECT over ${SNAPSHOT}) may reach DuckDB.
            try {
                WrapperSqlValidator.validate(sql);
            } catch (IllegalArgumentException e) {
                return verifyWrapperVerdict(ModelSource.OPAQUE, "not a valid wrapper: " + e.getMessage());
            }

            // The caller's classIri is the SOURCE class IRI — ModelSource.classIri, what the
            // Wrapper tab and IntegrationModelService.setWrapper hold — but classes() is keyed
            // by the INTEGRATED class IRI, which is what every source class becomes on a
            // compiled model. Trying only the map key made this lookup miss for every
            // normally-enrolled source, so the badge sat on "verify unavailable" forever and no
            // wrapper could ever earn EXPANDED in a real deployment (V41). sourceViewFor
            // is the single lookup that accepts either namespace — see its javadoc for why the
            // match is on the (datasetId, srcClass) PAIR and not the class IRI alone.
            MappingCatalog cat = catalogOperator.getCatalog(tenant, projectId);
            MappingCatalog.SourceView catalogEntry = sourceViewFor(cat, datasetId, classIri);
            if (catalogEntry == null) {
                return verifyWrapperVerdict(ModelSource.OPAQUE,
                        "verify unavailable: no source view found for"
                        + " dataset '" + datasetId + "' and class '" + classIri
                        + "' in the active schema.");
            }

            // Same metadata the catalog already recorded for this dataset+class; only the SQL
            // text itself is the request's, since it may be an unsaved edit.
            MappingCatalog.SourceView candidate = catalogEntry.withWrapperSql(sql);

            Optional<RelNode> probed = WrapperExpansion.probe(candidate);
            // The columns the class's u_ view projects out of this wrapper by name. A wrapper
            // that stops emitting one still saves and still earns a verdict, then fails every
            // query over the class with a binder error — so coverage is checked before any
            // verdict, and only DuckDB can say what a wrapper Calcite cannot plan outputs.
            List<String> mapped = catalogEntry.columnMap().values().stream()
                    .distinct().sorted().toList();
            if (probed.isEmpty() && mapped.isEmpty()) {
                return notPlannableVerdict();
            }
            // The planner's structural gate, mirrored here so the persisted verdict predicts it
            // (audit WRAPPER_VERIFY-9, structural half): an aggregate round-trips its own unparse
            // — COUNT(*) equals COUNT(*) — so the fingerprint alone would say EXPANDED for a
            // shape WrapperExpansion.pushExpandedMember refuses forever. One shared definition, so
            // the badge and the planner cannot disagree. The planner's remaining gates (enforced
            // denial constraints, the DECIMAL/TIMESTAMP cast ladder) are class-shape-dependent
            // and still only checked at plan time — registered residue, not mirrored here.
            String unrebuildable = probed.map(WrapperExpansion::unrebuildablePart).orElse(null);
            if (unrebuildable != null && mapped.isEmpty()) {
                return notShapePreservingVerdict(unrebuildable);
            }

            UUID tenantUuid = EngineErrors.parseTenantId(request.tenantId());
            try {
                return verifyOverSnapshot(tenant, projectId, tenantUuid, datasetId, sql, mapped,
                        catalogEntry.sourceRefs(), probed, unrebuildable);
            } catch (Exception e) {
                // The coverage check is what asked for the snapshot; a verdict the text alone
                // already determines stands rather than turning into "verify unavailable".
                if (probed.isEmpty()) return notPlannableVerdict();
                if (unrebuildable != null) return notShapePreservingVerdict(unrebuildable);
                throw e;
            }
        } catch (Exception e) {
            return verifyWrapperVerdict(ModelSource.OPAQUE,
                    "verify unavailable: " + EngineErrors.rootMessage(e));
        }
    }

    /**
     * verify-wrapper's DuckDB half: bind the dataset's {@code src_} view on a fresh connection,
     * check the wrapper still outputs every column its class reads, then — for a text Calcite
     * planned into a shape the planner may expand — fingerprint it against its own unparse.
     */
    private OperatorResult verifyOverSnapshot(TenantContext tenant, UUID projectId, UUID tenantUuid,
                                              String datasetId, String sql, List<String> mapped,
                                              Map<String, String> sourceRefs,
                                              Optional<RelNode> probed,
                                              @Nullable String unrebuildable) throws Exception {
        try (QueryWorkspace workspace = QueryWorkspace.create()) {
            ResolutionContext ctx = sourceResolver.snapshotResolver(tenant, projectId, tenantUuid, workspace.dir());
            String viewName = ViewNames.srcView(datasetId);
            String readExpr = ctx.resolver().resolveReadExpression(datasetId);
            // Pinned to UTC by DuckDbSession, which this fingerprint depends on more than any
            // other path: the row hash below is compared against one another machine computed,
            // and a TIMESTAMPTZ rendered in the host's zone would demote the wrapper to OPAQUE
            // for a reason that has nothing to do with the wrapper.
            try (Connection conn = DuckDbSession.open()) {
                // The second layer under the SQL screen above, the same sequence every other path
                // that executes SQL in the operator runs (DuckDbExecutor.lockDownFilesystem). A
                // live source is confined to the remote prefixes its read registered; a table of
                // an attached catalog keeps reading, since it was attached before.
                boolean federated = DuckDbExecutor.isFederated(List.of(readExpr));
                try (java.sql.Statement st = conn.createStatement()) {
                    bindSourceView(st, viewName, readExpr, ctx.connectionSetup(),
                            sourceResolver.queryFileRoots(tenantUuid, workspace.dir()));
                }
                // Unquoted substitution, matching DuckDbExecutor.buildDdl's own w_ view binding
                // (not WrapperExpansion.probe's quoted one, which targets Calcite's parser): this
                // text runs directly against DuckDB, so it needs DuckDB's own identifier rules.
                String userSql = sql.replace("${SNAPSHOT}", viewName);
                ColumnCheck check = checkColumns(conn, viewName, userSql, mapped,
                        federated || pinIsTheDatasetsCopy(tenant, datasetId, ctx.snapshots()));
                if (check.bindError() != null) {
                    Map<String, String> data = new LinkedHashMap<>();
                    data.put("status", ModelSource.OPAQUE);
                    data.put("reason", "the wrapper does not bind over its dataset's data: "
                            + check.bindError());
                    data.put("bindError", check.bindError());
                    return OperatorResult.success(data);
                }
                List<String> missing = check.missing();
                if (!missing.isEmpty()) {
                    Map<String, String> data = new LinkedHashMap<>();
                    data.put("status", ModelSource.OPAQUE);
                    data.put("reason", "the wrapper does not output column(s) its class reads: "
                            + String.join(", ", missing));
                    data.put("missingColumns", String.join("\n", missing));
                    // Each missing column's raw source column, so the save can tell a column the
                    // wrapper dropped from one the source itself has since lost — the second is
                    // the repair a WRAPPER_STALE compile refusal asks for, not a defect.
                    Map<String, String> sourceColumns = new LinkedHashMap<>();
                    sourceRefs.forEach((raw, iri) -> {
                        if (missing.contains(iri)) sourceColumns.put(iri, raw);
                    });
                    if (!sourceColumns.isEmpty()) {
                        data.put("missingSourceColumns", mapper.writeValueAsString(sourceColumns));
                    }
                    return OperatorResult.success(data);
                }
                if (probed.isEmpty()) return notPlannableVerdict();
                if (unrebuildable != null) return notShapePreservingVerdict(unrebuildable);
                String unparsedSql = PlanExecutor.toSqlFromOptimized(probed.get());
                RoundTrip.Verdict verdict = RoundTrip.verify(conn, userSql, unparsedSql);
                return verifyWrapperVerdict(verdict.status(), verdict.reason());
            }
        }
    }

    /**
     * What verify-wrapper's column check learned: the {@code mapped} columns the text does not
     * output, or — when the text itself does not bind — DuckDB's reason. At most one is non-empty.
     */
    record ColumnCheck(List<String> missing, @Nullable String bindError) {
        static final ColumnCheck UNKNOWN = new ColumnCheck(List.of(), null);
    }

    /**
     * The {@code mapped} columns {@code userSql} does not output, compared as DuckDB binds a
     * quoted identifier — case-insensitively.
     *
     * <p>When the text cannot be described at all, the check reports a {@code bindError} only
     * when the failure is provably the text's: DuckDB names it a Binder or Catalog error (an
     * unknown column, function or table — never an IO, HTTP or connection error), the
     * {@code viewName} relation still binds on its own right after, and {@code sourceIsCurrent}
     * says that relation is the data queries will read. Anything else — a federated source that
     * went away, a snapshot the active schema pins while the dataset has since been refreshed
     * (where a wrapper naming a column the refresh added cannot bind yet, and is the repair a
     * {@code WRAPPER_STALE} compile asks for) — stays unknown, so a save is never refused over the
     * check's own inability to run.
     */
    static ColumnCheck checkColumns(Connection conn, String viewName, String userSql,
                                    List<String> mapped, boolean sourceIsCurrent) {
        if (mapped.isEmpty()) return ColumnCheck.UNKNOWN;
        Set<String> output = new java.util.HashSet<>();
        try (java.sql.Statement st = conn.createStatement();
             java.sql.ResultSet rs = st.executeQuery(
                     "SELECT * FROM (" + userSql + "\n) AS _aran_wrapper LIMIT 0")) {
            java.sql.ResultSetMetaData md = rs.getMetaData();
            for (int i = 1; i <= md.getColumnCount(); i++) {
                output.add(md.getColumnLabel(i).toLowerCase(Locale.ROOT));
            }
        } catch (java.sql.SQLException e) {
            // Scrubbed: a federated src_ view's connection failure echoes its DSN
            // (EngineErrors.rootMessage).
            log.debug("verify-wrapper could not read the wrapper's output columns: {}",
                    Credentials.scrub(String.valueOf(e.getMessage())));
            String bindError = textBindError(e.getMessage());
            if (bindError == null || !sourceIsCurrent || !relationBinds(conn, viewName)) {
                return ColumnCheck.UNKNOWN;
            }
            return new ColumnCheck(List.of(), bindError);
        }
        return new ColumnCheck(
                mapped.stream().filter(c -> !output.contains(c.toLowerCase(Locale.ROOT))).toList(),
                null);
    }

    /**
     * DuckDB's own error when it is a Binder or Catalog error, trimmed to the error itself. The
     * JDBC driver can wrap it ("Invalid Input Error: … pending query result\nError: Binder
     * Error: …"), and it ends with a {@code LINE 1:} echo of the statement, which is dropped: the
     * echo is this check's wrapping of the text, not what the user wrote.
     */
    static @Nullable String textBindError(@Nullable String message) {
        if (message == null) return null;
        String error = message;
        int wrapped = error.lastIndexOf("\nError: ");
        if (wrapped >= 0) error = error.substring(wrapped + "\nError: ".length());
        if (!error.startsWith("Binder Error:") && !error.startsWith("Catalog Error:")) return null;
        int echo = error.indexOf("\n\n");
        return Credentials.scrub((echo >= 0 ? error.substring(0, echo) : error).strip());
    }

    private static boolean relationBinds(Connection conn, String viewName) {
        try (java.sql.Statement st = conn.createStatement()) {
            st.execute("SELECT * FROM " + viewName + " LIMIT 0");
            return true;
        } catch (java.sql.SQLException e) {
            return false;
        }
    }

    /**
     * Whether the snapshot the active schema pins for {@code datasetId} — what verify-wrapper
     * reads — is the dataset row's own copy. Between a refresh and the next promote they differ,
     * and the text under test may be written for the newer one.
     */
    private boolean pinIsTheDatasetsCopy(TenantContext tenant, String datasetId,
                                         Map<String, Snapshot> pins) {
        Snapshot pin = pins.get(datasetId);
        if (pin == null) return false;
        try {
            return datasetAccess.datasetRow(tenant, datasetId)
                    .map(Dataset::snapshotId)
                    .filter(pin.snapshotId()::equals)
                    .isPresent();
        } catch (RuntimeException e) {
            log.debug("verify-wrapper could not read dataset {}'s current snapshot", datasetId, e);
            return false;
        }
    }

    private static OperatorResult notPlannableVerdict() {
        return verifyWrapperVerdict(ModelSource.OPAQUE,
                "wrapper does not plan cleanly over its"
                + " src_ relation — see the server log for the parse/validate/convert"
                + " failure or unusable construct.");
    }

    private static OperatorResult notShapePreservingVerdict(String unrebuildable) {
        return verifyWrapperVerdict(ModelSource.OPAQUE,
                "not a shape-preserving projection: it plans"
                + " to a " + unrebuildable + ", which the planner will never expand.");
    }

    /**
     * Bind verify-wrapper's {@code src_} view on its fresh connection by the same steps, in the
     * same order, as {@link DuckDbExecutor#prepare}: the scanner extensions the read expression
     * needs, then the connection's secrets, then the lockdown to {@code directories} and the
     * read's remote prefixes, then the view — which binds, and so dials a federated source, the
     * moment it is created.
     *
     * <p>Without the first step (audit S7-16) the verdict leaned on DuckDB's extension autoload:
     * on the pinned 1.5.5 it happens to load {@code iceberg} and {@code postgres_scanner} on first
     * use, but a deployment that turns {@code autoload_known_extensions} off would have earned
     * {@code OPAQUE — verify unavailable} for every federated class, for a reason that has nothing
     * to do with its wrapper, while its queries — which LOAD explicitly — kept working.
     */
    static void bindSourceView(java.sql.Statement st, String viewName, String readExpr,
                               ConnectionSetup connectionSetup,
                               List<java.nio.file.Path> directories) throws java.sql.SQLException {
        String ddl = "CREATE OR REPLACE VIEW " + viewName + " AS SELECT * FROM " + readExpr;
        DuckDbExecutor.ensureFederationExtensions(st, List.of(ddl));
        // An object-storage or Iceberg src_ view reads over httpfs, so its secrets must exist
        // before the view binds. Populated by the resolve; never logs a secret.
        connectionSetup.applyTo(st);
        // Before the view, not after: an Iceberg view reads its manifests while it binds, and the
        // paths in a manifest reach no screen. Empty only in tests that never touch a file.
        if (!directories.isEmpty()) {
            DuckDbExecutor.lockDownFilesystem(st, directories, connectionSetup.readPrefixes());
        }
        // An Iceberg view that cannot read a manifest while it binds aborts the process; the check
        // fails this verify instead, which then reads "verify unavailable" with the reason.
        connectionSetup.checkIcebergTables(st);
        st.execute(ddl);
    }

    /**
     * The catalog's own source view for {@code (datasetId, classIri)}, accepting <b>either
     * namespace</b> for the class (the fix for V41).
     *
     * <p>{@link MappingCatalog#classes()} is keyed by the <em>integrated</em> class IRI
     * ({@code IntegrationVocab.INTEGRATION_NS}), but every production caller of
     * {@code verify-wrapper} passes the <em>source</em> class IRI ({@code BootstrapEngine
     * .SOURCE_NS}) — {@code IntegrationModelService.discoverConstraints}'s javadoc is where that
     * caller convention is written down ("{@code setWrapper}/{@code verifyWrapper} … use the
     * SOURCE class IRI"), and the Wrapper tab's {@code ModelSourceDto.classIri} behind it is a
     * source IRI too. A plain {@code classes().get(classIri)} therefore missed for
     * every source promoted into an {@code IntegratedResource} — which is every source in a
     * compiled model — so every wrapper save persisted {@code OPAQUE} with
     * "verify unavailable: no source view found …" and {@code EXPANDED} was unreachable in any
     * real deployment. Translating here rather than at the call sites is deliberate: the catalog
     * is what knows its own source membership, and {@code IntegrationModelService
     * .discoverConstraints} already resolves the same two-namespace mismatch the same way, from
     * the same caller convention.
     *
     * <p>Membership is matched on the <b>pair</b> {@code (datasetId, srcClass)}, not on the class
     * IRI alone: one integrated class can be fed by several source classes and one dataset can
     * back several classes, so a name-only match could hand back another dataset's view — and the
     * SQL under test would then be fingerprinted against the wrong snapshot. The two namespaces
     * are disjoint by construction, so an IRI can satisfy at most one of the two branches below
     * and the order between them is not a precedence rule; the integrated-key branch stays first
     * only because it is the cheap map lookup.
     *
     * <p>The one shape that can match more than once is a source class that is
     * {@code subClassOf} <em>several</em> integrated classes: QUERY 1 then emits it under each,
     * and it appears as one {@link MappingCatalog.SourceView} per integrated class. Those views
     * are <b>value-identical</b> — every field of a source view is derived per {@code srcClass}
     * ({@code wrapperSql}, {@code columnMap}, {@code columnTypes}, {@code sourceRefs},
     * {@code expansionStatus}, and the profiles/row count keyed off the same dataset), never per
     * integrated parent — so the choice between them cannot change the verdict, and
     * {@code findFirst} over a key-ordered stream is <em>indifferent</em> here, not merely
     * deterministic. The ordering is kept anyway so that the same input yields the same answer
     * across JVMs instead of following {@code HashMap} iteration order, which is what makes a
     * future divergence in those fields reproducible rather than intermittent.
     *
     * @return the matching view, or {@code null} when the active schema has no such membership —
     *         the genuine miss the caller still reports as "verify unavailable".
     */
    private static MappingCatalog.@Nullable SourceView sourceViewFor(
            MappingCatalog cat, String datasetId, String classIri) {
        MappingCatalog.IntegratedClass ic = cat.classes().get(classIri);
        if (ic != null) {
            MappingCatalog.SourceView direct = ic.sources().stream()
                    .filter(sv -> sv.datasetId().equals(datasetId))
                    .findFirst().orElse(null);
            if (direct != null) {
                return direct;
            }
        }
        return cat.classes().entrySet().stream()
                .sorted(Map.Entry.comparingByKey())
                .flatMap(e -> e.getValue().sources().stream())
                .filter(sv -> sv.datasetId().equals(datasetId) && sv.srcClass().equals(classIri))
                .findFirst().orElse(null);
    }

    /** {@code {status, reason}}, always both keys — {@code reason} is {@code ""} when there is none. */
    private static OperatorResult verifyWrapperVerdict(String status, @Nullable String reason) {
        Map<String, String> data = new LinkedHashMap<>();
        data.put("status", status);
        data.put("reason", reason == null ? "" : reason);
        return OperatorResult.success(data);
    }
}
