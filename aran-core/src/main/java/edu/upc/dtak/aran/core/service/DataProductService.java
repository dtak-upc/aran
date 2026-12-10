package edu.upc.dtak.aran.core.service;

import edu.upc.dtak.aran.core.domain.BuildProvenance;
import edu.upc.dtak.aran.core.domain.DataProduct;
import edu.upc.dtak.aran.core.domain.DataProductRepository;
import edu.upc.dtak.aran.core.domain.DataProductStatus;
import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.LakeClient;
import edu.upc.dtak.aran.core.domain.ProductAccessMode;
import edu.upc.dtak.aran.core.domain.ProductCatalog;
import edu.upc.dtak.aran.core.domain.ProductColumn;
import edu.upc.dtak.aran.core.domain.UsageKind;
import edu.upc.dtak.aran.core.domain.cube.CubeRepository;
import edu.upc.dtak.aran.core.domain.worksheet.Worksheet;
import edu.upc.dtak.aran.core.domain.worksheet.WorksheetRepository;
import edu.upc.dtak.aran.core.licensing.LicenseService;
import edu.upc.dtak.aran.core.operator.OperatorOrchestrator;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

/**
 * Lifecycle of data products (M8): create-with-validation, materialize-as-a-job,
 * stale-marking on schema promotion, and preview. A MATERIALIZED product previews its
 * snapshot; a VIRTUAL one (Phase 5) has none, so {@link #create} reaches its servable state by
 * planning the OQL instead of materializing, and {@link #preview} runs that OQL instead of
 * reading a file — see each method's own javadoc for the access-mode split.
 *
 * <p>Everything DuckDB-shaped runs inside the query-engine operator (core cannot
 * depend on DuckDB), reached through {@link OperatorOrchestrator} exactly the way
 * {@link IntegrationModelService} drives {@code compile}: {@code materialize-oql}
 * executes the product's OQL with the row cap disabled and COPYs the result to a
 * temp parquet; {@code preview-parquet} reads the first rows of a lake snapshot;
 * {@code rewrite-oql} plans an OQL query to SQL (and, since Phase 5, to a column shape)
 * without executing anything; {@code run-oql} plans and executes.
 * This service owns the lake upload (the {@link LakeClient} port is core-visible)
 * and the product row's state transitions.
 *
 * <p>A product over a federated dataset materializes from the <em>live</em> source
 * (no snapshot exists for it); this is stated in the product UI copy.
 */
@Service
@NullMarked
public class DataProductService {

    private static final Logger log = LoggerFactory.getLogger(DataProductService.class);

    /**
     * The {@code materialize-oql} parameter a product build sets. A build is a tracked background
     * job, legitimately long-running, so the engine runs its {@code COPY} without the ceiling it
     * puts on an export or a JDBC read; every other caller gets the ceiling by default.
     */
    public static final String PRODUCT_BUILD = "productBuild";

    private final DataProductRepository repository;
    private final GraphStore graphStore;
    private final OperatorOrchestrator orchestrator;
    private final JobService jobService;
    private final LakeClient lake;
    private final UsageService usage;
    private final LicenseService licenses;
    private final CubeRepository cubes;
    private final WorksheetRepository worksheets;

    public DataProductService(DataProductRepository repository,
                              GraphStore graphStore,
                              OperatorOrchestrator orchestrator,
                              JobService jobService,
                              LakeClient lake,
                              UsageService usage,
                              LicenseService licenses,
                              CubeRepository cubes,
                              WorksheetRepository worksheets) {
        this.repository = repository;
        this.graphStore = graphStore;
        this.orchestrator = orchestrator;
        this.jobService = jobService;
        this.lake = lake;
        this.usage = usage;
        this.licenses = licenses;
        this.cubes = cubes;
        this.worksheets = worksheets;
    }

    /** A project's products, newest first. */
    public List<DataProduct> list(TenantContext tenant, UUID projectId) {
        return repository.findByProject(tenant, projectId);
    }

    /**
     * The tenant's products across every project — for a listing that filters by the caller's
     * readable projects itself.
     */
    public List<DataProduct> listAll(TenantContext tenant) {
        return repository.findAll(tenant);
    }

    /**
     * A project's products as they are served, named over that project's registry — the one
     * derivation the query engine, the JDBC tree, the Iceberg catalog, the product pages and cube
     * naming share, so a name one of them shows is the name the others serve. Per project because
     * the engine serves one project's products per statement: a collision suffix forced by another
     * project's product would name a table nothing serves.
     */
    public ProductCatalog catalog(TenantContext tenant, UUID projectId) {
        return ProductCatalog.of(list(tenant, projectId));
    }

    /** @throws ResourceNotFoundException when the product does not exist (or is not visible) */
    public DataProduct get(TenantContext tenant, UUID productId) {
        return repository.findById(tenant, productId)
                .orElseThrow(() -> new ResourceNotFoundException("Data product not found: " + productId));
    }

    /**
     * The product, when it belongs to {@code projectId}.
     *
     * <p>A product's URL names a project and a product id, and visibility is checked on the
     * project (S2-1). That check is only worth something if the product is then required to be
     * one of that project's — otherwise a project the caller can see is a door to every product
     * in the tenant by id. Not found rather than forbidden, for the same reason the project gate
     * answers that way.
     */
    public DataProduct get(TenantContext tenant, UUID projectId, UUID productId) {
        DataProduct product = get(tenant, productId);
        if (!product.projectId().equals(projectId)) {
            throw new ResourceNotFoundException("Data product not found: " + productId);
        }
        return product;
    }

    /**
     * Create a MATERIALIZED product (the pre-Phase-5 signature): delegates to the
     * {@link ProductAccessMode}-taking overload below, unchanged behavior for every existing
     * caller.
     *
     * @throws IllegalArgumentException when the OQL does not parse/plan, or when the
     *                                  tenant has no ACTIVE schema version to pin
     */
    public DataProduct create(TenantContext tenant, UUID projectId, String name,
                              @Nullable String description, String oql, @Nullable UUID actor) {
        return create(tenant, projectId, name, description, oql, actor,
                ProductAccessMode.MATERIALIZED);
    }

    /**
     * Create a product: validate the OQL through the query engine's {@code rewrite-oql}
     * (parse + plan, no execution) and pin the tenant's current ACTIVE schema version.
     *
     * <p>MATERIALIZED (unchanged): lands DRAFT, never touching the lake until
     * {@link #materialize}. VIRTUAL (Phase 5): {@code rewrite-oql}'s own planning already
     * produced the row shape — {@code rewrite-oql}'s {@code columns} entry, the same derivation
     * {@code ProductColumns} performs off the optimizer's row type — so there is nothing left
     * to run; the product is recorded {@link DataProduct#virtualReady servable} immediately,
     * with {@code snapshotId} staying {@code null}. Either way this method never calls the lake
     * or {@code materialize-oql} — that is the whole point of a VIRTUAL product, and it is also
     * simply not needed for MATERIALIZED, which has always deferred materializing to its own
     * explicit step.
     *
     * @throws IllegalArgumentException when the OQL does not parse/plan, or when the
     *                                  tenant has no ACTIVE schema version to pin
     * @throws ConflictException        when the project already has a product with this name
     */
    public DataProduct create(TenantContext tenant, UUID projectId, String name,
                              @Nullable String description, String oql, @Nullable UUID actor,
                              ProductAccessMode accessMode) {
        return create(tenant, projectId, name, description, oql, actor, accessMode, null, null);
    }

    /**
     * As above, recording where the query came from (W-B10): the saved worksheet and its tab. The
     * origin is written here, at creation, and never again — there is no update path (D12).
     *
     * <p>It is checked, not trusted, because the products screen links to it: the worksheet must
     * exist in this tenant and belong to the product's own project (a product's readers must not
     * be shown a worksheet of a project they may not see), and a tab, when named, must be in the
     * worksheet as last saved — no foreign key can reach inside its tabs document.
     *
     * @throws ProductOriginException   when the origin is not one of this project's saved
     *                                  worksheets and tabs (a 400 carrying {@code ORIGIN_NOT_SAVED},
     *                                  so a client can create the product without it)
     * @throws IllegalArgumentException when a tab is named without a worksheet
     */
    public DataProduct create(TenantContext tenant, UUID projectId, String name,
                              @Nullable String description, String oql, @Nullable UUID actor,
                              ProductAccessMode accessMode, @Nullable UUID originWorksheetId,
                              @Nullable String originTabId) {
        requireOrigin(tenant, projectId, originWorksheetId, originTabId);
        // Before planning, which is the slow part: a create retried after the browser gave up
        // waiting finds its own first attempt here and says so as a 409 (J6-F6), instead of
        // re-planning and then failing V18's unique key as a generic 500. The key stays the
        // backstop for a true race, and that too answers 409.
        String trimmedName = name.trim();
        boolean nameTaken = repository.findByProject(tenant, projectId).stream()
                .anyMatch(existing -> existing.name().equals(trimmedName));
        if (nameTaken) {
            throw new ConflictException(ConflictException.NAME_TAKEN,
                    "A data product named '" + trimmedName + "' already exists in this project. "
                            + "If an earlier save timed out, it may be that one — check the list "
                            + "before choosing another name.");
        }

        OperatorRequest validate = new OperatorRequest(
                tenant.value(), actor, "rewrite-oql", Map.of("oql", oql, "projectId", projectId.toString()));
        OperatorResult result = orchestrator.execute("query-engine", validate);
        if (!result.success()) {
            throw new IllegalArgumentException("Invalid OQL: "
                    + result.errorMessageOr(result.errorCode()));
        }

        GraphVersion current = graphStore.currentVersion(tenant, projectId);
        if (current == null) {
            throw new IllegalArgumentException(
                    "No schema version to pin — promote an integrated schema first.");
        }
        if (!"ACTIVE".equals(current.status())) {
            throw new IllegalArgumentException(
                    "The current schema version is " + current.status()
                            + "; a data product pins an ACTIVE version — promote it first.");
        }

        DataProduct product = DataProduct.draft(
                UUID.randomUUID(), tenant.uuid(), projectId,
                name.trim(), description, oql, current.id(), actor, Instant.now(), accessMode);
        if (originWorksheetId != null) {
            product = product.withOrigin(originWorksheetId, originTabId);
        }
        if (accessMode == ProductAccessMode.VIRTUAL) {
            product = product.virtualReady(result.data().get("columns"));
        }
        return repository.save(tenant, product);
    }

    private void requireOrigin(TenantContext tenant, UUID projectId, @Nullable UUID worksheetId,
                               @Nullable String tabId) {
        if (worksheetId == null) {
            if (tabId != null) {
                throw new IllegalArgumentException(
                        "A product records a tab only beside the saved worksheet it belongs to.");
            }
            return;
        }
        Worksheet origin = worksheets.findById(tenant, worksheetId)
                .filter(w -> w.projectId().equals(projectId))
                .orElseThrow(() -> new ProductOriginException(
                        "The worksheet named as this product's origin is not a saved worksheet of this "
                                + "project. Save the worksheet to this project first, or create the "
                                + "product without its origin."));
        if (tabId != null && !origin.hasTab(tabId)) {
            throw new ProductOriginException("The tab named as this product's origin is not in '"
                    + origin.title() + "' as last saved. Save the worksheet first, then create the product.");
        }
    }

    /**
     * Materialize the product's OQL to a parquet snapshot in the lake, as a job
     * ({@code jobType="product:materialize"}). Re-materializing always runs the OQL
     * against the tenant's current ACTIVE schema (the {@code materialize-oql}
     * operation reads {@code catalogOperator.getCatalog(tenant)}, never
     * {@code product.schemaVersionId()}) — the pin is not consulted at execution
     * time. {@code schemaVersionId} only records which version the OQL was written
     * for, so {@link #markStaleForVersionChange} can flag the product STALE once the
     * active schema moves past it; re-pinning is creating a new product, v1.
     *
     * @throws IllegalArgumentException when the product is VIRTUAL — it is already servable
     *                                   (reached READY at create, Phase 5) and has no
     *                                   materialize step to run. Checked first, before any state
     *                                   change or lake I/O: {@link #runMaterialization} ends by
     *                                   calling {@link DataProduct#materialized}, which the
     *                                   compact constructor now rejects for a VIRTUAL product
     *                                   (it would carry a non-null snapshotId) — without this
     *                                   guard that exception would surface as a corrupted
     *                                   FAILED product plus an orphaned lake upload, not a clean
     *                                   rejection of the request that should never have run.
     */
    public UUID materialize(TenantContext tenant, UUID productId, @Nullable UUID actor) {
        DataProduct product = get(tenant, productId);
        if (product.accessMode() == ProductAccessMode.VIRTUAL) {
            throw new IllegalArgumentException(
                    "A VIRTUAL product has no materialize step — it is already servable.");
        }
        // Checked here rather than inside the job, so an over-quota tenant is told at the click
        // instead of watching a job start and fail. The size is unknown until the query runs, so
        // this asks only whether the tenant is already over.
        licenses.requireWithinStorageLimit(tenant.uuid(), 0);
        return jobService.submit(
                tenant, product.projectId(), "product:materialize",
                Map.of("productId", productId.toString()), actor,
                progress -> runMaterialization(tenant, productId, actor, progress),
                // A build stuck past the deadline never reaches its own catch below, and its
                // product would read MATERIALIZING until a restart.
                () -> failBuildIfStillMaterializing(tenant, productId)).id();
    }

    /**
     * The deadline's cleanup: only a product still MATERIALIZING is failed. A build that saved
     * its product READY just before the sweep's write won the job row has published fresh rows,
     * and a Failed label over them would send the person to rebuild for nothing.
     */
    private void failBuildIfStillMaterializing(TenantContext tenant, UUID productId) {
        repository.findById(tenant, productId)
                .filter(p -> p.status() == DataProductStatus.MATERIALIZING)
                .ifPresent(p -> repository.save(tenant, p.failed(
                        "The build ran past the job time limit and was stopped. Refresh to run it again.")));
    }

    /** What a failed build does to its product: FAILED with the reason, its last snapshot kept. */
    private void failBuild(TenantContext tenant, UUID productId, String reason) {
        repository.save(tenant, get(tenant, productId).failed(reason));
    }

    private Map<String, String> runMaterialization(TenantContext tenant, UUID productId,
                                                   @Nullable UUID actor,
                                                   edu.upc.dtak.aran.core.operator.ProgressReporter progress)
            throws Exception {
        DataProduct product = get(tenant, productId);
        repository.save(tenant, product.withStatus(DataProductStatus.MATERIALIZING));
        long started = System.currentTimeMillis();
        try {
            progress.stage("executing query");
            OperatorRequest request = new OperatorRequest(
                    tenant.value(), actor, "materialize-oql",
                    Map.of("oql", product.oql(), PRODUCT_BUILD, "true",
                            "projectId", product.projectId().toString()));
            OperatorResult result = orchestrator.execute("query-engine", request);
            if (!result.success()) {
                throw new JobFailureException(
                        result.errorCodeOr("MATERIALIZE_FAILED"),
                        result.errorMessageOr("materialization failed"));
            }
            Path parquet = Path.of(result.data().get("parquetPath"));
            long rowCount = Long.parseLong(result.data().get("rowCount"));
            // The result's own columns, as the engine described them. Recorded on the product so
            // the JDBC `products` schema can answer getColumns() from the registry instead of
            // downloading every snapshot to look at its header.
            String outputSchema = result.data().get("columns");
            // The version the engine actually planned against (UI-OD12): a refresh runs under
            // whatever is ACTIVE, never under schemaVersionId, so this — not the definition-time
            // pin — is what the rows mean. Read off the engine's own catalog, not re-read here,
            // so a promote landing mid-build cannot make the record disagree with the rows.
            UUID builtAgainst = parseUuidOrNull(result.data().get("schemaVersionId"));
            // What this build read — live or which lake copy, and whether the planner ran out of
            // budget (UI Tier D6, J6-F16). Recorded now because placement is decided per query and
            // the copies move on: it cannot be reconstructed from a later read. An engine that
            // reports none (its own lookup is fail-open) gets an explicit "unavailable" marker, never
            // null: a null would leave the PREVIOUS build's account in place over rows it did not
            // read, and a page would word it as "built before builds recorded this" (UD2.B2).
            String provenance = blankToNull(result.data().get("buildProvenance"));
            if (provenance == null) {
                provenance = BuildProvenance.unavailableDocument(
                        "the query engine reported no account of what this build read");
            }

            String snapshotId;
            long byteCount;
            try {
                // A build that comes back after its job was ended must not publish a snapshot.
                progress.requireLive();
                progress.stage("uploading snapshot");
                // Streamed from disk: a product larger than the free heap, or than the 2 GiB a
                // byte array can hold, failed here when the file was read into memory first.
                byteCount = Files.size(parquet);
                snapshotId = LakeUploads.upload(lake, tenant.uuid(), productId, parquet,
                        LakeUploads.PARQUET_CONTENT_TYPE);
            } finally {
                try { Files.deleteIfExists(parquet); } catch (Exception ignore) { /* best effort */ }
            }

            // Recorded on success only, and after the upload, so `bytes` is the size actually
            // moved into the lake rather than the size we hoped to write. `actor` is null for a
            // scheduled refresh — that is the unattributed row on the admin screen, not a gap.
            // On the product's own row too (V49), so its page lists its builds beside its reads.
            usage.recordForProduct(tenant.uuid(), actor, UsageKind.MATERIALIZE, productId,
                    System.currentTimeMillis() - started, rowCount, byteCount);

            progress.requireLive();
            DataProduct ready = get(tenant, productId)
                    .materialized(snapshotId, rowCount, outputSchema, Instant.now(), builtAgainst, provenance);
            repository.save(tenant, ready);
            progress.stage("done");
            // The build's account is in the job's own result too, so whoever watches the job (and
            // the jobs list) sees what it read without opening the product.
            Map<String, String> done = new java.util.LinkedHashMap<>();
            done.put("snapshotId", snapshotId);
            done.put("rowCount", Long.toString(rowCount));
            done.put("buildProvenance", provenance);
            return done;
        } catch (Exception e) {
            String error = e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName();
            failBuild(tenant, productId, error);
            throw e;
        }
    }

    /**
     * Flip every READY MATERIALIZED product not pinned to the new ACTIVE version to STALE.
     * Called from both places a new ACTIVE version appears: promote
     * ({@code SourceGraphController.promoteDraft}) and rollback
     * ({@link SchemaVersionService#rollback}, which promotes internally). STALE is
     * information, not breakage — the product keeps serving its pinned snapshot.
     *
     * <p>A VIRTUAL product is skipped outright (Phase 5, ruling R1): it has no pinned snapshot
     * to go stale against — it reads whatever schema is ACTIVE at each read, so a version change
     * is exactly the freshness a virtual product promises, not a staleness event.
     */
    public void markStaleForVersionChange(TenantContext tenant, UUID projectId) {
        GraphVersion current = graphStore.currentVersion(tenant, projectId);
        if (current == null) {
            return;
        }
        // The project's products only: another project's products read another live schema,
        // which this promote did not move.
        for (DataProduct product : repository.findByProject(tenant, projectId)) {
            if (turnsStaleWhenActive(product, current.id())) {
                repository.save(tenant, product.withStatus(DataProductStatus.STALE));
                log.info("Data product {} marked STALE (pinned {}, active now {})",
                        product.id(), product.schemaVersionId(), current.id());
            }
        }
        recheckVirtualProducts(tenant, projectId, current);
    }

    /**
     * Whether {@link #markStaleForVersionChange} turns this product STALE once {@code versionId} is
     * ACTIVE; the promote impact reads the same rule, so the dialog's count is what the promote does.
     */
    static boolean turnsStaleWhenActive(DataProduct product, UUID versionId) {
        return product.status() == DataProductStatus.READY
                && product.accessMode() != ProductAccessMode.VIRTUAL
                && !product.schemaVersionId().equals(versionId);
    }

    /** What a VIRTUAL product that no longer resolves carries as its error (J6-F12). */
    static final String NO_LONGER_PLANS = "Its query no longer resolves against the active schema v";

    /**
     * Re-check every VIRTUAL product against the version just promoted (UI Tier C1, audit J6-F12):
     * a virtual product re-plans at every read, so one whose OQL names a class or property the new
     * version dropped fails every read from now on — and used to keep saying READY. Each one whose
     * query no longer resolves turns FAILED with the engine's own reason; one this check failed
     * before and that resolves again returns to READY.
     *
     * <p>One {@code oql-references} call for all of them: lowering against the new catalog, never
     * Volcano and never DuckDB (P1), so a promote with many products does not pay a plan each. It
     * checks names and shape — what changes when a schema does — not that a read will run (a source
     * can be offline); a failure to ask is logged and never fails the promote that triggered it.
     *
     * <p>A product that resolves also takes the row shape it resolves to as its {@code
     * output_schema} when that differs from the recorded one (D8): a read runs against the ACTIVE
     * version, so the columns the JDBC {@code products} tree lists — recorded once, at definition —
     * would otherwise go on naming what a read no longer returns (a renamed star column, a widened
     * type, a property the version added under {@code Class.*}). An answer without a row shape
     * leaves the recorded one alone.
     */
    private void recheckVirtualProducts(TenantContext tenant, UUID projectId, GraphVersion current) {
        List<DataProduct> virtual = new java.util.ArrayList<>(repository.findByStatus(tenant, DataProductStatus.READY));
        virtual.addAll(repository.findByStatus(tenant, DataProductStatus.FAILED));
        virtual.removeIf(p -> p.accessMode() != ProductAccessMode.VIRTUAL || !p.projectId().equals(projectId));
        if (virtual.isEmpty()) {
            return;
        }
        try {
            String oqls = new com.fasterxml.jackson.databind.ObjectMapper()
                    .writeValueAsString(virtual.stream().map(DataProduct::oql).toList());
            OperatorResult result = orchestrator.execute("query-engine", new OperatorRequest(
                    tenant.value(), null, "oql-references",
                    Map.of("oqls", oqls, "projectId", projectId.toString())));
            if (!result.success()) {
                log.warn("VIRTUAL products not re-checked after promote of v{}: {}", current.versionNumber(),
                        result.errorMessage());
                return;
            }
            com.fasterxml.jackson.databind.JsonNode refs = new com.fasterxml.jackson.databind.ObjectMapper()
                    .readTree(result.data().getOrDefault("references", "[]"));
            for (int i = 0; i < virtual.size(); i++) {
                DataProduct product = virtual.get(i);
                com.fasterxml.jackson.databind.JsonNode ref = refs.path(i);
                boolean resolves = "ok".equals(ref.path("status").asText());
                if (!resolves && product.status() == DataProductStatus.READY) {
                    repository.save(tenant, product.failed(NO_LONGER_PLANS + current.versionNumber() + ": "
                            + ref.path("message").asText("the query does not resolve")));
                    log.info("VIRTUAL data product {} no longer resolves against v{}", product.id(),
                            current.versionNumber());
                } else if (resolves && product.status() == DataProductStatus.FAILED
                        && product.lastError() != null && product.lastError().startsWith(NO_LONGER_PLANS)) {
                    repository.save(tenant, product.virtualReady(columnsNow(product, ref)));
                } else if (resolves && product.status() == DataProductStatus.READY) {
                    String now = columnsNow(product, ref);
                    if (!java.util.Objects.equals(now, product.outputSchema())) {
                        repository.save(tenant, product.virtualReady(now));
                        log.info("VIRTUAL data product {} re-records its columns under v{}", product.id(),
                                current.versionNumber());
                    }
                }
            }
        } catch (Exception e) {
            log.warn("VIRTUAL products not re-checked after promote of v{}", current.versionNumber(), e);
        }
    }

    /**
     * The {@code output_schema} a resolving VIRTUAL product should carry after a re-check: the row
     * shape {@code oql-references} reported for it, or the recorded one when the answer has none
     * or names the same columns (compared as columns, so key order in the JSON is not a change).
     */
    private static @Nullable String columnsNow(DataProduct product, com.fasterxml.jackson.databind.JsonNode ref) {
        com.fasterxml.jackson.databind.JsonNode columns = ref.path("columns");
        if (!columns.isArray() || columns.isEmpty()) {
            return product.outputSchema();
        }
        List<ProductColumn> now = ProductColumn.fromJson(columns.toString());
        if (now.isEmpty() || now.equals(ProductColumn.fromJson(product.outputSchema()))) {
            return product.outputSchema();
        }
        return ProductColumn.toJson(now);
    }

    /**
     * A column the lowering named after its FROM-path alias: {@code t0_title}, {@code t1_full_name}.
     * What a star across a join was called before D8 (audit J5-F10); never again, since a star's
     * columns are class-qualified.
     */
    private static final java.util.regex.Pattern LOWERING_ALIAS_COLUMN = java.util.regex.Pattern.compile("^t\\d+_.+");

    /**
     * A grouped query. Its result once ignored its SELECT list — the group keys first, each under
     * its full property IRI — and now follows it, so a product recorded then names columns its
     * reads no longer return. Only a prefilter for {@link #recordedBeforeARename}: a false match
     * costs one lowering.
     */
    private static final java.util.regex.Pattern GROUPED_QUERY =
            java.util.regex.Pattern.compile("\\bgroup\\s+by\\b", java.util.regex.Pattern.CASE_INSENSITIVE);

    /**
     * Whether {@code product}'s recorded columns may predate a change to how the engine names a
     * row: a star across a join once named by FROM-path alias (D8), or a grouped query whose keys
     * were recorded under IRIs. Both conditions stop holding once the columns are re-recorded, so
     * a later start asks the engine nothing for this product. A star over one class, which once
     * answered under IRIs and now under local names, is not matched: installations start fresh at
     * the release that renamed it, and the promote's re-check re-records such a product anyway.
     */
    private static boolean recordedBeforeARename(DataProduct product) {
        List<ProductColumn> columns = ProductColumn.fromJson(product.outputSchema());
        return columns.stream().anyMatch(c -> LOWERING_ALIAS_COLUMN.matcher(c.name()).matches())
                || (GROUPED_QUERY.matcher(product.oql()).find()
                        && columns.stream().anyMatch(c -> c.name().contains("://")));
    }

    /**
     * Startup half of D8 for VIRTUAL products (UD3.B3): re-record, for every tenant, the columns of
     * a READY VIRTUAL product that were recorded before the engine changed how it names a row —
     * the old lowering-alias names ({@code t0_title}), or a grouped query's keys under IRIs
     * ({@link #recordedBeforeARename}).
     *
     * <p>A virtual product re-plans at every read, so the upgrade changes what its reads return the
     * moment it starts — they come back {@code Paper_title} — while the columns the JDBC
     * {@code products} tree lists were recorded once, at definition, and are only re-derived at the
     * next promote ({@link #markStaleForVersionChange}). Until then {@code getColumns} would name
     * columns the product no longer returns. This closes that window at the first start after the
     * upgrade.
     *
     * <p>It asks the engine for the row shape by lowering only ({@code oql-references}: no Volcano,
     * no DuckDB — P1 holds, and a start does not pay a plan per product) and nothing else changes:
     * a product whose query no longer resolves is left alone for the promote's re-check to fail, and
     * an engine that cannot answer (the graph store is not up yet) leaves everything as it was, to
     * be tried again at the next start. Never throws: a start must not fail over metadata.
     *
     * @return how many products had their columns re-recorded
     */
    public int reRecordLegacyVirtualColumns() {
        int recorded = 0;
        for (UUID tenantId : repository.tenantsWithVirtualProducts()) {
            try {
                recorded += reRecordLegacyVirtualColumns(TenantContext.of(tenantId));
            } catch (Exception e) {
                log.warn("VIRTUAL product columns of tenant {} not re-recorded at startup", tenantId, e);
            }
        }
        return recorded;
    }

    /**
     * {@link #reRecordLegacyVirtualColumns()} for one tenant: one engine call per project, each
     * against that project's own live schema, which is the one its products read.
     */
    private int reRecordLegacyVirtualColumns(TenantContext tenant) throws Exception {
        Map<UUID, List<DataProduct>> byProject = repository.findByStatus(tenant, DataProductStatus.READY).stream()
                .filter(p -> p.accessMode() == ProductAccessMode.VIRTUAL)
                .filter(DataProductService::recordedBeforeARename)
                .collect(java.util.stream.Collectors.groupingBy(DataProduct::projectId,
                        java.util.LinkedHashMap::new, java.util.stream.Collectors.toList()));
        int recorded = 0;
        for (Map.Entry<UUID, List<DataProduct>> project : byProject.entrySet()) {
            recorded += reRecordLegacyVirtualColumns(tenant, project.getKey(), project.getValue());
        }
        return recorded;
    }

    private int reRecordLegacyVirtualColumns(TenantContext tenant, UUID projectId, List<DataProduct> legacy)
            throws Exception {
        OperatorResult result = orchestrator.execute("query-engine", new OperatorRequest(
                tenant.value(), null, "oql-references", Map.of("oqls", new com.fasterxml.jackson.databind.ObjectMapper()
                        .writeValueAsString(legacy.stream().map(DataProduct::oql).toList()),
                        "projectId", projectId.toString())));
        if (!result.success()) {
            log.warn("VIRTUAL product columns of tenant {} not re-recorded at startup: {}", tenant.value(),
                    result.errorMessage());
            return 0;
        }
        com.fasterxml.jackson.databind.JsonNode refs = new com.fasterxml.jackson.databind.ObjectMapper()
                .readTree(result.data().getOrDefault("references", "[]"));
        int recorded = 0;
        for (int i = 0; i < legacy.size(); i++) {
            DataProduct product = legacy.get(i);
            com.fasterxml.jackson.databind.JsonNode ref = refs.path(i);
            if (!"ok".equals(ref.path("status").asText())) {
                continue; // no longer resolves: the promote's re-check owns failing it
            }
            String now = columnsNow(product, ref);
            if (!java.util.Objects.equals(now, product.outputSchema())) {
                repository.save(tenant, product.virtualReady(now));
                recorded++;
                log.info("VIRTUAL data product {} re-records its columns at startup", product.id());
            }
        }
        return recorded;
    }

    /**
     * Preview the product's first rows. Returns the query-engine's result payload JSON
     * (headers/headerNames/rows/rowCount), shaped exactly like a workbench query result.
     *
     * <p>MATERIALIZED: reads the pinned snapshot ({@code preview-parquet}), unchanged.
     * VIRTUAL (Phase 5): there is no snapshot to read, so this runs the product's own OQL
     * through the live GAV pipeline instead ({@code run-oql}) — the same execution path a
     * virtual product's query-time semantics are defined by (always fresh, live denial-
     * constraint enforcement). {@code limit} is forwarded as {@code run-oql}'s page size, bounded
     * inside DuckDB: it used to be dropped here, so an agent asking a VIRTUAL product for 20 rows
     * received the engine's full 1,000-row page (V37 gap 3, audit J6-F11).
     *
     * @throws IllegalArgumentException when a MATERIALIZED product has never been materialized
     */
    public String preview(TenantContext tenant, UUID productId, int limit) {
        return preview(tenant, productId, limit, null);
    }

    /**
     * {@link #preview}, metered as a {@link UsageKind#PREVIEW} of this product for {@code reader}
     * (V49, UI Tier C1): the products page and an agent's {@code read_product} both come through
     * here, and the product's page counts them among its readers (J6-F9). A failed preview is not
     * metered — nothing was read. {@code reader} null meters nothing (a caller with no person).
     */
    public String preview(TenantContext tenant, UUID productId, int limit, @Nullable UUID reader) {
        long started = System.currentTimeMillis();
        String payload = previewPayload(tenant, productId, limit);
        if (reader != null) {
            usage.recordForProduct(tenant.uuid(), reader, UsageKind.PREVIEW, productId,
                    System.currentTimeMillis() - started, rowCountOf(payload), null);
        }
        return payload;
    }

    private static @Nullable Long rowCountOf(String payload) {
        try {
            com.fasterxml.jackson.databind.JsonNode count =
                    new com.fasterxml.jackson.databind.ObjectMapper().readTree(payload).path("rowCount");
            return count.isNumber() ? count.asLong() : null;
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            return null;
        }
    }

    private String previewPayload(TenantContext tenant, UUID productId, int limit) {
        DataProduct product = get(tenant, productId);
        if (product.accessMode() == ProductAccessMode.VIRTUAL) {
            OperatorRequest request = new OperatorRequest(
                    tenant.value(), null, "run-oql",
                    Map.of("oql", product.oql(), "limit", Integer.toString(limit),
                            "projectId", product.projectId().toString()));
            OperatorResult result = orchestrator.execute("query-engine", request);
            if (!result.success()) {
                throw previewFailure(result);
            }
            return result.data().get("result");
        }
        if (product.snapshotId() == null) {
            throw new IllegalArgumentException(
                    "Product has no materialized snapshot yet — materialize it first.");
        }
        OperatorRequest request = new OperatorRequest(
                tenant.value(), null, "preview-parquet",
                Map.of("snapshotId", product.snapshotId(), "limit", Integer.toString(limit),
                        "projectId", product.projectId().toString()));
        OperatorResult result = orchestrator.execute("query-engine", request);
        if (!result.success()) {
            throw previewFailure(result);
        }
        return result.data().get("result");
    }

    /**
     * Why a preview failed, in the terms the caller can act on. A refusal the engine names (an
     * unknown class, no active schema) is the engine's own code and sentence, as the query routes
     * answer them, so the product page and an agent's {@code read_product} say why. An outage is
     * the 503 naming the component. The engine's catch-alls are neither: their text is a raw
     * exception message, which can carry a neighbour's address, and a 422 would tell the caller
     * the query is wrong; they stay the generic server error.
     */
    private static RuntimeException previewFailure(OperatorResult result) {
        DependencyUnavailableException outage = DependencyUnavailableException.fromFailure(result);
        if (outage != null) {
            return outage;
        }
        String code = result.errorCodeOr("QUERY_ENGINE_ERROR");
        if (ENGINE_CATCH_ALL_CODES.contains(code)) {
            return new IllegalStateException("Preview failed (" + code + "): " + result.errorMessage());
        }
        return new QueryFailedException(code, result.errorMessageOr("The preview failed (" + code + ")."));
    }

    /** The codes the engine and the orchestrator give an exception they did not anticipate. */
    private static final java.util.Set<String> ENGINE_CATCH_ALL_CODES =
            java.util.Set.of("QUERY_ENGINE_ERROR", "OPERATOR_EXECUTION_FAILURE");

    private static @Nullable String blankToNull(@Nullable String raw) {
        return raw == null || raw.isBlank() ? null : raw;
    }

    private static @Nullable UUID parseUuidOrNull(@Nullable String raw) {
        if (raw == null || raw.isBlank()) {
            return null;
        }
        try {
            return UUID.fromString(raw.trim());
        } catch (IllegalArgumentException e) {
            log.warn("materialize-oql reported a schema version that is not a UUID: {}", raw);
            return null;
        }
    }

    /**
     * Which of a project's products are members of a cube's star, keyed by product id, valued by
     * the cube's name — the refusal {@link #delete} applies, available before the click (J6-F17)
     * so the products screen can disable delete and say why instead of refusing after a confirm.
     */
    public Map<UUID, String> cubeMembership(TenantContext tenant, UUID projectId) {
        Map<UUID, String> membership = new java.util.LinkedHashMap<>();
        cubes.list(tenant, projectId).forEach(cube ->
                cube.memberProductIds().forEach(id -> membership.putIfAbsent(id, cube.name())));
        return membership;
    }

    /**
     * Delete a product — unless it is a member of a cube's star.
     *
     * <p>A star is a unit: the cube's row lists its products by position and still advertises
     * every one of them, so deleting one from the products screen left a cube pointing at a table
     * that no longer exists, with no signal anywhere (S17). Deleting the cube removes its whole
     * star, and {@link CubeService#delete} drops the row first so these checks let it through.
     * Only the product's own project is searched: a cube creates its star in the cube's project.
     *
     * @throws IllegalArgumentException naming the cube, when the product is one of its members
     */
    public void delete(TenantContext tenant, UUID productId) {
        DataProduct product = get(tenant, productId); // 404 when absent
        cubes.list(tenant, product.projectId()).stream()
                .filter(cube -> cube.memberProductIds().contains(productId))
                .findFirst()
                .ifPresent(cube -> {
                    throw new IllegalArgumentException("data product '" + product.name()
                            + "' is part of cube '" + cube.name() + "' — delete the cube to"
                            + " remove its whole star");
                });
        repository.delete(tenant, productId);
    }
}
