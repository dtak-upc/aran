package edu.upc.dtak.aran.operators.queryengine;

import edu.upc.dtak.aran.core.identity.ProjectAccess;
import edu.upc.dtak.aran.core.util.DuckDbSession;
import edu.upc.dtak.aran.core.util.Names;
import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.WrapperSqlValidator;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.DataProduct;
import edu.upc.dtak.aran.core.domain.DataProductRepository;
import edu.upc.dtak.aran.core.domain.IcebergCatalogClient;
import edu.upc.dtak.aran.core.domain.ProductAccessMode;
import edu.upc.dtak.aran.core.domain.ProductCatalog;
import edu.upc.dtak.aran.core.domain.ProductColumn;
import edu.upc.dtak.aran.core.domain.ProductTable;
import edu.upc.dtak.aran.core.domain.IntegrationModelRepository;
import edu.upc.dtak.aran.core.domain.ModelConstraint;
import edu.upc.dtak.aran.core.domain.NxVocab;
import edu.upc.dtak.aran.core.domain.SchemaGraphs;
import edu.upc.dtak.aran.core.operator.OperationSpec;
import edu.upc.dtak.aran.core.operator.Operator;
import edu.upc.dtak.aran.core.operator.OperatorManifest;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.net.OutboundAddressGuard;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.operator.ParameterSpec;
import edu.upc.dtak.aran.core.domain.LakeClient;
import edu.upc.dtak.aran.core.service.DependencyUnavailableException;
import edu.upc.dtak.aran.core.source.SnapshotFormats;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import edu.upc.dtak.aran.operators.queryengine.SourceResolver.ResolutionContext;
import edu.upc.dtak.aran.operators.queryengine.SourceResolver.Snapshot;
import edu.upc.dtak.aran.operators.queryengine.oql.OqlHabits;
import edu.upc.dtak.aran.operators.queryengine.oql.OqlParser;
import edu.upc.dtak.aran.operators.queryengine.plan.OqlCompiler;
import edu.upc.dtak.aran.operators.queryengine.plan.OqlPlanner;
import edu.upc.dtak.aran.operators.queryengine.plan.PlanExecutor;
import edu.upc.dtak.aran.operators.queryengine.plan.PlanScans;
import edu.upc.dtak.aran.operators.queryengine.plan.PlanShape;
import edu.upc.dtak.aran.operators.queryengine.plan.ProductColumns;
import org.apache.calcite.rel.RelNode;
import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.Property;
import org.apache.jena.rdf.model.Statement;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.function.Predicate;
import java.util.stream.Collectors;

/**
 * QueryEngineOperator — the read surface over the GAV mediator: every operation that describes,
 * checks, plans or executes a query over the active global schema, the data products or the
 * sources.
 *
 * <ul>
 *   <li><b>The schema</b> — {@code catalog} (classes, their sources and column maps, joins:
 *       {@link MappingCatalogOperator}'s output serialised for the workbench), {@code cube-evidence}
 *       (full IRIs, XSD ranges, profiles and tier-tagged edges for the cube wizard) and
 *       {@code explain} (the GAV unfolding as DuckDB DDL from {@link DuckDbExecutor#buildDdl}).
 *       {@code explain} renders the logical, unpruned view stack with a symbolic read per
 *       snapshot; a run prunes it to the classes its statement names, may rebind a {@code w_}
 *       view to cached parquet, and, on the OQL paths ({@code run-oql}, {@code materialize-oql}),
 *       reads each dual-access source as placement decided; a raw {@code run} keeps each source's
 *       default access.</li>
 *   <li><b>OQL</b> — {@code check-oql} and {@code oql-references} (parse and lower only),
 *       {@code rewrite-oql} (planned SQL, nothing executed), {@code run-oql} (one page of rows) and
 *       {@code materialize-oql} (the whole result, to a file).</li>
 *   <li><b>SQL</b> — {@code run} over the {@code int_*} views, {@code materialize-product-sql} over
 *       the data products and {@code materialize-source-sql} over the sources-tier views, each
 *       behind the same read-only screen; {@code preview-parquet} reads a product's snapshot.</li>
 *   <li><b>Checks the integration model asks for</b> — {@code validate-constraint},
 *       {@code constraint-impact} and {@code verify-wrapper}.</li>
 * </ul>
 *
 * <p>Column names in the {@code int_*} views are the <em>global property IRIs</em> (that is what the
 * wrapper SQL aliases them to), so a hand-written query references them by their full IRI. The UI
 * scaffolds {@code SELECT * FROM int_<Class>} from the catalog so users need not type IRIs by hand.
 *
 * <p>Registered automatically by Spring component scanning, like every other {@link Operator}.
 */
@Component
@NullMarked
public class QueryEngineOperator implements Operator {

    private static final Logger log = LoggerFactory.getLogger(QueryEngineOperator.class);
    /** Cap returned rows so a broad SELECT cannot produce an unbounded JSON payload. */
    private static final int MAX_ROWS = 1000;

    private final GraphStore graphStore;
    private final MappingCatalogOperator catalogOperator;
    private final LakeClient lake;
    private final ObjectMapper mapper;
    private final IntegrationModelRepository modelRepository;
    private final SnapshotCache snapshotCache;
    private final DataProductRepository dataProductRepository;
    private final WrapperOutputCache wrapperOutputCache;
    private final PlannerConfig plannerConfig;
    // Package-private so a test can call them through the operator's own wiring.
    final DatasetAccess datasetAccess;
    final SourceResolver sourceResolver;
    private final WrapperVerifier wrapperVerifier;

    /** Without an Iceberg client or wrapper-output caching, placement and planner at their defaults
     * and no refresh store — placement then finds no legal snapshot leaf and every dual-access
     * dataset keeps today's behavior. */
    public QueryEngineOperator(GraphStore graphStore,
                               MappingCatalogOperator catalogOperator,
                               LakeClient lake,
                               ObjectMapper mapper,
                               IntegrationModelRepository modelRepository,
                               DatasetRepository datasetRepository,
                               DataRepositoryRepository dataRepositoryRepository,
                               SnapshotCache snapshotCache,
                               DataProductRepository dataProductRepository) {
        this(graphStore, catalogOperator, lake, mapper, modelRepository, datasetRepository,
                dataRepositoryRepository, snapshotCache, dataProductRepository, Optional.empty(),
                WrapperOutputCache.disabled(), PlacementConfig.defaults(), PlannerConfig.defaults(),
                Optional.empty(), new edu.upc.dtak.aran.core.net.OutboundAddressGuard(false));
    }

    @org.springframework.beans.factory.annotation.Autowired
    public QueryEngineOperator(GraphStore graphStore,
                               MappingCatalogOperator catalogOperator,
                               LakeClient lake,
                               ObjectMapper mapper,
                               IntegrationModelRepository modelRepository,
                               DatasetRepository datasetRepository,
                               DataRepositoryRepository dataRepositoryRepository,
                               SnapshotCache snapshotCache,
                               DataProductRepository dataProductRepository,
                               Optional<IcebergCatalogClient> icebergCatalog,
                               WrapperOutputCache wrapperOutputCache,
                               PlacementConfig placementConfig,
                               PlannerConfig plannerConfig,
                               // Optional: legality of a snapshot leaf needs the refresh row's
                               // policy + last-refresh time; a build without the store simply
                               // never finds a legal snapshot leaf (live-only, today's behavior).
                               Optional<edu.upc.dtak.aran.core.domain.DatasetRefreshRepository>
                                       datasetRefreshRepository,
                               // The shared bean: a live read dials a stored target, which may
                               // have resolved to nothing, or to somewhere else, when it was saved.
                               edu.upc.dtak.aran.core.net.OutboundAddressGuard addressGuard) {
        this.graphStore = graphStore;
        this.catalogOperator = catalogOperator;
        this.lake = lake;
        this.mapper = mapper;
        this.modelRepository = modelRepository;
        this.snapshotCache = snapshotCache;
        this.dataProductRepository = dataProductRepository;
        this.wrapperOutputCache = wrapperOutputCache;
        this.plannerConfig = plannerConfig;
        this.datasetAccess = new DatasetAccess(datasetRepository, dataRepositoryRepository,
                datasetRefreshRepository.orElse(null), placementConfig);
        this.sourceResolver = new SourceResolver(graphStore, datasetAccess, snapshotCache, lake,
                icebergCatalog.orElse(null), wrapperOutputCache, addressGuard);
        this.wrapperVerifier = new WrapperVerifier(catalogOperator, datasetAccess, mapper, sourceResolver);
    }

    /**
     * The wall-clock ceiling on a whole-result {@code COPY} run on a request thread: an export and
     * the three JDBC tiers' reads. Longer than {@code run}'s, because these return every row, but
     * finite, because nothing else stops a runaway statement once its client has gone. A product
     * build ({@link edu.upc.dtak.aran.core.service.DataProductService#PRODUCT_BUILD}) runs without it.
     */
    private Duration exportTimeout = Duration.ofMinutes(15);

    @org.springframework.beans.factory.annotation.Value("${aran.query.export-timeout:15m}")
    void setExportTimeout(Duration exportTimeout) {
        if (exportTimeout.isZero() || exportTimeout.isNegative()) {
            throw new IllegalArgumentException("aran.query.export-timeout must be positive: " + exportTimeout);
        }
        this.exportTimeout = exportTimeout;
    }

    /**
     * How much one query's DuckDB session may spill to disk, in DuckDB's size syntax. Each session
     * has a directory of its own, so this bounds one query, not all of them together.
     */
    private String maxTempDirectorySize = "10GiB";

    private static final java.util.regex.Pattern DUCKDB_SIZE = java.util.regex.Pattern.compile(
            "(\\d+(\\.\\d+)?)\\s*([KMGT]i?B|B|bytes)", java.util.regex.Pattern.CASE_INSENSITIVE);

    @org.springframework.beans.factory.annotation.Value("${aran.query.max-temp-directory-size:10GiB}")
    void setMaxTempDirectorySize(String size) {
        String trimmed = size.trim();
        java.util.regex.Matcher m = DUCKDB_SIZE.matcher(trimmed);
        // Zero is a valid DuckDB size, but under it every query that spills fails.
        if (!m.matches() || new java.math.BigDecimal(m.group(1)).signum() == 0) {
            throw new IllegalArgumentException("aran.query.max-temp-directory-size must be a size"
                    + " above zero such as 10GiB or 500MB: " + size);
        }
        this.maxTempDirectorySize = trimmed;
    }

    @Override
    public String getOperatorId() {
        return "query-engine";
    }

    @Override
    public String getDisplayName() {
        return "Query Engine (GAV)";
    }

    /**
     * {@code withLeafSnapshots} is a service's request, not a caller's: it makes {@code rewrite-oql}
     * read the active graph again for the pins a product page names, which an Explain does not need
     * and should not pay for. Left out of the manifest, as the bootstrapping operator's
     * {@code candidateSnapshotId} is.
     */
    @Override
    public java.util.Set<String> internalParameters(String operation) {
        return "rewrite-oql".equals(operation)
                ? java.util.Set.of(edu.upc.dtak.aran.core.service.ProductLineageService.WITH_LEAF_SNAPSHOTS)
                : java.util.Set.of();
    }

    /**
     * What the workbench, the catalog pages and the constraint dialog send. The rest are driven
     * in-process: the materialize operations and {@code preview-parquet} by the export service and
     * the JDBC endpoint (over HTTP they hand back a server path and leave the file behind),
     * {@code verify-wrapper} by the wrapper save (it executes the SQL it is given),
     * {@code oql-references} by product lineage, {@code validate-constraint} by the model's
     * constraint save, {@code dataset-reach} by the dataset list.
     */
    @Override
    public java.util.Map<String, ProjectAccess.Need> publicOperations() {
        // All eight read: a query, a plan or a dry run changes nothing.
        return java.util.Map.of("catalog", ProjectAccess.Need.READ,
                "cube-evidence", ProjectAccess.Need.READ,
                "explain", ProjectAccess.Need.READ,
                "run", ProjectAccess.Need.READ,
                "rewrite-oql", ProjectAccess.Need.READ,
                "check-oql", ProjectAccess.Need.READ,
                "run-oql", ProjectAccess.Need.READ,
                "constraint-impact", ProjectAccess.Need.READ);
    }

    /**
     * Every operation reads one project's live schema, so every one names it. There is no
     * organization-wide answer: a call without a project is refused, never served across projects.
     */
    static final String PROJECT_REQUIRED = "A project is required: pass projectId, the project whose live schema"
            + " the query reads.";

    private static final ParameterSpec PROJECT = ParameterSpec.required("projectId",
            "The project whose live schema is read");

    private static @Nullable UUID projectIdOf(OperatorRequest request) {
        return edu.upc.dtak.aran.core.util.Ids.parseOrNull(request.parameters().get("projectId"));
    }

    @Override
    public OperatorManifest manifest() {
        return new OperatorManifest(getOperatorId(), getDisplayName(), List.of(
                new OperationSpec("catalog", "Return the GAV mapping catalog for the active schema", false, List.of(
                        PROJECT,
                        ParameterSpec.optional("enrich",
                                "false skips the per-dataset reads behind datasetName, access, dualAccess and "
                                        + "copyRefreshedAt, which are then absent — for a caller that reads only "
                                        + "names, columns and joins (the JDBC metadata tree)", "true")
                )),
                new OperationSpec("cube-evidence",
                        "Return dimensional-modeling evidence for the active schema: full IRIs, XSD ranges, "
                                + "profile statistics and tier-tagged referential edges",
                        false, List.of(PROJECT)),
                new OperationSpec("explain", "Return DuckDB DDL statements for the active schema views", false, List.of(PROJECT)),
                new OperationSpec("run", "Execute raw SQL against the snapshot views", false, List.of(
                        PROJECT,
                        ParameterSpec.required("sql", "SQL SELECT query"),
                        ParameterSpec.optional("offset", "Row offset of the page to return", "0")
                )),
                new OperationSpec("rewrite-oql", "Parse OQL and return the generated SQL without executing", false, List.of(
                        PROJECT,
                        ParameterSpec.required("oql", "OQL query string")
                )),
                new OperationSpec("check-oql",
                        "Parse and lower OQL — never optimize, never execute — and return its typed output "
                                + "columns, the classes it reads and their datasets",
                        false, List.of(
                        PROJECT,
                        ParameterSpec.required("oql", "OQL query string")
                )),
                new OperationSpec("oql-references",
                        "For each of several OQL texts, the classes it reads and their datasets — check-oql's "
                                + "lowering against one catalog read, never optimized or executed",
                        false, List.of(
                        PROJECT,
                        ParameterSpec.required("oqls", "JSON array of OQL query strings")
                )),
                new OperationSpec("run-oql", "Parse, optimize, and execute an OQL query", false, List.of(
                        PROJECT,
                        ParameterSpec.required("oql", "OQL query string"),
                        ParameterSpec.optional("offset", "Row offset of the page to return", "0"),
                        ParameterSpec.optional("limit", "Page size (max 1000)", "1000")
                )),
                new OperationSpec("validate-constraint", "Validate a SQL constraint expression against a class", false, List.of(
                        PROJECT,
                        ParameterSpec.required("expression", "SQL boolean predicate expression"),
                        ParameterSpec.optional("classIri", "Integrated class IRI to validate against", null)
                )),
                new OperationSpec("constraint-impact",
                        "Count what enforcing a constraint would do to its class as served now: rows "
                                + "that break it and rows it cannot decide because of a NULL (both go "
                                + "to quarantine), and rows that stay",
                        false, List.of(
                        PROJECT,
                        ParameterSpec.required("classIri", "Integrated class IRI the constraint is on"),
                        ParameterSpec.required("expression", "SQL boolean predicate expression"),
                        ParameterSpec.optional("constraintId",
                                "The stored constraint being changed, left out of the rules already enforced"
                                        + " (default: the enforced rule with the same text)", null)
                )),
                new OperationSpec("verify-wrapper",
                        "Compile-time round-trip check: does a candidate wrapper SQL text expand safely?",
                        false, List.of(
                        PROJECT,
                        ParameterSpec.required("datasetId", "Dataset id the wrapper reads from"),
                        ParameterSpec.required("classIri", "Integrated class IRI this wrapper is a source of"),
                        ParameterSpec.required("sql", "Candidate wrapper SQL text (references ${SNAPSHOT})")
                )),
                new OperationSpec("materialize-oql", "Execute OQL and write the full, uncapped result to a file", true, List.of(
                        PROJECT,
                        ParameterSpec.required("oql", "OQL query string"),
                        ParameterSpec.optional("format", "PARQUET (default) or CSV", "PARQUET")
                )),
                new OperationSpec("preview-parquet", "Preview rows from a materialized parquet snapshot", false, List.of(
                        PROJECT,
                        ParameterSpec.required("snapshotId", "Lake snapshot UUID"),
                        ParameterSpec.optional("limit", "Max rows to return (max 1000)", "100")
                )),
                new OperationSpec("materialize-product-sql",
                        "Execute plain SQL over materialized data products — no GAV rewrite — and write the full result to a file",
                        true, List.of(
                        PROJECT,
                        ParameterSpec.required("sql", "SQL SELECT over the products schema")
                )),
                new OperationSpec("materialize-source-sql",
                        "Execute plain SQL over the sources-tier alias views — no GAV rewrite — and write the full result to a file",
                        true, List.of(
                        PROJECT,
                        ParameterSpec.required("sql", "SQL SELECT over the sources schema")
                )),
                new OperationSpec("dataset-reach",
                        "Which datasets the ACTIVE graph and one DRAFT graph hold, the copy each pins and the "
                                + "integrated classes each feeds in the ACTIVE one",
                        false, List.of(
                        PROJECT,
                        ParameterSpec.optional("draftVersionId",
                                "A DRAFT version of this project whose datasets and pins to report too", null)
                ))
        ));
    }

    @Override
    public OperatorResult execute(OperatorRequest request) {
        TenantContext tenant = new TenantContext(request.tenantId());
        try {
            UUID projectId = projectIdOf(request);
            if (projectId == null) {
                return OperatorResult.failure("MISSING_PARAMETER", PROJECT_REQUIRED);
            }
            return switch (request.operation()) {
                case "catalog"      -> catalog(tenant, projectId, request);
                case "cube-evidence" -> cubeEvidence(tenant, projectId);
                case "explain"      -> explain(tenant, projectId);
                case "run"          -> run(tenant, projectId, request);
                case "rewrite-oql"  -> rewriteOql(tenant, projectId, request);
                case "check-oql"    -> checkOql(tenant, projectId, request);
                case "oql-references" -> oqlReferences(tenant, projectId, request);
                case "run-oql"      -> runOql(tenant, projectId, request);
                case "validate-constraint" -> validateConstraint(tenant, projectId, request);
                case "constraint-impact" -> constraintImpact(tenant, projectId, request);
                case "verify-wrapper" -> wrapperVerifier.verify(tenant, projectId, request);
                case "materialize-oql" -> materializeOql(tenant, projectId, request);
                case "preview-parquet" -> previewParquet(tenant, projectId, request);
                case "materialize-product-sql" -> materializeProductSql(tenant, projectId, request);
                case "materialize-source-sql" -> materializeSourceSql(tenant, projectId, request);
                case "dataset-reach" -> datasetReach(tenant, projectId, request);
                // The list is the manifest's, so it names exactly what the manifest advertises.
                default -> OperatorResult.failure(
                        "UNKNOWN_OPERATION",
                        "query-engine has no operation '" + request.operation() + "' (expected: "
                                + manifest().operations().stream().map(OperationSpec::name)
                                        .collect(Collectors.joining(" | ")) + ")");
            };
        } catch (Exception e) {
            // An unreachable lake or graph store is not a failed query: reported as an outage, a
            // caller answers 503 naming the component instead of blaming the statement, and the
            // adapter's text, which can name the neighbour's address, never leaves.
            DependencyUnavailableException outage = DependencyUnavailableException.findIn(e);
            if (outage != null) {
                log.warn("query-engine '{}': {} unavailable: {}", request.operation(),
                        outage.component(), EngineErrors.rootMessage(e));
                return outage.toFailure();
            }
            // A target the outbound guard refused (a stored host, or a location an Iceberg catalog
            // named) is the source's fault, not the engine's: without this it read as an engine
            // error, and the API promises OUTBOUND_TARGET_REFUSED. The guard's sentence carries no
            // address or path, so it is passed on as it is.
            for (Throwable t = e; t != null && t.getCause() != t; t = t.getCause()) {
                if (t instanceof OutboundAddressGuard.BlockedHostException refused) {
                    return OperatorResult.failure("OUTBOUND_TARGET_REFUSED", refused.getMessage());
                }
            }
            // A connection failure can echo a live source's DSN (see EngineErrors.rootMessage's javadoc), so
            // the raw cause chain must not reach log storage either: log the scrubbed message
            // with the stack frames, not the exception's own toString chain.
            log.error("query-engine '{}' failed: {}\n{}", request.operation(),
                    EngineErrors.rootMessage(e), EngineErrors.scrubbedStackTrace(e));
            return OperatorResult.failure("QUERY_ENGINE_ERROR", EngineErrors.rootMessage(e));
        }
    }

    // ── catalog ──────────────────────────────────────────────────────────────

    /**
     * The authoring catalog: classes, their sources and columns, join and object properties.
     *
     * <p>W-B4 adds what a workbench needs to describe the schema honestly without a second call:
     * per column, this source's XSD range ({@code xsd}, null when none was recorded) and the SQL
     * type the {@code int_} view hands the column back as ({@code sqlType}, the class-wide widened
     * type in the vocabulary result columns use); per join property its trust {@code tier} — the
     * strongest single-column referential edge on its columns, in either orientation (a declared
     * key is always oriented foreign key to referenced key, a join may be written either way
     * round), and, when that edge is {@code DECLARED} or {@code VERIFIED}, {@code fkClass}: the
     * local name of the class holding the foreign key, i.e. the to-one side; per source the dataset's {@code datasetName}, its default
     * {@code access} mode, whether it is {@code dualAccess} (a live path and a lake copy both
     * exist, so placement may pick either per query), and {@code copyRefreshedAt}, the last
     * successful refresh of its copy. A dataset whose row cannot be read degrades to
     * {@code UNKNOWN}/null/false for that source; the catalog itself never fails over it.
     *
     * <p>Those four per-source facts cost up to three Postgres reads per distinct dataset (the
     * dataset row, its repository, its refresh row), and the JDBC metadata tree, which asks for the
     * catalog on every {@code getTables}/{@code getColumns}/{@code getImportedKeys}, reads none of
     * them. {@code enrich=false} skips the reads and leaves the four fields out — absent, not
     * {@code UNKNOWN}, because nobody tried; the default stays enriched, which is what the
     * workbench calls.
     */
    private OperatorResult catalog(TenantContext tenant, UUID projectId, OperatorRequest request) throws Exception {
        boolean enrich = !"false".equalsIgnoreCase(request.parameters().getOrDefault("enrich", "true").trim());
        MappingCatalog cat = catalogOperator.getCatalog(tenant, projectId);
        GraphVersion version = graphStore.currentVersion(tenant, projectId);
        Map<String, List<String>> enforced = enforcedByClass(tenant, projectId, cat);
        @Nullable Function<String, DatasetAccess.SourceFacts> facts =
                enrich ? datasetAccess.sourceFacts(tenant) : null;
        Map<String, MappingCatalog.ReferentialEdge> strongest = CatalogEvidence.strongestEdges(cat);

        // Sources-tier authoring names — what SQL mode types.
        edu.upc.dtak.aran.core.domain.SourceCatalog sourceCatalog = cat.sourceCatalog();

        List<Map<String, Object>> classes = new ArrayList<>();
        for (MappingCatalog.IntegratedClass ic : cat.classes().values()) {
            List<Map<String, @Nullable Object>> sources = new ArrayList<>();
            for (MappingCatalog.SourceView sv : ic.sources()) {
                List<Map<String, @Nullable String>> columns = new ArrayList<>();
                sv.columnMap().forEach((global, source) -> {
                    Map<String, @Nullable String> col = new LinkedHashMap<>();
                    col.put("global", global);
                    col.put("globalName", Names.localName(global));
                    col.put("source", source);
                    col.put("xsd", sv.columnTypes().get(global));
                    col.put("sqlType", ProductColumns.typeName(
                            edu.upc.dtak.aran.operators.queryengine.plan.XsdTypes.widenedType(ic, global)));
                    columns.add(col);
                });
                columns.sort((a, b) -> String.valueOf(a.get("globalName"))
                        .compareToIgnoreCase(String.valueOf(b.get("globalName"))));

                Map<String, @Nullable Object> source = new LinkedHashMap<>();
                source.put("datasetId", sv.datasetId());
                if (facts != null) {
                    DatasetAccess.SourceFacts f = facts.apply(sv.datasetId());
                    source.put("datasetName", f.datasetName());
                    source.put("access", f.access());
                    source.put("dualAccess", f.dualAccess());
                    source.put("copyRefreshedAt", f.copyRefreshedAt());
                }
                source.put("wrapperSql", sv.wrapperSql());
                source.put("intView", ViewNames.intView(ic.iri()));
                source.put("columns", columns);
                source.put("rowCount", sv.rowCount());
                // The sources-tier table and its column names as the alias view exposes them —
                // absent for a SourceView that recorded no source class (pre-tier catalogs).
                var sourceTable = sourceCatalog.byRef(sv.datasetId(), sv.srcClass());
                if (sourceTable.isPresent()) {
                    source.put("sourceTable", sourceTable.get().sqlName());
                    source.put("sourceColumns", sv.columnMap().values().stream()
                            .distinct()
                            .map(Names::localName)
                            .sorted(String::compareTo)
                            .toList());
                }
                sources.add(source);
            }
            long classRowCount = ic.sources().stream().mapToLong(MappingCatalog.SourceView::rowCount).sum();
            Map<String, Object> cls = new LinkedHashMap<>();
            cls.put("iri", ic.iri());
            cls.put("name", Names.localName(ic.iri()));
            cls.put("intView", ViewNames.intView(ic.iri()));
            cls.put("rowCount", classRowCount);
            cls.put("enforcedConstraintCount", enforced.getOrDefault(ic.iri(), List.of()).size());
            cls.put("sources", sources);
            classes.add(cls);
        }
        classes.sort((a, b) -> ((String) a.get("name")).compareToIgnoreCase((String) b.get("name")));

        List<Map<String, Object>> joins = new ArrayList<>();
        for (MappingCatalog.JoinProperty jp : cat.joinProperties()) {
            Map<String, Object> j = new LinkedHashMap<>();
            j.put("iri", jp.iri());
            j.put("name", Names.localName(jp.iri()));
            j.put("leftClass", Names.localName(jp.leftClass()));
            j.put("rightClass", Names.localName(jp.rightClass()));
            j.put("leftCol", Names.localName(jp.leftCol()));
            j.put("rightCol", Names.localName(jp.rightCol()));
            MappingCatalog.ReferentialEdge edge = CatalogEvidence.joinTierEdge(jp, strongest);
            j.put("tier", (edge != null ? edge.tier() : MappingCatalog.Tier.HYPOTHESIS).name());
            if (edge != null && edge.tier() != MappingCatalog.Tier.HYPOTHESIS) {
                // The to-one side: a hop from this class to the other reaches at most one row, the
                // reverse hop can multiply rows. A HYPOTHESIS edge guarantees neither direction.
                j.put("fkClass", Names.localName(edge.leftClass()));
            }
            joins.add(j);
        }

        List<Map<String, Object>> objects = new ArrayList<>();
        for (MappingCatalog.ObjectProperty op : cat.objectProperties()) {
            Map<String, Object> o = new LinkedHashMap<>();
            o.put("iri", op.iri());
            o.put("name", Names.localName(op.iri()));
            o.put("domainClass", Names.localName(op.domainClass()));
            o.put("rangeClass", Names.localName(op.rangeClass()));
            objects.add(o);
        }

        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("empty", cat.schemaVersionId() == null);
        payload.put("schemaVersionId", cat.schemaVersionId());
        payload.put("versionNumber", version != null ? version.versionNumber() : null);
        payload.put("classes", classes);
        payload.put("joinProperties", joins);
        payload.put("objectProperties", objects);

        Map<String, String> data = new LinkedHashMap<>();
        data.put("status", cat.schemaVersionId() == null ? "empty" : "ok");
        data.put("catalog", mapper.writeValueAsString(payload));
        return OperatorResult.success(data);
    }

    // ── cube-evidence ────────────────────────────────────────────────────────

    /** {@link CatalogEvidence#cubeEvidence}'s payload over the active catalog. */
    private OperatorResult cubeEvidence(TenantContext tenant, UUID projectId) throws Exception {
        MappingCatalog cat = catalogOperator.getCatalog(tenant, projectId);
        Map<String, String> data = new LinkedHashMap<>();
        data.put("status", cat.schemaVersionId() == null ? "empty" : "ok");
        data.put("evidence", mapper.writeValueAsString(CatalogEvidence.cubeEvidence(cat)));
        return OperatorResult.success(data);
    }

    // ── explain ──────────────────────────────────────────────────────────────

    private OperatorResult explain(TenantContext tenant, UUID projectId) throws Exception {
        MappingCatalog cat = catalogOperator.getCatalog(tenant, projectId);
        if (cat.schemaVersionId() == null) {
            return OperatorResult.success(Map.of(
                    "status", "empty",
                    "ddl", mapper.writeValueAsString(List.of())));
        }
        // Symbolic resolver: render the read function with the snapshot id rather than a live
        // (expiring) presigned URL, so explain is stable, readable, and does not touch the lake.
        Map<String, Snapshot> snapshots = sourceResolver.snapshotMap(tenant, projectId);
        DuckDbExecutor.SnapshotResolver symbolic = datasetId -> {
            Snapshot s = snapshots.get(datasetId);
            String fmt = s != null ? s.format() : "";
            String ref = s != null ? s.snapshotId() : datasetId;
            return SnapshotFormats.readExpression(fmt, "snapshot://" + ref);
        };
        List<String> ddl = DuckDbExecutor.buildDdl(cat, symbolic, enforcedByClass(tenant, projectId, cat));

        Map<String, String> data = new LinkedHashMap<>();
        data.put("status", "ok");
        data.put("ddl", mapper.writeValueAsString(ddl));
        return OperatorResult.success(data);
    }

    // ── run (raw SQL over int_ views) ──────────────────────────────────────────

    private OperatorResult run(TenantContext tenant, UUID projectId, OperatorRequest request) throws Exception {
        String sql = request.parameters().getOrDefault("sql", "").trim();
        String guard = rejectIfNotReadOnly(sql);
        if (guard != null) {
            return OperatorResult.failure("INVALID_SQL", guard);
        }
        MappingCatalog cat = catalogOperator.getCatalog(tenant, projectId);
        if (cat.schemaVersionId() == null) {
            return noSchema();
        }
        Map<String, Object> payload =
                executeSql(tenant, projectId, cat, sql, parseOffset(request));
        Map<String, String> data = new LinkedHashMap<>();
        data.put("status", "ok");
        data.put("result", mapper.writeValueAsString(payload));
        return OperatorResult.success(data);
    }

    // ── rewrite-oql (OQL → SQL, no execution) ─────────────────────────────────

    private OperatorResult rewriteOql(TenantContext tenant, UUID projectId, OperatorRequest request) throws Exception {
        String oql = oqlParam(request);
        if (oql.isBlank()) {
            return emptyOql();
        }
        MappingCatalog cat = catalogOperator.getCatalog(tenant, projectId);
        if (cat.schemaVersionId() == null) {
            return noSchema();
        }
        try {
            OqlCompiler.Compiled compiled = OqlCompiler.compile(
                    cat, () -> enforcedByClass(tenant, projectId, cat), oql,
                    plannerConfig.budget(), plannerConfig.joinElimination());
            RelNode logical = compiled.logical();
            RelNode optimized = compiled.optimized();
            String sql = compiled.sql();
            // The same placement decision run-oql executes under, so "explain" (the UI's
            // rewrite-oql) shows the chosen access mode, not the pre-placement default.
            Map<String, edu.upc.dtak.aran.operators.queryengine.plan.PlacementDecider.Decision>
                    placement = datasetAccess.decidePlacement(tenant, optimized);
            // One annotation map for the tree's access= chips and the scans list, so the two
            // cannot disagree — and one round of access lookups rather than two.
            Map<String, String> annotations =
                    PlanShape.accessAnnotations(cat, datasetAccess.accessLabels(tenant, placement));
            PlanShape shape = PlanShape.of(optimized, annotations);
            Map<String, String> data = new LinkedHashMap<>();
            data.put("status", "ok");
            data.put("sql", sql);
            data.put("logicalPlan", PlanExecutor.planString(logical));
            data.put("optimizedPlan", PlanExecutor.planString(optimized));
            data.put("planShape", mapper.writeValueAsString(shape.root()));
            data.put("planShapeText", shape.toCompactString());
            // W-B7: the relations the optimized plan reads, with class, dataset and access mode —
            // "Sources read", and "not read, join eliminated" by difference, without a client
            // parsing view names.
            List<PlanScans.Scan> scans = PlanScans.of(optimized, cat, annotations);
            data.put("scans", mapper.writeValueAsString(PlanScans.report(scans)));
            // UI Tier C1 (J6-F2): every dataset the plan reads — what a data product's page lists
            // with each one's freshness, so "live" is said only when every leaf is read live.
            List<String> leafDatasets = PlanScans.leafDatasets(scans);
            data.put("leafDatasets", mapper.writeValueAsString(leafDatasets));
            // The copy a read of each leaf serves is the one the ACTIVE graph pinned at the last
            // promote (the resolver's default path), which is not the dataset row's current copy
            // once a refresh or re-import has run since. Without it a caller can only measure the
            // row's copy and overstate the freshness of what is read (review 3 of C1). Only when
            // asked: it is one more graph read, and an Explain does not use it.
            if ("true".equals(request.parameters().get(
                    edu.upc.dtak.aran.core.service.ProductLineageService.WITH_LEAF_SNAPSHOTS))) {
                data.put("leafSnapshots", mapper.writeValueAsString(
                        sourceResolver.pinnedSnapshots(tenant, projectId, leafDatasets)));
            }
            // Always present, degraded or not: a plan shown to a person says whether it is the
            // plan the optimizer would have chosen (D3's degradation ladder).
            data.put("planning", mapper.writeValueAsString(compiled.planning().toMap()));
            if (!placement.isEmpty()) {
                data.put("placement", mapper.writeValueAsString(
                        edu.upc.dtak.aran.operators.queryengine.plan.PlacementDecider
                                .report(placement)));
            }
            // The row shape a VIRTUAL data product records as its output_schema (V29): derived
            // straight from the optimizer's own row type, no execution. DataProductService reads
            // this key exactly the way it already reads materialize-oql's "columns" — one shape,
            // two ways to arrive at it (planned vs. described off a real file).
            data.put("columns", ProductColumn.toJson(ProductColumns.of(optimized.getRowType())));
            return OperatorResult.success(data);
        } catch (OqlParser.OqlParseException | OqlPlanner.OqlPlanException e) {
            return invalidOql(request, e);
        }
    }

    // ── check-oql (OQL → logical plan, nothing more) ──────────────────────────

    /**
     * W-B1: what an editor asks while its user is still typing — does this text name things that
     * exist, and what would it produce? Parse and lower only: the logical plan's row type is the
     * query's typed output (the same {@link ProductColumns} shape {@code rewrite-oql} reports), and
     * the lowering's scope is the classes it reads and, through their sources, the datasets.
     *
     * <p><b>Never {@code PlanExecutor.optimize}.</b> Planning cost grows with join depth times
     * union fan-in (P1) and a check runs on every pause in typing; Volcano stays behind
     * an explicit Run or Explain. Nothing executes either, so no DuckDB connection, snapshot or
     * lake read happens — and the planner is built without the model's enforced constraints,
     * whose read and per-class probe planning change neither the row type nor the classes read.
     * A check therefore cannot tell whether the query will <em>run</em> (a source can be offline,
     * a cell can fail to cast); it checks names and shape, which is what a client may say about it.
     */
    private OperatorResult checkOql(TenantContext tenant, UUID projectId, OperatorRequest request) throws Exception {
        String oql = oqlParam(request);
        if (oql.isBlank()) {
            return emptyOql();
        }
        MappingCatalog cat = catalogOperator.getCatalog(tenant, projectId);
        if (cat.schemaVersionId() == null) {
            return noSchema();
        }
        try {
            Lowered lowered = lowerForReferences(cat, oql);
            Map<String, String> data = new LinkedHashMap<>();
            data.put("status", "ok");
            data.put("columns", ProductColumn.toJson(ProductColumns.of(lowered.logical().getRowType())));
            data.put("classes", mapper.writeValueAsString(lowered.classes()));
            data.put("datasetIds", mapper.writeValueAsString(lowered.datasetIds()));
            return OperatorResult.success(data);
        } catch (OqlParser.OqlParseException | OqlPlanner.OqlPlanException e) {
            return invalidOql(request, e);
        }
    }

    /**
     * UI Tier C1: what several stored OQL texts read — "which products use this dataset or this
     * class", and whether a VIRTUAL product's query still resolves after a promote (J6-F12) —
     * answered from ONE catalog read, with {@link #checkOql}'s lowering per text and nothing more:
     * never optimized (P1) and never executed. Each entry answers for its own text in the order
     * given: {@code ok} with the classes in scope, their datasets and the text's row shape
     * ({@code columns}, {@code check-oql}'s), or {@code error} with the refusal {@code check-oql}
     * would give, so one broken product does not hide the others.
     *
     * <p>A dependency read this way is the class-level one: the classes the query names and every
     * source of each. The optimizer may still eliminate a join and read less; a product's own page
     * asks {@code rewrite-oql} for the leaves it really reads.
     */
    private OperatorResult oqlReferences(TenantContext tenant, UUID projectId, OperatorRequest request) throws Exception {
        String raw = request.parameters().getOrDefault("oqls", "").trim();
        List<String> oqls;
        try {
            oqls = raw.isEmpty() ? List.of() : List.of(mapper.readValue(raw, String[].class));
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            return OperatorResult.failure("INVALID_PARAMETER", "oqls must be a JSON array of strings.");
        }
        MappingCatalog cat = catalogOperator.getCatalog(tenant, projectId);
        if (cat.schemaVersionId() == null) {
            return noSchema();
        }
        List<Map<String, Object>> references = new ArrayList<>();
        for (String oql : oqls) {
            Map<String, Object> entry = new LinkedHashMap<>();
            try {
                Lowered lowered = lowerForReferences(cat, oql == null ? "" : oql.trim());
                entry.put("status", "ok");
                entry.put("classes", lowered.classes());
                entry.put("datasetIds", lowered.datasetIds());
                // The row shape the text has under THIS catalog, as check-oql reports it: a
                // VIRTUAL product reads the ACTIVE version, so the promote-time re-check records
                // it as the product's output_schema (D8) — the name a column has, and its type,
                // follow the version the next read runs against.
                entry.put("columns", columnMaps(ProductColumns.of(lowered.logical().getRowType())));
            } catch (OqlParser.OqlParseException | OqlPlanner.OqlPlanException e) {
                entry.put("status", "error");
                entry.put("errorCode", "INVALID_OQL");
                entry.put("message", OqlHabits.messageOf(e));
            }
            references.add(entry);
        }
        Map<String, String> data = new LinkedHashMap<>();
        data.put("status", "ok");
        data.put("schemaVersionId", cat.schemaVersionId());
        data.put("references", mapper.writeValueAsString(references));
        return OperatorResult.success(data);
    }

    /**
     * Which datasets queries read, as the project's graphs say it: those the ACTIVE graph holds,
     * each with the copy it pins ({@code null} for one read live from its source) and the
     * integrated classes it feeds, and the same pins for the DRAFT version named by
     * {@code draftVersionId}. The dataset list turns this into a sentence per dataset.
     *
     * <p>The pin is the point: the resolver serves a snapshot-held dataset from the copy the ACTIVE
     * graph pins, and a refresh or a new upload moves only the dataset row's copy, so the row alone
     * cannot say what a query reads. Read from the graphs rather than from {@link #catalog}: a
     * dataset enrolled with no accepted alignment is in the graph under no class, and is still
     * compiled into the version.
     */
    private OperatorResult datasetReach(TenantContext tenant, UUID projectId, OperatorRequest request) throws Exception {
        GraphVersion active = graphStore.currentVersion(tenant, projectId);
        Map<String, Map<String, @Nullable Object>> activeDatasets = new LinkedHashMap<>();
        if (active != null) {
            Map<String, Set<String>> classesByDataset = new HashMap<>();
            for (MappingCatalog.IntegratedClass ic : catalogOperator.getCatalog(tenant, projectId).classes().values()) {
                for (MappingCatalog.SourceView sv : ic.sources()) {
                    classesByDataset.computeIfAbsent(sv.datasetId(), d -> new LinkedHashSet<>())
                            .add(Names.localName(ic.iri()));
                }
            }
            datasetPins(tenant, SchemaGraphs.active(projectId)).forEach((ds, pin) -> {
                Map<String, @Nullable Object> entry = new LinkedHashMap<>();
                entry.put("pinnedSnapshotId", pin);
                entry.put("classes", List.copyOf(classesByDataset.getOrDefault(ds, Set.of())));
                activeDatasets.put(ds, entry);
            });
        }
        Map<String, Map<String, @Nullable Object>> draftDatasets = null;
        UUID draftVersionId = edu.upc.dtak.aran.core.util.Ids.parseOrNull(request.parameters().get("draftVersionId"));
        if (draftVersionId != null) {
            draftDatasets = new LinkedHashMap<>();
            for (Map.Entry<String, @Nullable String> e : datasetPins(tenant, SchemaGraphs.version(draftVersionId)).entrySet()) {
                Map<String, @Nullable Object> entry = new LinkedHashMap<>();
                entry.put("pinnedSnapshotId", e.getValue());
                draftDatasets.put(e.getKey(), entry);
            }
        }
        Map<String, @Nullable Object> reach = new LinkedHashMap<>();
        reach.put("activeVersionId", active == null ? null : active.id().toString());
        reach.put("activeVersionNumber", active == null ? null : active.versionNumber());
        reach.put("active", activeDatasets);
        reach.put("draft", draftDatasets);
        return OperatorResult.success(Map.of("status", "ok", "reach", mapper.writeValueAsString(reach)));
    }

    /**
     * Every dataset a schema graph names on a source class, with the copy it pins there. A class
     * names its dataset by {@code nx:datasetId}, or by {@code nx:provenance} in a graph written
     * before that existed; a dataset read live has no {@code nx:snapshotId} and maps to null.
     */
    private Map<String, @Nullable String> datasetPins(TenantContext tenant, String graphUri) {
        Model model = graphStore.query(tenant, """
                PREFIX nx: <%s>
                CONSTRUCT { ?c nx:datasetId ?d ; nx:snapshotId ?s }
                WHERE { GRAPH <%s> {
                    { ?c nx:datasetId ?d } UNION { ?c nx:provenance ?d }
                    OPTIONAL { ?c nx:snapshotId ?s } } }
                """.formatted(NxVocab.NS, graphUri));
        Property datasetId = model.createProperty(NxVocab.DATASET_ID);
        Property snapshotId = model.createProperty(NxVocab.NS + "snapshotId");
        Map<String, @Nullable String> out = new LinkedHashMap<>();
        model.listStatements(null, datasetId, (org.apache.jena.rdf.model.RDFNode) null).forEachRemaining(st -> {
            if (!st.getObject().isLiteral()) {
                return;
            }
            Statement pin = st.getSubject().getProperty(snapshotId);
            String snap = pin != null && pin.getObject().isLiteral() ? pin.getString() : null;
            // One dataset can sit under several source classes; any one of them carrying a pin names it.
            if (snap != null || !out.containsKey(st.getString())) {
                out.put(st.getString(), snap);
            }
        });
        return out;
    }

    /** A lowering's logical plan and its scope: the classes it reads and their sources' datasets. */
    private record Lowered(RelNode logical, List<Map<String, String>> classes, Set<String> datasetIds) {}

    /**
     * check-oql's lowering, shared with oql-references: parse and lower against {@code cat} with no
     * enforced constraints and no optimize. Lets OqlParseException and OqlPlanException through.
     */
    private static Lowered lowerForReferences(MappingCatalog cat, String oql) {
        OqlPlanner planner = new OqlPlanner(cat);
        RelNode logical = planner.lower(OqlParser.parse(oql));
        List<Map<String, String>> classes = new ArrayList<>();
        Set<String> datasetIds = new LinkedHashSet<>();
        for (MappingCatalog.IntegratedClass cls : planner.classesInScope()) {
            Map<String, String> c = new LinkedHashMap<>();
            c.put("iri", cls.iri());
            c.put("name", Names.localName(cls.iri()));
            classes.add(c);
            cls.sources().forEach(sv -> datasetIds.add(sv.datasetId()));
        }
        return new Lowered(logical, classes, datasetIds);
    }

    /**
     * Columns as {@code {name, typeName, jdbcType}} objects for a payload serialised whole — the keys
     * and order {@link ProductColumn#toJson} writes for a payload that carries them as a string.
     */
    private static List<Map<String, Object>> columnMaps(List<ProductColumn> columns) {
        return columns.stream()
                .map(c -> {
                    Map<String, Object> col = new LinkedHashMap<>();
                    col.put("name", c.name());
                    col.put("typeName", c.typeName());
                    col.put("jdbcType", c.jdbcType());
                    return col;
                })
                .toList();
    }

    // ── run-oql (OQL → SQL → rows) ────────────────────────────────────────────

    private OperatorResult runOql(TenantContext tenant, UUID projectId, OperatorRequest request) throws Exception {
        String oql = oqlParam(request);
        if (oql.isBlank()) {
            return emptyOql();
        }
        int pageSize;
        try {
            pageSize = parsePageSize(request);
        } catch (NumberFormatException e) {
            return OperatorResult.failure("INVALID_LIMIT",
                    "limit must be an integer: " + request.parameters().get("limit"));
        }
        MappingCatalog cat = catalogOperator.getCatalog(tenant, projectId);
        if (cat.schemaVersionId() == null) {
            return noSchema();
        }
        try {
            // One read, two consumers: the planner must reason with exactly the constraints the
            // view bodies are about to enforce (compiled.enforced(), handed to executeSql below).
            // Two independent reads would usually agree, and the once they did not — a constraint
            // un-enforced between them — the planner would have dropped rows the views then returned.
            OqlCompiler.Compiled compiled = OqlCompiler.compile(
                    cat, () -> enforcedByClass(tenant, projectId, cat), oql,
                    plannerConfig.budget(), plannerConfig.joinElimination());
            RelNode logical = compiled.logical();
            RelNode optimized = compiled.optimized();
            String sql = compiled.sql();
            // Physical placement (λ): decided from the optimized plan — the pushed predicates
            // determine each dual-access leaf's effective transfer — then handed to the resolver
            // as overrides so what runs IS what was decided.
            Map<String, edu.upc.dtak.aran.operators.queryengine.plan.PlacementDecider.Decision>
                    placement = datasetAccess.decidePlacement(tenant, optimized);
            Map<String, Object> payload =
                    executeSql(tenant, projectId, cat, sql, parseOffset(request),
                            pageSize, compiled.enforced(), DatasetAccess.accessOverrides(placement));
            payload.put("sql", sql);
            // What each column IS, as the query declares it — KEY / MEASURE / VALUE. Only the
            // OQL path can supply this; raw `run` has no query semantics to report, and its
            // payload simply omits the field. See OqlPlanner.ColumnRole.
            payload.put("columnRoles", compiled.planner().columnRoles().stream().map(Enum::name).toList());
            // W-B3: what each column IS as a type — the same ProductColumns shape rewrite-oql and a
            // VIRTUAL product's output_schema use, in the order of `headers`.
            payload.put("columns", columnMaps(ProductColumns.of(optimized.getRowType())));
            payload.put("logicalPlan", PlanExecutor.planString(logical));
            payload.put("optimizedPlan", PlanExecutor.planString(optimized));
            Map<String, String> annotations =
                    PlanShape.accessAnnotations(cat, datasetAccess.accessLabels(tenant, placement));
            PlanShape shape = PlanShape.of(optimized, annotations);
            payload.put("planShape", shape.root());
            payload.put("planShapeText", shape.toCompactString());
            // W-B7, as rewrite-oql: the relations this run read, and how.
            payload.put("scans", PlanScans.report(PlanScans.of(optimized, cat, annotations)));
            payload.put("planning", compiled.planning().toMap());
            if (!placement.isEmpty()) {
                payload.put("placement", edu.upc.dtak.aran.operators.queryengine.plan
                        .PlacementDecider.report(placement));
            }
            Map<String, String> data = new LinkedHashMap<>();
            data.put("status", "ok");
            data.put("sql", sql);
            data.put("result", mapper.writeValueAsString(payload));
            return OperatorResult.success(data);
        } catch (OqlParser.OqlParseException | OqlPlanner.OqlPlanException e) {
            return invalidOql(request, e);
        }
    }

    // ── materialize-oql (OQL → COPY … TO parquet, no row cap) ─────────────────

    /**
     * Execute a product's OQL through the exact {@code run-oql} pipeline but with the
     * row cap disabled at <em>both</em> of its layers (no {@code LIMIT MAX_ROWS+1}
     * appended, no post-fetch cap) and the final SELECT wrapped in a DuckDB
     * {@code COPY (…) TO '<tmp>.parquet' (FORMAT PARQUET)} on the same connection,
     * inside the query's own {@link QueryWorkspace}, which deletes the snapshots it downloaded.
     *
     * <p>An <em>internal</em> operation: {@code DataProductService} drives it through
     * the orchestrator (core cannot depend on DuckDB), then uploads the parquet to the
     * lake and deletes it. The result carries the temp path, not the bytes.
     * {@code WrapperSqlValidator} only guards user wrappers; this COPY is built here,
     * around planner-generated SQL, so it is not subject to it. A product over a
     * federated dataset materializes from the <em>live</em> source (the resolver's
     * attached-catalog branch): its executor is prepared exactly as run-oql's
     * ({@link #prepare}), with no branch of its own for how the resolver reaches a source.
     */
    private OperatorResult materializeOql(TenantContext tenant, UUID projectId, OperatorRequest request) throws Exception {
        String oql = oqlParam(request);
        if (oql.isBlank()) {
            return emptyOql();
        }
        MappingCatalog cat = catalogOperator.getCatalog(tenant, projectId);
        if (cat.schemaVersionId() == null) {
            return noSchema();
        }
        Map<String, List<String>> enforced = enforcedByClass(tenant, projectId, cat);
        String sql;
        Map<String, edu.upc.dtak.aran.operators.queryengine.plan.PlacementDecider.Decision>
                placement;
        edu.upc.dtak.aran.operators.queryengine.plan.Planning planning;
        RelNode optimizedPlan;
        try {
            OqlCompiler.Compiled compiled =
                    OqlCompiler.compile(cat, () -> enforced, oql,
                            plannerConfig.budget(), plannerConfig.joinElimination());
            RelNode optimized = compiled.optimized();
            planning = compiled.planning();
            optimizedPlan = optimized;
            if (planning.degraded()) {
                // Also in the log, for whoever reads it there; the product itself carries it in its
                // build provenance (`buildProvenance`, UI Tier D6) so its page can say it.
                log.warn("materialize-oql planned under a cut budget ({}, {} productions): {}",
                        planning.degradation(), planning.productions(), oql);
            }
            sql = compiled.sql();
            // Same placement rule as run-oql: a product materialization over a dual-access
            // dataset reads the leaf the cost decision picked, legality-gated identically.
            placement = datasetAccess.decidePlacement(tenant, optimized);
        } catch (OqlParser.OqlParseException | OqlPlanner.OqlPlanException e) {
            return invalidOql(request, e);
        }

        // PARQUET for a data product's stored snapshot; CSV for an ad-hoc export, because that is
        // what lands in a spreadsheet without a second tool. Same query, same uncapped path.
        String format = request.parameters().getOrDefault("format", "PARQUET").trim().toUpperCase(Locale.ROOT);
        if (!format.equals("PARQUET") && !format.equals("CSV")) {
            return OperatorResult.failure("INVALID_FORMAT", "format must be PARQUET or CSV, got: " + format);
        }
        boolean csv = format.equals("CSV");
        boolean productBuild = "true".equals(request.parameters().get(
                edu.upc.dtak.aran.core.service.DataProductService.PRODUCT_BUILD));

        UUID tenantUuid = EngineErrors.parseTenantId(request.tenantId());
        String suffix = csv ? ".csv" : ".parquet";
        long rowCount;
        Path target;
        String provenance;
        Map<String, String> overrides = DatasetAccess.accessOverrides(placement);
        try (QueryWorkspace workspace = QueryWorkspace.create()) {
            ResolutionContext ctx =
                    sourceResolver.snapshotResolver(tenant, projectId, tenantUuid, overrides, workspace.dir());
            // Written inside the workspace, the one directory this connection may touch; handed
            // off below, once the connection is closed, because the caller streams or uploads it
            // after this call and then deletes it.
            Path staged = workspace.stage("aran-product-", suffix);
            String stagedLiteral = Names.sqlLiteral(staged.toAbsolutePath().toString());
            try (DuckDbExecutor exec = new DuckDbExecutor(cat, ctx.resolver(), enforced)) {
                prepare(exec, cat, ctx, sql, tenantUuid, workspace.dir(), overrides,
                        productBuild ? null : exportTimeout);
                String copy = "COPY (\n" + sql + "\n) TO '" + stagedLiteral + "' ("
                        + (csv ? "FORMAT CSV, HEADER" : "FORMAT PARQUET") + ")";
                if (productBuild) {
                    exec.execute(copy);
                } else {
                    exec.execute(copy, exportTimeout);
                }
                rowCount = countRows(exec, staged, format);
            }
            // What this build read, said while it is known: placement is decided per query and the
            // copies move on, so it cannot be reconstructed from a later read. Taken AFTER the
            // build, because the resolver binds each leaf when the views are created and can fail
            // open there (a copy it cannot download, a live scan it cannot build) — the record is
            // what it did, not what it was told (UD2.B1).
            provenance = datasetAccess.buildProvenance(tenant, cat, optimizedPlan, planning, placement,
                    ctx.snapshots(), ctx.reads());
            target = workspace.handOff(staged, "aran-product-", suffix);
        }

        Map<String, String> data = new LinkedHashMap<>();
        data.put("status", "ok");
        // Kept as `parquetPath` regardless of format: DataProductService reads this key, and it
        // only ever asks for PARQUET. `path` is the format-neutral name for new callers.
        data.put("parquetPath", target.toAbsolutePath().toString());
        data.put("path", target.toAbsolutePath().toString());
        data.put("format", format);
        data.put("rowCount", Long.toString(rowCount));
        data.put("sql", sql);
        // The version these rows mean (UI-OD12): the catalog this build planned against — which a
        // product refresh cannot choose, since materialize-oql always reads the ACTIVE catalog.
        data.put("schemaVersionId", cat.schemaVersionId());
        data.put("buildProvenance", provenance);
        if (!csv) {
            // The result's own columns, for the caller to record on the product: the JDBC
            // `products` schema describes its tables from the registry, and asking the lake for
            // a snapshot's header once per browsed table is the cost that buys.
            data.put("columns", ProductColumn.toJson(ProductSqlExecutor.describeParquet(target)));
        }
        return OperatorResult.success(data);
    }

    /**
     * The rows in a file {@code exec} just wrote, counted on the same connection: its lockdown
     * confines it to the query's workspace, where the file is until it is handed off.
     */
    private static long countRows(DuckDbExecutor exec, Path file, String format) {
        DuckDbExecutor.QueryResult count = exec.run("SELECT count(*) FROM "
                + SnapshotFormats.readExpression(format, file.toAbsolutePath().toString()));
        return Long.parseLong(String.valueOf(count.rows().get(0).get(0)));
    }

    // ── materialize-source-sql (client SQL over sources-tier aliases, no rewrite) ──

    /**
     * Execute a client's own SQL over the sources-tier alias views and write the whole result
     * to a parquet file — the sources analogue of {@code materialize-product-sql}, with the
     * same contract ({@code data.path} to a temp parquet the caller streams and deletes).
     *
     * <p>Unlike the products half this runs on the snapshot view stack, so it goes through
     * {@link SourceResolver#snapshotResolver} exactly as {@code run} and {@code materialize-oql}
     * do: pruning decides which snapshots are fetched (alias names count as references —
     * {@link DuckDbExecutor#referencedClasses}), and the same filesystem lockdown applies. The
     * SQL screen is load-bearing here for the same reason as the products path: this is
     * arbitrary client SQL inside Aran's process.
     */
    private OperatorResult materializeSourceSql(TenantContext tenant, UUID projectId, OperatorRequest request)
            throws Exception {
        String sql = request.parameters().getOrDefault("sql", "").trim();
        String guard = rejectIfNotReadOnly(sql);
        if (guard != null) {
            return OperatorResult.failure("INVALID_SQL", guard);
        }
        MappingCatalog cat = catalogOperator.getCatalog(tenant, projectId);
        if (cat.schemaVersionId() == null) {
            return noSchema();
        }

        UUID tenantUuid = EngineErrors.parseTenantId(request.tenantId());
        long rowCount;
        List<ProductColumn> columns;
        Path target;
        try (QueryWorkspace workspace = QueryWorkspace.create()) {
            ResolutionContext ctx = sourceResolver.snapshotResolver(tenant, projectId, tenantUuid, workspace.dir());
            // Written inside the workspace this connection is confined to, and handed off once it
            // is closed: the caller streams the result after this call, then deletes it.
            Path staged = workspace.stage("aran-source-sql-", ".parquet");
            String stagedLiteral = Names.sqlLiteral(staged.toAbsolutePath().toString());
            try (DuckDbExecutor exec =
                         new DuckDbExecutor(cat, ctx.resolver(), enforcedByClass(tenant, projectId, cat))) {
                prepare(exec, cat, ctx, sql, tenantUuid, workspace.dir(), Map.of(), exportTimeout);
                try {
                    // The client's text on lines of its own, as capRows writes it: on the same
                    // line a trailing -- would comment out the staged target and leave its own TO.
                    exec.execute("COPY (\n" + sql + "\n) TO '" + stagedLiteral + "' (FORMAT PARQUET)",
                            exportTimeout);
                } catch (QueryTimeoutException e) {
                    // Not the client's SQL to fix: the same failure an interactive query that hits
                    // its ceiling gets.
                    throw e;
                } catch (Exception e) {
                    // The client's own statement failed. Its error to fix — hand back the names
                    // it could have used, as the products path does.
                    return OperatorResult.failure("INVALID_SQL", sourceSqlMessage(e, cat));
                }
                rowCount = countRows(exec, staged, "PARQUET");
                columns = ProductSqlExecutor.describeParquet(staged);
            }
            target = workspace.handOff(staged, "aran-source-sql-", ".parquet");
        }

        Map<String, String> data = new LinkedHashMap<>();
        data.put("status", "ok");
        data.put("path", target.toAbsolutePath().toString());
        data.put("parquetPath", target.toAbsolutePath().toString());
        data.put("format", "PARQUET");
        data.put("rowCount", Long.toString(rowCount));
        // Echoed back unchanged — byte-identical to what the client sent is the whole claim.
        data.put("sql", sql);
        data.put("columns", ProductColumn.toJson(columns));
        return OperatorResult.success(data);
    }

    /** As {@link #productSqlMessage}, for the sources tier: DuckDB's message plus the names. */
    private static String sourceSqlMessage(Exception failure, MappingCatalog cat) {
        String message = EngineErrors.rootMessage(failure);
        if (!message.toLowerCase(Locale.ROOT).contains("does not exist")) {
            return message;
        }
        List<String> names = cat.sourceCatalog().tables().stream()
                .map(edu.upc.dtak.aran.core.domain.SourceCatalog.SourceTable::sqlName).toList();
        if (names.isEmpty()) {
            return message + " — no bootstrapped source of this organization is in the active schema,"
                    + " so the sources schema is empty.";
        }
        return message + " — available source tables: " + String.join(", ", names);
    }

    // ── materialize-product-sql (client SQL over products, no rewrite) ─────────

    /**
     * Execute a client's own SQL over the tenant's materialized data products and write the whole
     * result to a parquet file — the passthrough half of the JDBC catalog split.
     *
     * <p>Nothing about the mediated schema is consulted: no mapping catalog, no wrapper views, no
     * planner, no OQL. A data product <em>is</em> a materialized query result, so the statement
     * runs against its parquet the way it would against any warehouse table, and the only thing
     * this method decides is which product views exist while it runs.
     *
     * <p>Guarded by the same screen {@code run} applies — SELECT/WITH only, and no file, HTTP or
     * scan function. That screen is load-bearing here rather than defence in depth: the statement
     * is arbitrary client SQL executing inside Aran's own process, so {@code read_csv_auto} would
     * be a server-file read and {@code postgres_scan}, or another tenant's attached catalog, a
     * cross-tenant one.
     */
    private OperatorResult materializeProductSql(TenantContext tenant, UUID projectId, OperatorRequest request)
            throws Exception {
        String sql = request.parameters().getOrDefault("sql", "").trim();
        String rejection = rejectIfNotReadOnly(sql);
        if (rejection != null) {
            return OperatorResult.failure("INVALID_SQL", rejection);
        }

        UUID tenantUuid = EngineErrors.parseTenantId(request.tenantId());
        ProductCatalog products = ProductCatalog.of(dataProductRepository.findByProject(tenant, projectId));

        // Does this statement name any VIRTUAL product? Only then is the graph-tier view context an
        // OQL expansion needs built. A purely-materialized statement takes exactly today's path —
        // no catalog fetch, no buildDdl — which is the byte-identical regression guarantee.
        List<ProductTable> referencedVirtual = products.tables().stream()
                .filter(t -> t.product().accessMode() == ProductAccessMode.VIRTUAL
                        && ProductSqlExecutor.references(sql, t.sqlName()))
                .toList();

        long rowCount;
        List<ProductColumn> columns;
        Set<String> referenced;
        Path target;
        // One workspace for everything this statement touches: product snapshots the executor
        // downloads, the graph-tier snapshots a virtual expansion reads, and the result. It is the
        // one part of the working area the products-tier lockdown allowlists (T3.5), and closing
        // it deletes whatever the query left there.
        try (QueryWorkspace workspace = QueryWorkspace.create()) {
            // Handed off below, once the connection is closed: the caller streams it, then
            // deletes it.
            Path staged = workspace.stage("aran-product-sql-", ".parquet");

            VirtualExecutionContext virtual =
                    referencedVirtual.isEmpty() ? null
                            : virtualExecutionContext(tenant, projectId, tenantUuid, referencedVirtual,
                                    workspace.dir());

            try (ProductSqlExecutor exec = new ProductSqlExecutor(tenantUuid, products,
                    snapshotCache, lake, workspace.dir())) {
                if (virtual != null) {
                    exec.withVirtualContext(virtual.graphSetupDdl(), virtual.bodyProvider(),
                            virtual.connectionSetup());
                }
                // T3.5 (audit JDBC_AVATICA-1): the client's SQL runs only behind the same
                // filesystem lockdown every sibling SQL-accepting path installs; the token screen
                // stops being the sole layer on the most hostile input in the system. Before the
                // views are registered, so a virtual product's live reads bind under it too.
                exec.limitTempDirectory(maxTempDirectorySize);
                exec.lockDown(sourceResolver.queryFileRoots(tenantUuid, workspace.dir()));
                referenced = exec.registerReferencedBy(sql);
                try {
                    exec.copyToParquet(sql, staged, exportTimeout);
                } catch (QueryTimeoutException e) {
                    throw e;
                } catch (Exception e) {
                    // The client's own statement failed to run. That is its error to fix, not an
                    // engine fault, so it comes back as INVALID_SQL with the names it could have
                    // used. First: was the failure a "table not found" for a virtual product whose
                    // view was skipped because its OQL no longer expands? Then say exactly that,
                    // naming the product — clearer than the generic "available products" list,
                    // which would even list the broken product as if it were selectable.
                    String brokenExplanation = explainBrokenVirtual(e, virtual);
                    if (brokenExplanation != null) {
                        return OperatorResult.failure("INVALID_SQL", brokenExplanation);
                    }
                    return OperatorResult.failure("INVALID_SQL", productSqlMessage(e, products));
                }
                rowCount = exec.rowCountOf(staged);
                columns = ProductSqlExecutor.describeParquet(staged);
            }
            target = workspace.handOff(staged, "aran-product-sql-", ".parquet");
        }

        Map<String, String> data = new LinkedHashMap<>();
        data.put("status", "ok");
        data.put("path", target.toAbsolutePath().toString());
        data.put("parquetPath", target.toAbsolutePath().toString());
        data.put("format", "PARQUET");
        data.put("rowCount", Long.toString(rowCount));
        // Echoed back unchanged. That it is byte-identical to what the client sent is the whole
        // claim this operation makes, so it is worth being able to assert on.
        data.put("sql", sql);
        data.put("products", String.join(",", referenced));
        data.put("columns", ProductColumn.toJson(columns));
        return OperatorResult.success(data);
    }

    /**
     * The graph-tier DDL, the per-product OQL→SQL bodies, and the connection setup a
     * {@link ProductSqlExecutor} needs to bind virtual products. The snapshots the resolver
     * downloaded building it sit in the caller's {@link QueryWorkspace}, which deletes them once
     * the query has run.
     *
     * <p>{@code bodyProvider} returns {@code null} for a product whose OQL did not expand against the
     * active schema; {@code brokenByName} records those (sqlName → reason) so a statement that truly
     * selected from one can be told which product failed and why. See {@code #virtualExecutionContext}.
     */
    private record VirtualExecutionContext(List<String> graphSetupDdl,
                                           Function<DataProduct, @Nullable String> bodyProvider,
                                           Map<String, String> brokenByName,
                                           @Nullable ConnectionSetup connectionSetup) {}

    /**
     * Build the read-time expansion context for the VIRTUAL products a products-tier statement
     * names.
     *
     * <p>Expansion is against the <b>ACTIVE</b> catalog (ruling R3): {@code catalogOperator
     * .getCatalog} is the tenant's ACTIVE mapping catalog, and the enforced constraints are the
     * ones currently enforced — the same two reads {@code run-oql} makes — which is precisely what
     * "always fresh + live denial-constraint enforcement" means. A product's pinned
     * {@code schemaVersionId} is deliberately not consulted here; if the active schema no longer
     * supports the product's OQL, {@link #expandVirtualOql} fails with an honest error rather than
     * silently serving stale semantics.
     *
     * <p>Each product's OQL is planned once, and the union of the classes those plans touch drives
     * a pruned {@code buildDdl} — so a virtual read downloads only the snapshots its own classes
     * need, never the whole catalog, into {@code workDir}. Resolving each dataset is also what
     * fills the {@link ConnectionSetup} (secrets, attachments), so it is complete here.
     */
    private VirtualExecutionContext virtualExecutionContext(TenantContext tenant, UUID projectId, UUID tenantUuid,
                                                            List<ProductTable> referencedVirtual,
                                                            Path workDir) {
        MappingCatalog cat = catalogOperator.getCatalog(tenant, projectId);
        if (cat.schemaVersionId() == null) {
            throw new IllegalStateException("No active global schema — a virtual data product"
                    + " expands its OQL against the active schema, so there must be one. Promote an"
                    + " integrated schema version first.");
        }
        Map<String, List<String>> enforced = enforcedByClass(tenant, projectId, cat);

        // Plan each referenced virtual product's OQL once, indexed by product id, and collect the
        // union of classes the plans read so buildDdl is pruned to exactly them.
        //
        // A per-product expansion failure is CAUGHT and isolated here: a broken/unplannable virtual
        // product (its OQL no longer plans against the active schema — a state the design permits,
        // "re-pin = edit the product") must never fail a statement that only word-matched its name.
        // It is recorded in brokenByName and its view is later skipped; a statement that genuinely
        // selects from it fails at execution with a message naming it (see explainBrokenVirtual).
        Map<UUID, String> bodyByProduct = new LinkedHashMap<>();
        Map<String, String> brokenByName = new LinkedHashMap<>();
        Set<String> requiredClasses = new LinkedHashSet<>();
        for (ProductTable t : referencedVirtual) {
            try {
                String body = expandVirtualOql(t.product(), cat, enforced);
                bodyByProduct.put(t.product().id(), body);
                requiredClasses.addAll(DuckDbExecutor.referencedClasses(cat, body));
            } catch (RuntimeException e) {
                brokenByName.put(t.sqlName(), EngineErrors.rootMessage(e));
                log.warn("Virtual data product '{}' does not expand against the active schema — its"
                        + " view will be skipped; only a statement that selects from it will fail.",
                        t.sqlName(), e);
            }
        }

        // buildDdl calls the resolver per source, which downloads snapshots into workDir; the
        // caller's workspace deletes them, a failure here included.
        ResolutionContext ctx = sourceResolver.snapshotResolver(tenant, projectId, tenantUuid, workDir);
        List<String> graphDdl = DuckDbExecutor.buildDdl(cat, ctx.resolver(), enforced, requiredClasses);

        // Null for a product that did not expand (recorded in brokenByName) — the executor reads
        // this as "skip this view", not "fail the statement".
        Function<DataProduct, @Nullable String> provider = product -> bodyByProduct.get(product.id());
        // "null when none" is withVirtualContext's contract, and the executor reads a non-null
        // setup as external access in play; the resolver always builds one.
        @Nullable ConnectionSetup setup = ctx.connectionSetup().isEmpty() ? null : ctx.connectionSetup();
        return new VirtualExecutionContext(graphDdl, provider, brokenByName, setup);
    }

    /**
     * A virtual product's stored OQL, expanded to SQL through the exact GAV pipeline
     * {@code run-oql}/{@code materialize-oql} use (parse → plan → optimize → unparse). The enforced
     * constraints reach both the planner and, via {@code buildDdl}, the view bodies — one read, so
     * the plan reasons with exactly the constraints the views will apply.
     *
     * <p>A product whose OQL no longer plans against the ACTIVE catalog fails here with a clear
     * message (ruling R3: re-pinning a virtual product to a schema its OQL still fits is editing
     * the product, not something a read silently papers over).
     */
    private String expandVirtualOql(DataProduct product, MappingCatalog cat,
                                    Map<String, List<String>> enforced) {
        try {
            OqlCompiler.Compiled compiled =
                    OqlCompiler.compile(cat, () -> enforced, product.oql(),
                            plannerConfig.budget(), plannerConfig.joinElimination());
            if (compiled.planning().degraded()) {
                log.warn("Virtual product '{}' expanded under a cut budget ({}, {} productions)",
                        product.name(), compiled.planning().degradation(),
                        compiled.planning().productions());
            }
            return compiled.sql();
        } catch (OqlParser.OqlParseException | OqlPlanner.OqlPlanException e) {
            throw new IllegalStateException("Virtual data product '" + product.name()
                    + "' no longer expands against the active schema: " + e.getMessage(), e);
        }
    }

    /**
     * If a statement failed with a "table not found" for a virtual product whose view was skipped
     * (its OQL no longer expands), a message naming that product and why — otherwise {@code null}.
     *
     * <p>This is the self-scoped half of the failure-isolation contract: a broken virtual product
     * never poisons an unrelated statement (its view is simply absent), and the one statement that
     * genuinely selected from it gets a clear reason instead of the generic "available products"
     * list — which would otherwise even list the broken product as if it were selectable, since it
     * is still {@code queryable()}. Only "does not exist"/"not found" errors are considered, and only
     * a broken product whose name the error text actually carries, so an unrelated failure falls
     * through to {@link #productSqlMessage}.
     */
    private static @Nullable String explainBrokenVirtual(Exception failure,
                                                         @Nullable VirtualExecutionContext virtual) {
        if (virtual == null || virtual.brokenByName().isEmpty()) {
            return null;
        }
        String message = EngineErrors.rootMessage(failure);
        String lower = message.toLowerCase(Locale.ROOT);
        if (!lower.contains("does not exist") && !lower.contains("not found")) {
            return null;
        }
        for (Map.Entry<String, String> broken : virtual.brokenByName().entrySet()) {
            if (ProductSqlExecutor.references(message, broken.getKey())) {
                return "Virtual data product '" + broken.getKey() + "' cannot be queried: its stored"
                        + " OQL no longer expands against the active schema (" + broken.getValue()
                        + "). Recreate the product against the current schema.";
            }
        }
        return null;
    }

    /**
     * DuckDB's message, plus the names it would have accepted.
     *
     * <p>A client that types the product's <em>display</em> name, or one that is on the wrong
     * schema and has sent OQL down this path, gets "Table with name X does not exist" from a
     * catalog it cannot browse from the error. Listing the registry's table names turns that into
     * a correctable mistake.
     */
    private static String productSqlMessage(Exception failure, ProductCatalog products) {
        String message = EngineErrors.rootMessage(failure);
        if (!message.toLowerCase(Locale.ROOT).contains("does not exist")) {
            return message;
        }
        List<String> names = products.tables().stream().map(ProductTable::sqlName).toList();
        if (names.isEmpty()) {
            return message + " — no data product of this organization has been materialized yet, so the"
                    + " products schema is empty. Materialize a product first, or query the"
                    + " integrated schema with OQL on the graph schema.";
        }
        return message + " — materialized data products are: " + String.join(", ", names)
                + " (and " + ProductSqlExecutor.REGISTRY_TABLE + ", the registry itself).";
    }

    // ── preview-parquet (lake snapshot → first rows) ───────────────────────────

    /**
     * Preview a materialized parquet snapshot: download it from the lake, read the
     * first {@code limit} rows via an in-memory DuckDB, and shape the payload exactly
     * like {@link #executeSql}. Internal operation backing {@code DataProductService.preview}.
     */
    private OperatorResult previewParquet(TenantContext tenant, UUID projectId, OperatorRequest request) throws Exception {
        String snapshotId = request.parameters().getOrDefault("snapshotId", "").trim();
        if (snapshotId.isBlank()) {
            return OperatorResult.failure("INVALID_SNAPSHOT", "snapshotId is required.");
        }
        int limit;
        try {
            limit = Integer.parseInt(request.parameters().getOrDefault("limit", "100"));
        } catch (NumberFormatException e) {
            return OperatorResult.failure("INVALID_LIMIT", "limit must be an integer.");
        }
        limit = Math.max(1, Math.min(limit, MAX_ROWS));

        long started = System.currentTimeMillis();
        UUID tenantUuid = EngineErrors.parseTenantId(request.tenantId());
        Path tmp = QueryTempDir.createFile("aran-product-preview-", ".parquet");
        try {
            // Streamed to disk, never held as an array: a preview reads at most MAX_ROWS rows,
            // and an array of the whole snapshot made a large product's preview (and an agent's
            // read of it) cost its full size in heap, or fail outright above 2 GiB.
            lake.downloadSnapshotTo(tenantUuid, snapshotId, tmp);
            try (Connection c = DuckDbSession.open();
                 java.sql.Statement st = c.createStatement()) {
                // The collection run/run-oql use. This path once called toString() itself, so a
                // data-product preview handed the browser "42" where the workbench handed it 42 —
                // and the shared ResultTable sorted two identically-shaped payloads differently.
                DuckDbExecutor.QueryResult result = DuckDbExecutor.collect(st,
                        "SELECT * FROM " + SnapshotFormats.readParquet(tmp) + " LIMIT " + limit);
                Map<String, Object> payload = rowsPayload(result, result.rows());
                payload.put("truncated", result.rows().size() >= limit);
                payload.put("elapsedMs", System.currentTimeMillis() - started);
                Map<String, String> data = new LinkedHashMap<>();
                data.put("status", "ok");
                data.put("result", mapper.writeValueAsString(payload));
                return OperatorResult.success(data);
            }
        } finally {
            try { Files.deleteIfExists(tmp); } catch (Exception ignore) { /* best effort */ }
        }
    }

    // ── shared executor: materialise snapshots, run SQL over int_ views ─────────

    /** The raw-SQL path: one engine page, the constraints read here, every dataset at its default access. */
    private Map<String, Object> executeSql(TenantContext tenant, UUID projectId, MappingCatalog cat, String sql,
                                           long offset) throws Exception {
        return executeSql(tenant, projectId, cat, sql, offset, MAX_ROWS, enforcedByClass(tenant, projectId, cat), Map.of());
    }

    /**
     * One page of {@code sql}'s result, starting at {@code offset}.
     *
     * <p>{@code rowCount} is the number of rows <em>in this page</em>. It used to be the row
     * count of the capped query, which for an over-cap result was {@code MAX_ROWS + 1} — so the
     * workbench displayed "1,001 rows" above a table containing 1,000.
     *
     * <p>{@code pageSize} is the caller's own bound, at most {@link #MAX_ROWS}: a data product's reader
     * (an MCP agent asking for 20 rows) passes it through {@code run-oql}'s {@code limit}, and it is
     * applied inside DuckDB exactly as the engine page is, with the same one-row sentinel.
     *
     * <p>{@code enforced} is passed in rather than read here so an OQL caller can hand the
     * <em>same</em> constraint set to {@link OqlPlanner} and to the view bodies. The planner now
     * treats an enforced constraint as a fact about the rows it will read, so the two must be one
     * read: a plan built on a constraint the DDL then does not apply is a wrong answer, not a
     * worse estimate. The raw-SQL path has no planner and uses the overload above.
     */
    private Map<String, Object> executeSql(TenantContext tenant, UUID projectId, MappingCatalog cat, String sql,
                                           long offset, int pageSize,
                                           Map<String, List<String>> enforced,
                                           Map<String, String> accessOverrides)
            throws Exception {
        UUID tenantUuid = EngineErrors.parseTenantId(tenant.value());
        String limitedSql = capRows(sql, offset, pageSize);
        long started;
        long elapsed;
        DuckDbExecutor.QueryResult result;
        try (QueryWorkspace workspace = QueryWorkspace.create()) {
            ResolutionContext ctx = sourceResolver.snapshotResolver(tenant, projectId, tenantUuid, accessOverrides,
                    workspace.dir());
            started = System.currentTimeMillis();
            try (DuckDbExecutor exec = new DuckDbExecutor(cat, ctx.resolver(), enforced)) {
                prepare(exec, cat, ctx, limitedSql, tenantUuid, workspace.dir(), accessOverrides,
                        Duration.ofSeconds(exec.queryTimeoutSeconds()));
                result = exec.run(limitedSql);
            }
            elapsed = System.currentTimeMillis() - started;
        }

        int fetched = result.rows().size();
        boolean hasMore = fetched > pageSize;                    // the sentinel row came back
        List<List<Object>> page = hasMore ? result.rows().subList(0, pageSize) : result.rows();

        Map<String, Object> payload = rowsPayload(result, page);
        payload.put("offset", offset);
        payload.put("pageSize", pageSize);
        payload.put("hasMore", hasMore);
        // Retained under its old name for clients that predate paging; same meaning.
        payload.put("truncated", hasMore);
        payload.put("elapsedMs", elapsed);
        return payload;
    }

    /**
     * The keys a {@code run}/{@code run-oql} page and a {@code preview-parquet} payload share, in
     * one order, so the result table both feed reads them the same way; each adds its own after.
     */
    private static Map<String, Object> rowsPayload(DuckDbExecutor.QueryResult result,
                                                   List<List<Object>> page) {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("headers", result.headers());
        payload.put("headerNames", result.headers().stream().map(Names::localName).toList());
        payload.put("rows", page);
        payload.put("rowCount", page.size());
        return payload;
    }

    /**
     * Configure and prepare an executor its caller opened, in the order every path over the
     * snapshot view stack needs: only the classes {@code sql} names (without it, prepare resolves —
     * and so downloads — every source of every class in the catalog), the filesystem confined to
     * this query's roots, the resolver's secrets and attachments, then the wrapper-output cache.
     * Opening stays with the caller's try-with-resources, so a prepare that fails (a download, a
     * bind error) still closes the connection. {@code ceiling} bounds the binding as the caller's
     * statement is bounded; {@code null} only for the product build.
     */
    private void prepare(DuckDbExecutor exec, MappingCatalog cat, ResolutionContext ctx, String sql,
                         UUID tenantUuid, Path workDir, Map<String, String> accessOverrides,
                         @Nullable Duration ceiling) {
        exec.onlyClassesReferencedBy(sql)
                .withPrepareCeiling(ceiling)
                .withMaxTempDirectorySize(maxTempDirectorySize)
                .withCacheLeases(QueryWorkspace.leasesFor(workDir))
                .restrictFilesystemTo(sourceResolver.queryFileRoots(tenantUuid, workDir))
                .withConnectionSetup(ctx.connectionSetup())
                .withWrapperOutputCache(wrapperOutputCache,
                        SourceResolver.wrapperCacheSpecs(tenantUuid, cat, ctx.snapshots(),
                                accessOverrides))
                .prepare();
    }

    // ── validate-constraint (save-time expression check) ───────────────────────

    /**
     * Validate a denial-constraint expression against a class's global columns without
     * persisting anything. Guards against multi-statement / comment injection (the
     * expression is later spliced into view DDL), then EXPLAINs the predicate over a
     * throwaway in-memory DuckDB view with the {@code int_} view's IRI-named columns, in the
     * very text the view bodies splice ({@link DuckDbExecutor#enforcedPredicate}) — DuckDB
     * reports unknown columns or syntax errors, surfaced verbatim as the failure detail.
     *
     * <p>Called by {@code IntegrationModelService.addConstraint} through the orchestrator,
     * the same way compile/suggest reach their operators (core cannot depend on DuckDB).
     */
    private OperatorResult validateConstraint(TenantContext tenant, UUID projectId, OperatorRequest request) {
        String classIri = request.parameters().getOrDefault("classIri", "").trim();
        String expression = request.parameters().getOrDefault("expression", "").trim();
        String guard = rejectConstraintExpression(expression);
        if (guard != null) {
            return OperatorResult.failure("INVALID_CONSTRAINT", guard);
        }
        MappingCatalog cat = catalogOperator.getCatalog(tenant, projectId);
        MappingCatalog.IntegratedClass ic = cat.classes().get(classIri);
        if (ic == null) {
            // No active schema, or the class is not compiled/promoted yet — its columns are
            // unknown, so we cannot check identifiers. Accept (the injection guard passed);
            // a genuine error would surface when the class is next materialised.
            return OperatorResult.success(Map.of("status", "ok", "validated", "false"));
        }
        try {
            planEnforcedForm(ic, expression);
            return OperatorResult.success(Map.of("status", "ok", "validated", "true"));
        } catch (Exception e) {
            return OperatorResult.failure("INVALID_CONSTRAINT",
                    e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName());
        }
    }

    /**
     * Plans {@code expression} over an empty stand-in for the class's {@code int_} view, in the
     * text and the place enforcement puts it: bracketed, in a view body. Some SQL plans in a query
     * and not in a view (a pivot on values read from the data); checked bare, such a rule passed
     * and then broke every query on its class once enforced. Throws the engine's error.
     */
    static void planEnforcedForm(MappingCatalog.IntegratedClass ic, String expression) throws SQLException {
        List<String> columns = ic.globalColumns().stream().distinct().sorted().toList();
        String cols = columns.isEmpty() ? "NULL AS _dummy"
                : columns.stream()
                        .map(iri -> "NULL AS " + Names.sqlIdentifier(iri))
                        .collect(Collectors.joining(", "));
        try (Connection c = DuckDbSession.open();
             java.sql.Statement st = c.createStatement()) {
            st.execute("CREATE TEMP VIEW _chk AS SELECT " + cols);
            st.execute("CREATE TEMP VIEW _rule AS SELECT * FROM _chk WHERE "
                    + DuckDbExecutor.enforcedPredicate(ic, expression));
            st.execute("EXPLAIN SELECT * FROM _rule");
        }
    }

    // ── constraint-impact (what enforcing would do, counted first) ──────────────

    /**
     * What enforcing {@code expression} on {@code classIri} would do, counted over the class as the
     * ACTIVE schema serves it now (audit J4-F4: a rule enforced "to try it" emptied a class for
     * every user on the next query). Three numbers over {@code int_<class>} with every OTHER
     * enforced rule applied — the rule's own text is left out, so asking about a rule that is
     * already enforced still counts what it filters:
     * <ul>
     *   <li>{@code failing} — rows the rule is FALSE on: they move to the quarantine view;</li>
     *   <li>{@code undecided} — rows the rule is NULL on (a NULL column it reads): the rule
     *       cannot be decided for them, so they move to the quarantine view too;</li>
     *   <li>{@code kept} — the rows the rule is TRUE on.</li>
     * </ul>
     * A class not in the active schema answers {@code status=not-active} and reads nothing: there
     * are no served rows to count. The expression passes {@link #rejectConstraintExpression} before
     * the catalog is read, as {@code validate-constraint} does.
     *
     * <p>"The rule's own" is the stored row {@code constraintId} names when the caller passes one
     * (the enforce confirmation does), else every enforced rule of the class whose text is the
     * same up to spacing and keyword case ({@link #sameRuleText}) — an exact-text match let an
     * enforced {@code year<=2026} filter the rows {@code year <= 2026} was asked about, and the
     * answer read 0 failing (C2 review). With {@code allRows=true} no rule of the class is applied
     * and the counts are over every row its sources emit: that is the enforce re-check's question
     * (does the rule fail on any row), not the confirmation's.
     */
    private OperatorResult constraintImpact(TenantContext tenant, UUID projectId, OperatorRequest request) throws Exception {
        String classIri = request.parameters().getOrDefault("classIri", "").trim();
        String expression = request.parameters().getOrDefault("expression", "").trim();
        String guard = rejectConstraintExpression(expression);
        if (guard != null) {
            return OperatorResult.failure("INVALID_CONSTRAINT", guard);
        }
        if (classIri.isEmpty()) {
            return OperatorResult.failure("MISSING_PARAMETER", "'classIri' is required.");
        }
        MappingCatalog cat = catalogOperator.getCatalog(tenant, projectId);
        MappingCatalog.IntegratedClass ic = cat.classes().get(classIri);
        if (cat.schemaVersionId() == null || ic == null) {
            return OperatorResult.success(Map.of("status", "not-active",
                    "reason", "The class is not in the active schema, so no rows are served to count."));
        }
        String constraintId = request.parameters().getOrDefault("constraintId", "").trim();
        // allRows: count over every row the class's sources emit, no rule of the class applied.
        // The enforce re-check asks this way because the quarantine view evaluates every rule on
        // every row: a cast that fails only on a row another rule sets aside passed a count over
        // the kept rows and then broke q_<class>.
        boolean allRows = "true".equals(request.parameters().get("allRows"));
        Map<String, List<String>> others = enforcedByClass(tenant, projectId, cat,
                c -> c.classIri().equals(classIri) && (allRows || (constraintId.isEmpty()
                        ? sameRuleText(c.expression(), expression)
                        : c.id().toString().equals(constraintId))));
        String predicate = DuckDbExecutor.constraintPredicate(ic, expression);
        String sql = "SELECT count(*) AS total,"
                + " count(*) FILTER (WHERE NOT (" + predicate + ")) AS failing,"
                + " count(*) FILTER (WHERE (" + predicate + ") IS NULL) AS undecided"
                + " FROM " + ViewNames.intView(classIri);
        Map<String, Object> payload = executeSql(tenant, projectId, cat, sql, 0L, MAX_ROWS, others, Map.of());
        @SuppressWarnings("unchecked")
        List<List<Object>> rows = (List<List<Object>>) payload.get("rows");
        List<Object> counts = rows.get(0);
        long total = ((Number) counts.get(0)).longValue();
        long failing = ((Number) counts.get(1)).longValue();
        long undecided = ((Number) counts.get(2)).longValue();
        Map<String, String> data = new LinkedHashMap<>();
        data.put("status", "ok");
        data.put("total", String.valueOf(total));
        data.put("failing", String.valueOf(failing));
        data.put("undecided", String.valueOf(undecided));
        data.put("kept", String.valueOf(total - failing - undecided));
        data.put("schemaVersionId", cat.schemaVersionId());
        return OperatorResult.success(data);
    }

    /**
     * Whether two rule texts are the same rule as written: equal once spacing that separates no
     * two identifier characters is dropped and everything outside quotes is lower-cased. Quoted
     * text ({@code 'Ann'}, {@code "Year"}) is compared exactly, so two rules that differ only in a
     * literal stay different.
     */
    static boolean sameRuleText(String a, String b) {
        return canonicalRuleText(a).equals(canonicalRuleText(b));
    }

    private static String canonicalRuleText(String expression) {
        String in = expression.trim();
        StringBuilder out = new StringBuilder(in.length());
        char quote = 0;
        for (int i = 0; i < in.length(); i++) {
            char ch = in.charAt(i);
            if (quote != 0) {
                out.append(ch);
                if (ch == quote) quote = 0;
                continue;
            }
            if (ch == '\'' || ch == '"') {
                quote = ch;
                out.append(ch);
                continue;
            }
            if (Character.isWhitespace(ch)) {
                int next = i;
                while (next < in.length() && Character.isWhitespace(in.charAt(next))) next++;
                // A space survives only between two identifier characters: `a and b`, not `a <= b`.
                if (next < in.length() && out.length() > 0
                        && isIdentifierChar(out.charAt(out.length() - 1)) && isIdentifierChar(in.charAt(next))) {
                    out.append(' ');
                }
                i = next - 1;
                continue;
            }
            out.append(Character.toLowerCase(ch));
        }
        return out.toString();
    }

    private static boolean isIdentifierChar(char ch) {
        return Character.isLetterOrDigit(ch) || ch == '_';
    }

    /**
     * Bound the result set inside DuckDB, so the engine stops early instead of materialising
     * everything and being trimmed afterwards.
     *
     * <p>This used to append {@code " LIMIT " + (MAX_ROWS + 1)} unless the statement already
     * {@code contains(" limit ")}. Textual append onto a statement the user typed is wrong three
     * ways, all reproducible against DuckDB:
     * <ul>
     *   <li><b>A trailing semicolon breaks the query outright.</b> The read-only guard strips one
     *       for its own check but hands the statement on unchanged, so
     *       {@code SELECT * FROM int_Paper;} became {@code SELECT … ; LIMIT 1001} — a parser
     *       error, on the single most habitual thing a user can type.</li>
     *   <li><b>The substring test matches string literals.</b>
     *       {@code WHERE title = 'no limit here'} looked like it already carried a LIMIT, so none
     *       was pushed and the whole result set came back to be trimmed in Java.</li>
     *   <li><b>A trailing {@code --} comment swallows the appended clause,</b> same effect.</li>
     * </ul>
     *
     * <p>Wrapping instead of appending is immune to all three: the user's statement becomes a
     * subquery, so its literals, comments and its own LIMIT stay inside it and the cap applies to
     * whatever it produces. The newline before the closing paren is what stops a trailing comment
     * from commenting the paren out.
     *
     * <p>One visible difference: a statement projecting the same column name twice now gets
     * DuckDB's de-duplicated labels ({@code name}, {@code name_1}), because a subquery may not
     * have duplicate output names.
     */
    static String capRows(String sql) {
        return capRows(sql, 0);
    }

    /**
     * As above, starting at {@code offset} — one page of the result.
     *
     * <p>Paging lives here rather than in OQL because the wrap already exists and is the only
     * place that can bound a hand-written statement too. The user's own {@code LIMIT} stays inside
     * the subquery and still applies; this pages over whatever it produces.
     */
    static String capRows(String sql, long offset) {
        return capRows(sql, offset, MAX_ROWS);
    }

    /** As above, with a page smaller than the engine's — a data product read's own {@code limit}. */
    static String capRows(String sql, long offset, int pageSize) {
        String stripped = sql.strip();
        while (stripped.endsWith(";")) {
            stripped = stripped.substring(0, stripped.length() - 1).strip();
        }
        // pageSize + 1: the extra row is how the caller learns another page exists without
        // counting the whole result.
        String limit = " LIMIT " + (pageSize + 1);
        return "SELECT * FROM (\n" + stripped + "\n) AS _aran_capped"
                + limit + (offset > 0 ? " OFFSET " + offset : "");
    }

    /**
     * The optional {@code limit} parameter: absent means the engine page ({@link #MAX_ROWS}); a
     * value is clamped to 1..MAX_ROWS, like {@code preview-parquet}'s; a non-number is refused.
     */
    private static int parsePageSize(OperatorRequest request) {
        String raw = request.parameters().getOrDefault("limit", "").trim();
        if (raw.isEmpty()) {
            return MAX_ROWS;
        }
        // A NumberFormatException propagates: runOql answers it as INVALID_LIMIT, before planning.
        return Math.max(1, Math.min(Integer.parseInt(raw), MAX_ROWS));
    }

    /** Parses the {@code offset} parameter, rejecting anything that is not a whole page start. */
    private static long parseOffset(OperatorRequest request) {
        String raw = request.parameters().getOrDefault("offset", "0").trim();
        if (raw.isEmpty()) {
            return 0L;
        }
        long offset;
        try {
            offset = Long.parseLong(raw);
        } catch (NumberFormatException e) {
            throw new IllegalArgumentException("offset must be a non-negative integer: " + raw);
        }
        if (offset < 0) {
            throw new IllegalArgumentException("offset must be a non-negative integer: " + raw);
        }
        return offset;
    }

    /**
     * Screen a constraint expression before the catalog is read: {@code validate-constraint} and
     * {@code constraint-impact} both start here. The screen and why it exists are
     * {@link WrapperSqlValidator#rejectUnsafeConstraintExpression}'s, one copy for every caller.
     *
     * <p>Returns {@code null} when the expression is acceptable, otherwise the reason.
     */
    // Package-private, like rejectIfNotReadOnly and for the same reason: this is a security
    // boundary and its attack strings must be exercisable without a live catalog.
    static @Nullable String rejectConstraintExpression(String expression) {
        return WrapperSqlValidator.rejectUnsafeConstraintExpression(expression);
    }

    /** The {@code oql} parameter, trimmed — what every OQL operation parses. */
    private static String oqlParam(OperatorRequest request) {
        return request.parameters().getOrDefault("oql", "").trim();
    }

    private static OperatorResult emptyOql() {
        return OperatorResult.failure("INVALID_OQL", "OQL query is empty.");
    }

    /**
     * The refusal of every operation that reads the active schema when none is promoted. The web
     * client matches this code and the start of the message, so neither is reworded.
     */
    private static OperatorResult noSchema() {
        return OperatorResult.failure("NO_SCHEMA",
                "No active global schema — promote an integrated schema version first.");
    }

    /**
     * The {@code INVALID_OQL} failure for a query the parser or planner refused: the exception's
     * message verbatim — the docs' error table and the e2e suite quote those, byte for byte — plus
     * W-B2's structured detail in {@code data}, so a client can put a caret on the error and offer
     * what would have resolved instead of scraping the sentence:
     *
     * <ul>
     *   <li>{@code stage} — {@code parse}, {@code lower} or {@code plan}: which half refused.</li>
     *   <li>{@code position}, {@code line}, {@code column} — a parse error's location. The offset
     *       counts in the {@code oql} parameter <em>as sent</em>; {@code line} and {@code column}
     *       are 1-based. The parser itself reads the trimmed text, so its message's "at position n"
     *       counts from the first non-blank character and differs from {@code position} by the
     *       leading blank the client sent — which is exactly why the field exists.</li>
     *   <li>{@code token} — a refusal's offending name or literal: the parser's text for it, so a
     *       quoted identifier arrives without its quotes and a string literal keeps its own.</li>
     *   <li>{@code alternatives} — a JSON array of the names that would have resolved.</li>
     *   <li>{@code hint}, {@code sqlMode} — a parse refusal that is a known SQL habit: what OQL
     *       writes instead ({@link OqlHabits}), and {@code "true"} when only SQL mode has a form
     *       for it. The hint also ends {@code errorMessage}, so every door that shows the message
     *       (JDBC, the export, a product's banner) carries it with no code of its own.</li>
     * </ul>
     */
    private OperatorResult invalidOql(OperatorRequest request, RuntimeException e) {
        Map<String, String> detail = new LinkedHashMap<>();
        if (e instanceof OqlParser.OqlParseException parse) {
            detail.put("stage", "parse");
            OqlHabits.of(parse).ifPresent(hint -> {
                detail.put("hint", hint.sentence());
                detail.put("sqlMode", String.valueOf(hint.sqlMode()));
            });
            Integer position = parse.position();
            if (position != null) {
                String sent = request.parameters().getOrDefault("oql", "");
                int at = Math.min(leadingBlank(sent) + position, sent.length());
                int lineStart = sent.lastIndexOf('\n', at - 1) + 1;
                long line = 1 + sent.substring(0, at).chars().filter(c -> c == '\n').count();
                detail.put("position", String.valueOf(at));
                detail.put("line", String.valueOf(line));
                detail.put("column", String.valueOf(at - lineStart + 1));
            }
        } else if (e instanceof OqlPlanner.OqlPlanException plan) {
            detail.put("stage", plan.stage());
            if (plan.token() != null) {
                detail.put("token", plan.token());
            }
            if (!plan.alternatives().isEmpty()) {
                try {
                    detail.put("alternatives", mapper.writeValueAsString(plan.alternatives()));
                } catch (com.fasterxml.jackson.core.JsonProcessingException ignored) {
                    // A list of strings always serialises; were it ever not to, the message still
                    // names the alternatives, so the detail is dropped rather than the failure.
                }
            }
        }
        return OperatorResult.failure("INVALID_OQL", OqlHabits.messageOf(e), detail);
    }

    /** How many characters {@link String#trim()} strips from the front of {@code s}. */
    private static int leadingBlank(String s) {
        int i = 0;
        while (i < s.length() && s.charAt(i) <= ' ') {
            i++;
        }
        return i;
    }

    /**
     * Enforced constraints that apply to the active catalog, keyed by integrated-class IRI.
     * v1 tenant-global rule: every enforced constraint the tenant owns whose {@code classIri}
     * names a class in the active catalog is applied — the active schema is tenant-global and
     * the query engine has no project in scope (see
     * {@link IntegrationModelRepository#findEnforcedConstraints}).
     */
    private Map<String, List<String>> enforcedByClass(TenantContext tenant, UUID projectId, MappingCatalog cat) {
        return enforcedByClass(tenant, projectId, cat, c -> false);
    }

    /** As above, leaving out every constraint {@code exclude} accepts — constraint-impact's "the rule's own". */
    private Map<String, List<String>> enforcedByClass(TenantContext tenant, UUID projectId, MappingCatalog cat,
                                                     Predicate<ModelConstraint> exclude) {
        Set<String> known = cat.classes().keySet();
        Map<String, List<String>> out = new LinkedHashMap<>();
        for (ModelConstraint c : modelRepository.findEnforcedConstraints(tenant, projectId)) {
            if (known.contains(c.classIri()) && !exclude.test(c)) {
                out.computeIfAbsent(c.classIri(), k -> new ArrayList<>()).add(c.expression());
            }
        }
        return out;
    }

    /**
     * Read-only guard for raw SQL submitted to the {@code run} operation.
     *
     * <p>The ephemeral in-memory DuckDB connection means a <em>write</em> cannot persist, but
     * that was never the threat: the threat is <em>reads</em>, and reads are returned to the
     * caller in the response body. Restricting the statement to SELECT/WITH is therefore not
     * sufficient on its own — {@code SELECT * FROM read_csv_auto('/etc/passwd')} and
     * {@code SELECT * FROM postgres_scan(...)} are both perfectly read-only and both exfiltrate
     * data the caller must not see (the latter reads every tenant's rows out of Aran's own
     * database). So the statement shape check below is paired with the same construct screen the
     * wrapper validator applies.
     *
     * <p>The screen has to look at <em>position</em> and not only at names, because the shortest
     * way to read a file names nothing at all: DuckDB's replacement scan makes
     * {@code SELECT * FROM '/etc/passwd.csv'} a {@code read_csv}. See
     * {@link WrapperSqlValidator#findForbiddenConstruct}.
     *
     * <p>Returns {@code null} when the statement is acceptable, otherwise the reason.
     */
    // Package-private rather than private so QueryEngineSqlGuardTest can exercise the
    // attack strings directly. This is a security boundary; it should not be reachable
    // only through a full operator invocation that needs a live catalog.
    static @Nullable String rejectIfNotReadOnly(String sql) {
        if (sql.isBlank()) return "SQL is empty.";
        String stripped = sql.endsWith(";") ? sql.substring(0, sql.length() - 1) : sql;
        if (stripped.contains(";")) return "Only a single statement is allowed.";
        String lower = stripped.toLowerCase(Locale.ROOT).stripLeading();
        if (!(lower.startsWith("select") || lower.startsWith("with"))) {
            return "Only read-only SELECT/WITH queries are allowed.";
        }
        String forbidden = WrapperSqlValidator.findForbiddenConstruct(stripped);
        if (forbidden != null) {
            return "Forbidden construct — " + forbidden
                    + ". Queries may only read the integrated views.";
        }
        return null;
    }
}
