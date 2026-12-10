package edu.upc.dtak.aran.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import edu.upc.dtak.aran.core.domain.BuildProvenance;
import edu.upc.dtak.aran.core.domain.DataProduct;
import edu.upc.dtak.aran.core.domain.DataProductStatus;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.ProductAccessMode;
import edu.upc.dtak.aran.core.domain.ProductColumn;
import edu.upc.dtak.aran.core.domain.ProductTable;
import edu.upc.dtak.aran.core.domain.Job;
import edu.upc.dtak.aran.core.domain.JobStatus;
import edu.upc.dtak.aran.core.fake.CapturingLakeClient;
import edu.upc.dtak.aran.core.domain.UsageKind;
import edu.upc.dtak.aran.core.domain.cube.CubeRecord;
import edu.upc.dtak.aran.core.fake.RecordingUsageEventRepository;
import edu.upc.dtak.aran.core.fake.UncappedLicenses;
import edu.upc.dtak.aran.core.fake.FakeGraphStore;
import edu.upc.dtak.aran.core.fake.InMemoryCubeRepository;
import edu.upc.dtak.aran.core.fake.InMemoryWorksheetRepository;
import edu.upc.dtak.aran.core.domain.worksheet.Worksheet;
import edu.upc.dtak.aran.core.domain.worksheet.WorksheetTab;
import edu.upc.dtak.aran.core.fake.InMemoryDataProductRepository;
import edu.upc.dtak.aran.core.fake.InMemoryJobRepository;
import edu.upc.dtak.aran.core.operator.Operator;
import edu.upc.dtak.aran.core.operator.OperatorOrchestrator;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Executor;
import java.util.function.Function;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * {@link DataProductService} against in-memory fakes: a scripted query-engine
 * operator behind a real {@link OperatorOrchestrator}, a {@link JobService} on a
 * direct executor (the materialize task runs inline), and a capturing
 * {@link LakeClient} so the upload contract — parquet content type included —
 * is asserted rather than assumed.
 */
@DisplayName("DataProductService")
class DataProductServiceTest {

    private static final Executor DIRECT = Runnable::run;
    private static final UUID TENANT_ID = UUID.randomUUID();
    private static final TenantContext TENANT = new TenantContext(TENANT_ID.toString());
    private static final UUID PROJECT_ID = UUID.randomUUID();
    private static final UUID ACTIVE_VERSION = UUID.randomUUID();
    private static final String OQL = "SELECT IPaper.title FROM IPaper";

    private InMemoryDataProductRepository products;
    private InMemoryJobRepository jobs;
    private PinnableGraphStore graphStore;
    private ScriptedQueryEngine queryEngine;
    private CapturingLakeClient lake;
    private RecordingUsageEventRepository usageEvents;
    private InMemoryCubeRepository cubes;
    private InMemoryWorksheetRepository worksheets;
    private DataProductService service;

    @BeforeEach
    void setUp() {
        products = new InMemoryDataProductRepository();
        jobs = new InMemoryJobRepository();
        graphStore = new PinnableGraphStore();
        graphStore.current = version(ACTIVE_VERSION, 1, "ACTIVE");
        queryEngine = new ScriptedQueryEngine();
        lake = new CapturingLakeClient();
        JobService jobService = new JobService(jobs, DIRECT, (jobId, snapshot) -> { });
        usageEvents = new RecordingUsageEventRepository();
        cubes = new InMemoryCubeRepository();
        worksheets = new InMemoryWorksheetRepository();
        service = new DataProductService(
                products, graphStore, new OperatorOrchestrator(List.of(queryEngine)),
                jobService, lake, new UsageService(usageEvents), UncappedLicenses.create(), cubes, worksheets);
    }

    // ─── create ───────────────────────────────────────────────────────────────

    @Test
    @DisplayName("create validates the OQL via rewrite-oql and pins the ACTIVE schema version")
    void create_pins_active_version() {
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));

        DataProduct created = service.create(TENANT, PROJECT_ID, "papers", "desc", OQL, null);

        assertThat(created.status()).isEqualTo(DataProductStatus.DRAFT);
        assertThat(created.schemaVersionId()).isEqualTo(ACTIVE_VERSION);
        assertThat(created.oql()).isEqualTo(OQL);
        assertThat(queryEngine.requests).extracting(OperatorRequest::operation)
                .containsExactly("rewrite-oql");
        assertThat(products.findById(TENANT, created.id())).isPresent();
    }

    @Test
    @DisplayName("create rejects OQL the parser rejects, carrying the parser message")
    void create_rejects_invalid_oql() {
        queryEngine.script("rewrite-oql",
                req -> OperatorResult.failure("INVALID_OQL", "no FROM clause"));

        assertThatThrownBy(() -> service.create(TENANT, PROJECT_ID, "bad", null, "nonsense", null))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("no FROM clause");
        assertThat(products.findByProject(TENANT, PROJECT_ID)).isEmpty();
    }

    @Test
    @DisplayName("create is rejected when the current schema version is a DRAFT")
    void create_rejects_draft_version() {
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        graphStore.current = version(UUID.randomUUID(), 2, "DRAFT");

        assertThatThrownBy(() -> service.create(TENANT, PROJECT_ID, "papers", null, OQL, null))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("DRAFT");
    }

    @Test
    @DisplayName("create refuses a name the project already uses as a 409, before planning the OQL (J6-F6)")
    void create_refuses_a_taken_name_as_a_conflict() {
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        service.create(TENANT, PROJECT_ID, "papers", null, OQL, null);
        queryEngine.requests.clear();

        // The retry after a client-side timeout is the case: the first create landed, the
        // browser never heard, and the second used to fail on V18's unique key as a generic 500.
        assertThatThrownBy(() -> service.create(TENANT, PROJECT_ID, " papers ", null, OQL, null))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining("A data product named 'papers' already exists in this project")
                .extracting(e -> ((ConflictException) e).errorCode())
                .isEqualTo(ConflictException.NAME_TAKEN);
        assertThat(queryEngine.requests).as("the name is checked before the OQL is planned").isEmpty();
        assertThat(products.findByProject(TENANT, PROJECT_ID)).hasSize(1);
    }

    @Test
    @DisplayName("the table catalog is one project's: another project's product of the same name moves nothing")
    void the_catalog_is_built_per_project() {
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        UUID other = UUID.randomUUID();
        DataProduct theirs = service.create(TENANT, other, "Sales 2024", null, OQL, null);
        DataProduct ours = service.create(TENANT, PROJECT_ID, "Sales 2024", null, OQL, null);
        DataProduct ours2 = service.create(TENANT, PROJECT_ID, "Sales_2024", null, OQL, null);

        List<ProductTable> mine = service.catalog(TENANT, PROJECT_ID).all();
        assertThat(mine).as("only this project's products").extracting(t -> t.product().id())
                .containsExactly(ours.id(), ours2.id());
        assertThat(mine.get(0).sqlName()).as("another project's earlier product forces no suffix")
                .isEqualTo("Sales_2024");
        assertThat(mine.get(1).sqlName()).as("a clash inside the project still does")
                .startsWith("Sales_2024_");
        assertThat(service.catalog(TENANT, other).all()).extracting(ProductTable::sqlName)
                .containsExactly("Sales_2024");
        assertThat(theirs.projectId()).isEqualTo(other);
    }

    // ─── create: lineage (W-B10) ────────────────────────────────────────────────

    private Worksheet savedWorksheet(UUID projectId) {
        return worksheets.create(TENANT, Worksheet.create(UUID.randomUUID(), TENANT_ID, projectId, UUID.randomUUID(),
                "Monthly papers", List.of(new WorksheetTab("tab-1", "Papers", "oql", OQL, "", null)), java.time.Instant.now()));
    }

    @Test
    @DisplayName("create records the saved worksheet and tab a product came from, VIRTUAL or not (W-B10)")
    void create_recordsItsOrigin() {
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok", "columns", "[]")));
        Worksheet origin = savedWorksheet(PROJECT_ID);

        DataProduct materialized = service.create(TENANT, PROJECT_ID, "papers", null, OQL, null,
                ProductAccessMode.MATERIALIZED, origin.id(), "tab-1");
        DataProduct virtual = service.create(TENANT, PROJECT_ID, "papers_live", null, OQL, null,
                ProductAccessMode.VIRTUAL, origin.id(), "tab-1");

        for (DataProduct p : List.of(materialized, virtual)) {
            DataProduct stored = products.findById(TENANT, p.id()).orElseThrow();
            assertThat(stored.originWorksheetId()).isEqualTo(origin.id());
            assertThat(stored.originTabId()).isEqualTo("tab-1");
        }
        // Without one, nothing is recorded — a product from an unsaved worksheet has no origin.
        DataProduct plain = service.create(TENANT, PROJECT_ID, "plain", null, OQL, null);
        assertThat(plain.originWorksheetId()).isNull();
        assertThat(plain.originTabId()).isNull();
    }

    @Test
    @DisplayName("an origin that is not this project's saved worksheet and tab is refused before planning")
    void create_refusesAnOriginItCannotVouchFor() {
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        Worksheet elsewhere = savedWorksheet(UUID.randomUUID());
        Worksheet here = savedWorksheet(PROJECT_ID);

        // A named worksheet or tab the server cannot vouch for is the coded refusal a client
        // recovers from (by creating the product without it); a tab with no worksheet is a
        // malformed request, and stays a plain one.
        assertThatThrownBy(() -> service.create(TENANT, PROJECT_ID, "a", null, OQL, null,
                ProductAccessMode.MATERIALIZED, elsewhere.id(), null))
                .isInstanceOf(ProductOriginException.class)
                .hasMessageContaining("not a saved worksheet of this project")
                .hasMessageNotContaining("Monthly papers");
        assertThatThrownBy(() -> service.create(TENANT, PROJECT_ID, "b", null, OQL, null,
                ProductAccessMode.MATERIALIZED, UUID.randomUUID(), null))
                .isInstanceOf(ProductOriginException.class)
                .hasMessageContaining("not a saved worksheet of this project");
        assertThatThrownBy(() -> service.create(TENANT, PROJECT_ID, "c", null, OQL, null,
                ProductAccessMode.MATERIALIZED, here.id(), "tab-never-saved"))
                .isInstanceOf(ProductOriginException.class)
                .hasMessageContaining("Save the worksheet first");
        assertThatThrownBy(() -> service.create(TENANT, PROJECT_ID, "d", null, OQL, null,
                ProductAccessMode.MATERIALIZED, null, "tab-1"))
                .isInstanceOf(IllegalArgumentException.class)
                .isNotInstanceOf(ProductOriginException.class)
                .hasMessageContaining("only beside the saved worksheet");
        assertThat(queryEngine.requests).as("checked before the OQL is planned").isEmpty();
        assertThat(products.findByProject(TENANT, PROJECT_ID)).isEmpty();
    }

    @Test
    @DisplayName("lineage survives every later state change — refresh, failure, staleness")
    void origin_survivesStateChanges() {
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        Worksheet origin = savedWorksheet(PROJECT_ID);
        DataProduct created = service.create(TENANT, PROJECT_ID, "papers", null, OQL, null,
                ProductAccessMode.MATERIALIZED, origin.id(), "tab-1");

        for (DataProduct later : List.of(
                created.withStatus(DataProductStatus.STALE),
                created.failed("boom"),
                created.materialized("snap", 3, null, java.time.Instant.now(), ACTIVE_VERSION))) {
            assertThat(later.originWorksheetId()).isEqualTo(origin.id());
            assertThat(later.originTabId()).isEqualTo("tab-1");
        }
    }

    // ─── create: VIRTUAL (Phase 5, Task 2) ──────────────────────────────────────

    @Test
    @DisplayName("create of a VIRTUAL product derives output_schema from rewrite-oql's own "
            + "columns and reaches READY with no snapshot, touching neither the lake nor "
            + "materialize-oql")
    void create_virtual_derivesOutputSchemaWithNoLakeInteraction() {
        String columnsJson = "[{\"name\":\"title\",\"typeName\":\"VARCHAR\",\"jdbcType\":12}]";
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of(
                "status", "ok", "sql", "SELECT 1", "columns", columnsJson)));

        DataProduct created = service.create(TENANT, PROJECT_ID, "papers", "desc", OQL, null,
                ProductAccessMode.VIRTUAL);

        assertThat(created.accessMode()).isEqualTo(ProductAccessMode.VIRTUAL);
        assertThat(created.status()).isEqualTo(DataProductStatus.READY);
        assertThat(created.snapshotId()).isNull();
        assertThat(ProductColumn.fromJson(created.outputSchema()))
                .containsExactly(new ProductColumn("title", "VARCHAR", java.sql.Types.VARCHAR));
        assertThat(products.findById(TENANT, created.id())).isPresent();

        // The whole point of VIRTUAL: definition-time planning only, never execution. Exactly
        // one operator call (rewrite-oql, which plans but runs nothing) and zero lake calls —
        // no materialize-oql in the request log, no upload/init/complete on the lake fake.
        assertThat(queryEngine.requests).extracting(OperatorRequest::operation)
                .containsExactly("rewrite-oql");
        assertThat(lake.initContentType).as("no upload was ever initiated").isNull();
        assertThat(lake.uploadedBytes).as("no bytes were ever uploaded").isNull();
        assertThat(lake.completedSnapshotId).as("no upload was ever completed").isNull();
    }

    @Test
    @DisplayName("create of a VIRTUAL product rejects OQL the parser rejects, same validation "
            + "path as MATERIALIZED")
    void create_virtual_rejectsInvalidOql() {
        queryEngine.script("rewrite-oql",
                req -> OperatorResult.failure("INVALID_OQL", "no FROM clause"));

        assertThatThrownBy(() -> service.create(TENANT, PROJECT_ID, "bad", null, "nonsense", null,
                ProductAccessMode.VIRTUAL))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("no FROM clause");
        assertThat(products.findByProject(TENANT, PROJECT_ID)).isEmpty();
    }

    // ─── materialize ──────────────────────────────────────────────────────────

    @Test
    @DisplayName("materialize of a VIRTUAL product is rejected up front — no state change, no "
            + "lake interaction, no job")
    void materialize_virtual_rejectedWithNoStateChangeOrLakeInteraction() {
        String columnsJson = "[{\"name\":\"title\",\"typeName\":\"VARCHAR\",\"jdbcType\":12}]";
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of(
                "status", "ok", "sql", "SELECT 1", "columns", columnsJson)));

        DataProduct created = service.create(TENANT, PROJECT_ID, "papers", null, OQL, null,
                ProductAccessMode.VIRTUAL);

        // The defect this guards against: without it, runMaterialization would set MATERIALIZING,
        // actually run materialize-oql, upload a real parquet to the lake, and only THEN fail —
        // inside DataProduct.materialized() — on the compact constructor's VIRTUAL/snapshotId
        // invariant, corrupting a working READY product into FAILED with an orphaned lake upload.
        // The guard must reject before any of that, synchronously, from materialize() itself.
        assertThatThrownBy(() -> service.materialize(TENANT, created.id(), null))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("VIRTUAL")
                .hasMessageContaining("materialize");

        DataProduct unchanged = products.findById(TENANT, created.id()).orElseThrow();
        assertThat(unchanged.status()).as("still READY, not MATERIALIZING/FAILED").isEqualTo(DataProductStatus.READY);
        assertThat(unchanged.snapshotId()).isNull();
        assertThat(unchanged.outputSchema()).isEqualTo(created.outputSchema());
        assertThat(jobs.findRecent(TENANT, List.of(PROJECT_ID), 10))
                .as("no materialize job was ever submitted").isEmpty();
        assertThat(lake.initContentType).as("no upload was ever initiated").isNull();
        assertThat(lake.uploadedBytes).as("no bytes were ever uploaded").isNull();
        assertThat(lake.completedSnapshotId).as("no upload was ever completed").isNull();
        // Only the original create-time rewrite-oql call — the guard fires before the operator
        // is asked to do anything else (no materialize-oql).
        assertThat(queryEngine.requests).extracting(OperatorRequest::operation)
                .containsExactly("rewrite-oql");
    }

    @Test
    @DisplayName("materialize uploads the operator's parquet with the parquet content type and lands READY")
    void materialize_success() throws IOException {
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        Path parquet = Files.createTempFile("test-product-", ".parquet");
        Files.write(parquet, new byte[] {1, 2, 3, 4});
        queryEngine.script("materialize-oql", req -> OperatorResult.success(Map.of(
                "status", "ok",
                "parquetPath", parquet.toAbsolutePath().toString(),
                "rowCount", "7")));

        DataProduct created = service.create(TENANT, PROJECT_ID, "papers", null, OQL, null);
        UUID jobId = service.materialize(TENANT, created.id(), null);

        assertThat(jobs.findById(TENANT, jobId).orElseThrow().status()).isEqualTo(JobStatus.SUCCEEDED);
        DataProduct ready = products.findById(TENANT, created.id()).orElseThrow();
        assertThat(ready.status()).isEqualTo(DataProductStatus.READY);
        assertThat(ready.snapshotId()).isEqualTo(lake.completedSnapshotId);
        assertThat(ready.rowCount()).isEqualTo(7L);
        assertThat(ready.materializedAt()).isNotNull();
        // The upload contract: parquet content type on init and on the S3 PUT.
        assertThat(lake.initContentType).isEqualTo("application/vnd.apache.parquet");
        assertThat(lake.uploadContentType).isEqualTo("application/vnd.apache.parquet");
        assertThat(lake.uploadedBytes).containsExactly(1, 2, 3, 4);
        // Streamed from the file the engine wrote, never read into the heap first: a product
        // larger than the heap, or than a byte array's 2 GiB, must still upload.
        assertThat(lake.uploadedFile).isEqualTo(parquet);
        assertThat(lake.completedSize).isEqualTo(4L);
        assertThat(lake.completedHash)
                .isEqualTo(edu.upc.dtak.aran.core.util.Sha256.hex(new byte[] {1, 2, 3, 4}));
        // The service owns the temp file once the operator hands it over.
        assertThat(Files.exists(parquet)).isFalse();
        // A build is a background job: it asks the engine to run without the export ceiling.
        assertThat(queryEngine.requests).filteredOn(r -> r.operation().equals("materialize-oql"))
                .singleElement()
                .satisfies(r -> assertThat(r.parameters())
                        .containsEntry(DataProductService.PRODUCT_BUILD, "true"));
    }

    @Test
    @DisplayName("a build past the job deadline leaves its product FAILED, and a late result is not uploaded")
    void materialize_past_the_deadline() throws IOException {
        java.util.concurrent.atomic.AtomicReference<java.time.Instant> now =
                new java.util.concurrent.atomic.AtomicReference<>(java.time.Instant.parse("2026-12-09T10:00:00Z"));
        java.time.Clock clock = new java.time.Clock() {
            @Override public java.time.ZoneId getZone() { return java.time.ZoneOffset.UTC; }
            @Override public java.time.Clock withZone(java.time.ZoneId zone) { return this; }
            @Override public java.time.Instant instant() { return now.get(); }
        };
        JobService timed = new JobService(jobs, DIRECT, (jobId, snapshot) -> { }, clock,
                java.time.Duration.ofHours(2));
        service = new DataProductService(
                products, graphStore, new OperatorOrchestrator(List.of(queryEngine)),
                timed, lake, new UsageService(usageEvents), UncappedLicenses.create(), cubes, worksheets);
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        DataProduct created = service.create(TENANT, PROJECT_ID, "papers", null, OQL, null);
        Path parquet = Files.createTempFile("test-product-", ".parquet");
        Files.write(parquet, new byte[] {1, 2, 3, 4});
        List<DataProductStatus> atTimeout = new java.util.ArrayList<>();
        queryEngine.script("materialize-oql", req -> {
            // The engine is still working when the deadline sweep runs, then answers anyway.
            now.set(now.get().plus(java.time.Duration.ofHours(3)));
            timed.endOverdue();
            Thread.interrupted();
            atTimeout.add(products.findById(TENANT, created.id()).orElseThrow().status());
            return OperatorResult.success(Map.of(
                    "status", "ok",
                    "parquetPath", parquet.toAbsolutePath().toString(),
                    "rowCount", "7"));
        });

        UUID jobId = service.materialize(TENANT, created.id(), null);

        assertThat(atTimeout)
                .as("the sweep fails the product itself, without waiting for the stuck build")
                .containsExactly(DataProductStatus.FAILED);
        assertThat(jobs.findById(TENANT, jobId).orElseThrow().errorCode()).isEqualTo(JobService.TIMEOUT_CODE);
        DataProduct after = products.findById(TENANT, created.id()).orElseThrow();
        assertThat(after.status()).isEqualTo(DataProductStatus.FAILED);
        assertThat(after.snapshotId()).isNull();
        assertThat(lake.completedSnapshotId).as("a late result is not uploaded").isNull();
        assertThat(Files.exists(parquet)).isFalse();
    }

    @Test
    @DisplayName("a build that published its snapshot just before the sweep ended its job keeps its product READY")
    void sweep_after_a_published_build_leaves_the_product_ready() throws IOException {
        java.util.concurrent.atomic.AtomicReference<java.time.Instant> now =
                new java.util.concurrent.atomic.AtomicReference<>(java.time.Instant.parse("2026-12-09T10:00:00Z"));
        java.time.Clock clock = new java.time.Clock() {
            @Override public java.time.ZoneId getZone() { return java.time.ZoneOffset.UTC; }
            @Override public java.time.Clock withZone(java.time.ZoneId zone) { return this; }
            @Override public java.time.Instant instant() { return now.get(); }
        };
        java.util.concurrent.atomic.AtomicReference<JobService> sweeper = new java.util.concurrent.atomic.AtomicReference<>();
        // The race, made deterministic: the body has saved its product READY, and the sweep's
        // conditional write lands just before the body's own SUCCEEDED write.
        InMemoryJobRepository racing = new InMemoryJobRepository() {
            @Override
            public synchronized boolean updateIfLive(TenantContext tenant, Job job) {
                if (job.status() == JobStatus.SUCCEEDED) {
                    now.set(now.get().plus(java.time.Duration.ofHours(3)));
                    sweeper.get().endOverdue();
                    Thread.interrupted();
                }
                return super.updateIfLive(tenant, job);
            }
        };
        JobService timed = new JobService(racing, DIRECT, (jobId, snapshot) -> { }, clock,
                java.time.Duration.ofHours(2));
        sweeper.set(timed);
        service = new DataProductService(
                products, graphStore, new OperatorOrchestrator(List.of(queryEngine)),
                timed, lake, new UsageService(usageEvents), UncappedLicenses.create(), cubes, worksheets);
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        DataProduct created = service.create(TENANT, PROJECT_ID, "papers", null, OQL, null);
        Path parquet = Files.createTempFile("test-product-", ".parquet");
        Files.write(parquet, new byte[] {1, 2, 3, 4});
        queryEngine.script("materialize-oql", req -> OperatorResult.success(Map.of(
                "status", "ok",
                "parquetPath", parquet.toAbsolutePath().toString(),
                "rowCount", "7")));

        UUID jobId = service.materialize(TENANT, created.id(), null);

        assertThat(racing.findById(TENANT, jobId).orElseThrow().errorCode()).isEqualTo(JobService.TIMEOUT_CODE);
        DataProduct after = products.findById(TENANT, created.id()).orElseThrow();
        assertThat(after.status()).as("its rows are fresh, so it does not say it failed").isEqualTo(DataProductStatus.READY);
        assertThat(after.snapshotId()).isNotNull();
    }

    @Test
    @DisplayName("the engine's column description is recorded on the product, for the JDBC products schema")
    void materialize_recordsTheOutputSchema() throws IOException {
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        Path parquet = Files.createTempFile("test-product-", ".parquet");
        Files.write(parquet, new byte[] {1});
        queryEngine.script("materialize-oql", req -> OperatorResult.success(Map.of(
                "status", "ok",
                "parquetPath", parquet.toAbsolutePath().toString(),
                "rowCount", "1",
                "columns", "[{\"name\":\"title\",\"typeName\":\"VARCHAR\",\"jdbcType\":12}]")));

        DataProduct created = service.create(TENANT, PROJECT_ID, "papers", null, OQL, null);
        service.materialize(TENANT, created.id(), null);

        DataProduct ready = products.findById(TENANT, created.id()).orElseThrow();
        assertThat(ProductColumn.fromJson(ready.outputSchema()))
                .containsExactly(new ProductColumn("title", "VARCHAR", java.sql.Types.VARCHAR));
    }

    @Test
    @DisplayName("an engine that describes no columns still materializes — the table lists undescribed")
    void materialize_withoutColumnsStillSucceeds() throws IOException {
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        Path parquet = Files.createTempFile("test-product-", ".parquet");
        Files.write(parquet, new byte[] {1});
        queryEngine.script("materialize-oql", req -> OperatorResult.success(Map.of(
                "status", "ok",
                "parquetPath", parquet.toAbsolutePath().toString(),
                "rowCount", "1")));

        DataProduct created = service.create(TENANT, PROJECT_ID, "papers", null, OQL, null);
        service.materialize(TENANT, created.id(), null);

        DataProduct ready = products.findById(TENANT, created.id()).orElseThrow();
        assertThat(ready.status()).isEqualTo(DataProductStatus.READY);
        assertThat(ready.outputSchema()).isNull();
    }

    @Test
    @DisplayName("materialize records one MATERIALIZE event with the rows and the bytes uploaded")
    void materialize_recordsUsage() throws IOException {
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        Path parquet = Files.createTempFile("test-product-", ".parquet");
        Files.write(parquet, new byte[] {1, 2, 3, 4});
        queryEngine.script("materialize-oql", req -> OperatorResult.success(Map.of(
                "status", "ok",
                "parquetPath", parquet.toAbsolutePath().toString(),
                "rowCount", "7")));

        DataProduct created = service.create(TENANT, PROJECT_ID, "papers", null, OQL, null);
        UUID actor = UUID.randomUUID();
        service.materialize(TENANT, created.id(), actor);

        assertThat(usageEvents.ofKind(UsageKind.MATERIALIZE)).singleElement().satisfies(e -> {
            assertThat(e.userId()).isEqualTo(actor);
            // C1: on the product's own row (V49), so its page lists its builds.
            assertThat(e.productId()).isEqualTo(created.id());
            assertThat(e.rowCount()).isEqualTo(7L);
            // The bytes actually moved into the lake, not the row count and not an estimate.
            assertThat(e.byteCount()).isEqualTo(4L);
            assertThat(e.durationMs()).isNotNull();
        });
    }

    @Test
    @DisplayName("a scheduled materialization is recorded unattributed rather than not at all")
    void materialize_recordsUnattributedWork() throws IOException {
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        Path parquet = Files.createTempFile("test-product-", ".parquet");
        Files.write(parquet, new byte[] {9});
        queryEngine.script("materialize-oql", req -> OperatorResult.success(Map.of(
                "status", "ok",
                "parquetPath", parquet.toAbsolutePath().toString(),
                "rowCount", "1")));

        DataProduct created = service.create(TENANT, PROJECT_ID, "papers", null, OQL, null);
        service.materialize(TENANT, created.id(), null);

        // Null actor, not a substituted service account: "nobody asked for this" is the fact,
        // and it is what the admin screen's unattributed row is made of.
        assertThat(usageEvents.ofKind(UsageKind.MATERIALIZE)).singleElement()
                .extracting(e -> e.userId()).isNull();
    }

    @Test
    @DisplayName("a failed materialization records no usage — there was no result to charge for")
    void materialize_failureRecordsNothing() {
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        queryEngine.script("materialize-oql",
                req -> OperatorResult.failure("BOOM", "materialization failed"));

        DataProduct created = service.create(TENANT, PROJECT_ID, "papers", null, OQL, null);
        service.materialize(TENANT, created.id(), null);

        assertThat(usageEvents.ofKind(UsageKind.MATERIALIZE)).isEmpty();
    }

    @Test
    @DisplayName("a failed materialization lands FAILED with the error, and the job FAILED")
    void materialize_failure() {
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        queryEngine.script("materialize-oql",
                req -> OperatorResult.failure("NO_SCHEMA", "No active global schema"));

        DataProduct created = service.create(TENANT, PROJECT_ID, "papers", null, OQL, null);
        UUID jobId = service.materialize(TENANT, created.id(), null);

        assertThat(jobs.findById(TENANT, jobId).orElseThrow().status()).isEqualTo(JobStatus.FAILED);
        DataProduct failed = products.findById(TENANT, created.id()).orElseThrow();
        assertThat(failed.status()).isEqualTo(DataProductStatus.FAILED);
        assertThat(failed.lastError()).contains("No active global schema");
    }

    // ─── stale marking ────────────────────────────────────────────────────────

    @Test
    @DisplayName("a product of one project pins, checks and builds over that project's schema, never another's")
    void a_product_reads_only_its_own_projects_schema() throws IOException {
        UUID otherProject = UUID.randomUUID();
        graphStore.others.put(otherProject, version(UUID.randomUUID(), 9, "ACTIVE"));
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        Path parquet = Files.createTempFile("test-product-", ".parquet");
        Files.write(parquet, new byte[] {1});
        queryEngine.script("materialize-oql", req -> OperatorResult.success(Map.of(
                "status", "ok", "parquetPath", parquet.toAbsolutePath().toString(), "rowCount", "1")));

        DataProduct created = service.create(TENANT, PROJECT_ID, "papers", null, OQL, null);
        service.materialize(TENANT, created.id(), null);

        assertThat(created.schemaVersionId()).as("pinned to its own project's live version")
                .isEqualTo(ACTIVE_VERSION);
        assertThat(queryEngine.requests).extracting(OperatorRequest::operation)
                .contains("rewrite-oql", "materialize-oql");
        assertThat(queryEngine.requests).allSatisfy(r -> assertThat(r.parameters())
                .containsEntry("projectId", PROJECT_ID.toString()));
    }

    @Test
    @DisplayName("a promote in another project marks nothing of this project stale")
    void another_projects_promote_marks_nothing_stale() {
        Instant now = Instant.now();
        DataProduct ready = new DataProduct(UUID.randomUUID(), TENANT_ID, PROJECT_ID,
                "ready", null, OQL, ACTIVE_VERSION, ProductAccessMode.MATERIALIZED,
                DataProductStatus.READY, "snap-1", 10L, null, now, null, null, now);
        products.save(TENANT, ready);
        UUID otherProject = UUID.randomUUID();
        graphStore.others.put(otherProject, version(UUID.randomUUID(), 2, "ACTIVE"));

        service.markStaleForVersionChange(TENANT, otherProject);

        assertThat(products.findById(TENANT, ready.id()).orElseThrow().status())
                .isEqualTo(DataProductStatus.READY);
    }

    @Test
    @DisplayName("a new ACTIVE version flips READY products pinned elsewhere to STALE, nothing else")
    void mark_stale_on_version_change() {
        Instant now = Instant.now();
        UUID newActive = UUID.randomUUID();
        DataProduct pinnedOld = new DataProduct(UUID.randomUUID(), TENANT_ID, PROJECT_ID,
                "old_ready", null, OQL, ACTIVE_VERSION, ProductAccessMode.MATERIALIZED,
                DataProductStatus.READY, "snap-1", 10L, null, now, null, null, now);
        DataProduct pinnedNew = new DataProduct(UUID.randomUUID(), TENANT_ID, PROJECT_ID,
                "new_ready", null, OQL, newActive, ProductAccessMode.MATERIALIZED,
                DataProductStatus.READY, "snap-2", 10L, null, now, null, null, now);
        DataProduct draft = new DataProduct(UUID.randomUUID(), TENANT_ID, PROJECT_ID,
                "draft", null, OQL, ACTIVE_VERSION, ProductAccessMode.MATERIALIZED,
                DataProductStatus.DRAFT, null, null, null, null, null, null, now);
        products.save(TENANT, pinnedOld);
        products.save(TENANT, pinnedNew);
        products.save(TENANT, draft);

        graphStore.current = version(newActive, 2, "ACTIVE");
        service.markStaleForVersionChange(TENANT, PROJECT_ID);

        assertThat(products.findById(TENANT, pinnedOld.id()).orElseThrow().status())
                .isEqualTo(DataProductStatus.STALE);
        assertThat(products.findById(TENANT, pinnedNew.id()).orElseThrow().status())
                .isEqualTo(DataProductStatus.READY);
        assertThat(products.findById(TENANT, draft.id()).orElseThrow().status())
                .isEqualTo(DataProductStatus.DRAFT);
    }

    @Test
    @DisplayName("a READY VIRTUAL product is never marked STALE, no matter which version goes ACTIVE")
    void virtual_products_are_never_marked_stale() {
        Instant now = Instant.now();
        DataProduct virtualReady = new DataProduct(UUID.randomUUID(), TENANT_ID, PROJECT_ID,
                "virtual_ready", null, OQL, ACTIVE_VERSION, ProductAccessMode.VIRTUAL,
                DataProductStatus.READY, null, null, null, null, null, null, now);
        products.save(TENANT, virtualReady);

        // Pinned to ACTIVE_VERSION, which is no longer ACTIVE — a MATERIALIZED product in this
        // exact situation is the pinnedOld case above and DOES flip to STALE. VIRTUAL must not.
        graphStore.current = version(UUID.randomUUID(), 2, "ACTIVE");
        service.markStaleForVersionChange(TENANT, PROJECT_ID);

        assertThat(products.findById(TENANT, virtualReady.id()).orElseThrow().status())
                .isEqualTo(DataProductStatus.READY);
    }

    // ─── VIRTUAL re-check at promote (UI Tier C1, J6-F12) ───────────────────────

    private DataProduct virtualProduct(String name, DataProductStatus status, String lastError) {
        return new DataProduct(UUID.randomUUID(), TENANT_ID, PROJECT_ID, name, null, OQL, ACTIVE_VERSION,
                ProductAccessMode.VIRTUAL, status, null, null, null, null, lastError, null, Instant.now());
    }

    @Test
    @DisplayName("C1: a VIRTUAL product whose query no longer resolves after a promote turns FAILED with the reason (J6-F12)")
    void promote_failsAVirtualProductThatNoLongerResolves() {
        DataProduct broken = products.save(TENANT, virtualProduct("broken", DataProductStatus.READY, null));
        DataProduct fine = products.save(TENANT, virtualProduct("fine", DataProductStatus.READY, null));
        List<String> asked = new ArrayList<>();
        queryEngine.script("oql-references", req -> {
            asked.add(req.parameters().get("oqls"));
            return OperatorResult.success(Map.of("status", "ok", "references",
                    "[{\"status\":\"error\",\"errorCode\":\"INVALID_OQL\",\"message\":\"Unknown class 'IPaper'\"},"
                            + "{\"status\":\"ok\",\"classes\":[],\"datasetIds\":[]}]"));
        });

        graphStore.current = version(UUID.randomUUID(), 3, "ACTIVE");
        service.markStaleForVersionChange(TENANT, PROJECT_ID);

        DataProduct failed = products.findById(TENANT, broken.id()).orElseThrow();
        assertThat(failed.status()).isEqualTo(DataProductStatus.FAILED);
        assertThat(failed.lastError()).startsWith("Its query no longer resolves against the active schema v3")
                .contains("Unknown class 'IPaper'");
        assertThat(products.findById(TENANT, fine.id()).orElseThrow().status()).isEqualTo(DataProductStatus.READY);
        // One call for every virtual product: the promote does not pay a request per product.
        assertThat(asked).hasSize(1);
    }

    @Test
    @DisplayName("C1: one this check failed, that resolves again after the next promote, is READY again")
    void promote_restoresAVirtualProductThatResolvesAgain() {
        DataProduct was = products.save(TENANT, virtualProduct("was_broken", DataProductStatus.FAILED,
                DataProductService.NO_LONGER_PLANS + "2: Unknown class 'IPaper'"));
        queryEngine.script("oql-references", req -> OperatorResult.success(Map.of("status", "ok",
                "references", "[{\"status\":\"ok\",\"classes\":[],\"datasetIds\":[]}]")));

        graphStore.current = version(UUID.randomUUID(), 4, "ACTIVE");
        service.markStaleForVersionChange(TENANT, PROJECT_ID);

        DataProduct back = products.findById(TENANT, was.id()).orElseThrow();
        assertThat(back.status()).isEqualTo(DataProductStatus.READY);
        assertThat(back.lastError()).isNull();
    }

    private DataProduct virtualProductWithColumns(String name, DataProductStatus status, String lastError,
                                                  String outputSchema) {
        return virtualProductWithColumns(name, OQL, status, lastError, outputSchema);
    }

    private DataProduct virtualProductWithColumns(String name, String oql, DataProductStatus status,
                                                  String lastError, String outputSchema) {
        return new DataProduct(UUID.randomUUID(), TENANT_ID, PROJECT_ID, name, null, oql, ACTIVE_VERSION,
                ProductAccessMode.VIRTUAL, status, null, null, outputSchema, null, lastError, null, Instant.now());
    }

    private static final String T0_COLUMNS =
            "[{\"name\":\"t0_title\",\"typeName\":\"VARCHAR\",\"jdbcType\":12},"
                    + "{\"name\":\"t1_name\",\"typeName\":\"VARCHAR\",\"jdbcType\":12}]";
    private static final String CLASS_COLUMNS =
            "[{\"name\":\"IPaper_title\",\"typeName\":\"VARCHAR\",\"jdbcType\":12},"
                    + "{\"name\":\"IAuthor_name\",\"typeName\":\"VARCHAR\",\"jdbcType\":12}]";

    @Test
    @DisplayName("D8: a promote re-records a VIRTUAL product's columns when the active version names its row differently")
    void promote_reRecordsAVirtualProductsColumns() {
        DataProduct star = products.save(TENANT, virtualProductWithColumns("star", DataProductStatus.READY, null,
                T0_COLUMNS));
        queryEngine.script("oql-references", req -> OperatorResult.success(Map.of("status", "ok", "references",
                "[{\"status\":\"ok\",\"classes\":[],\"datasetIds\":[],\"columns\":" + CLASS_COLUMNS + "}]")));

        graphStore.current = version(UUID.randomUUID(), 6, "ACTIVE");
        service.markStaleForVersionChange(TENANT, PROJECT_ID);

        DataProduct after = products.findById(TENANT, star.id()).orElseThrow();
        assertThat(after.status()).isEqualTo(DataProductStatus.READY);
        assertThat(ProductColumn.fromJson(after.outputSchema())).extracting(ProductColumn::name)
                .containsExactly("IPaper_title", "IAuthor_name");
    }

    @Test
    @DisplayName("D8: one the check restores to READY takes the row shape it resolves to now")
    void promote_restoredVirtualProductTakesItsCurrentColumns() {
        DataProduct was = products.save(TENANT, virtualProductWithColumns("was_broken", DataProductStatus.FAILED,
                DataProductService.NO_LONGER_PLANS + "2: Unknown class 'IPaper'", T0_COLUMNS));
        queryEngine.script("oql-references", req -> OperatorResult.success(Map.of("status", "ok", "references",
                "[{\"status\":\"ok\",\"classes\":[],\"datasetIds\":[],\"columns\":" + CLASS_COLUMNS + "}]")));

        graphStore.current = version(UUID.randomUUID(), 7, "ACTIVE");
        service.markStaleForVersionChange(TENANT, PROJECT_ID);

        DataProduct back = products.findById(TENANT, was.id()).orElseThrow();
        assertThat(back.status()).isEqualTo(DataProductStatus.READY);
        assertThat(ProductColumn.fromJson(back.outputSchema())).extracting(ProductColumn::name)
                .containsExactly("IPaper_title", "IAuthor_name");
    }

    @Test
    @DisplayName("D8: an answer without a row shape leaves the recorded columns alone, and so does a failure")
    void promote_keepsRecordedColumnsWithoutAnAnswer() {
        DataProduct quiet = products.save(TENANT, virtualProductWithColumns("quiet", DataProductStatus.READY, null,
                T0_COLUMNS));
        DataProduct broken = products.save(TENANT, virtualProductWithColumns("broken", DataProductStatus.READY, null,
                T0_COLUMNS));
        queryEngine.script("oql-references", req -> OperatorResult.success(Map.of("status", "ok", "references",
                "[{\"status\":\"ok\",\"classes\":[],\"datasetIds\":[]},"
                        + "{\"status\":\"error\",\"errorCode\":\"INVALID_OQL\",\"message\":\"Unknown class\"}]")));

        graphStore.current = version(UUID.randomUUID(), 8, "ACTIVE");
        service.markStaleForVersionChange(TENANT, PROJECT_ID);

        assertThat(products.findById(TENANT, quiet.id()).orElseThrow().outputSchema()).isEqualTo(T0_COLUMNS);
        DataProduct failed = products.findById(TENANT, broken.id()).orElseThrow();
        assertThat(failed.status()).isEqualTo(DataProductStatus.FAILED);
        assertThat(failed.outputSchema()).isEqualTo(T0_COLUMNS);
    }

    // ─── startup re-record of legacy VIRTUAL columns (UD3.B3) ───────────────────

    @Test
    @DisplayName("UD3.B3: at startup a READY VIRTUAL product still recorded under t0_ names takes the class-qualified row it resolves to — by lowering only")
    void startup_reRecordsLegacyVirtualColumns() {
        DataProduct legacy = products.save(TENANT, virtualProductWithColumns("legacy", DataProductStatus.READY, null,
                T0_COLUMNS));
        DataProduct current = products.save(TENANT, virtualProductWithColumns("current", DataProductStatus.READY, null,
                CLASS_COLUMNS));
        List<String> asked = new ArrayList<>();
        queryEngine.script("oql-references", req -> {
            asked.add(req.parameters().get("oqls"));
            return OperatorResult.success(Map.of("status", "ok", "references",
                    "[{\"status\":\"ok\",\"classes\":[],\"datasetIds\":[],\"columns\":" + CLASS_COLUMNS + "}]"));
        });

        int recorded = service.reRecordLegacyVirtualColumns();

        assertThat(recorded).isEqualTo(1);
        assertThat(ProductColumn.fromJson(products.findById(TENANT, legacy.id()).orElseThrow().outputSchema()))
                .extracting(ProductColumn::name).containsExactly("IPaper_title", "IAuthor_name");
        assertThat(products.findById(TENANT, legacy.id()).orElseThrow().status()).isEqualTo(DataProductStatus.READY);
        assertThat(products.findById(TENANT, current.id()).orElseThrow().outputSchema()).isEqualTo(CLASS_COLUMNS);
        // One lowering-only call, for the one product that needed it: P1 (no Volcano, no DuckDB) and
        // a start that does not pay a request per product.
        assertThat(asked).hasSize(1);
        assertThat(queryEngine.requests).extracting(OperatorRequest::operation).containsOnly("oql-references");
    }

    @Test
    @DisplayName("at startup a READY VIRTUAL product of a grouped query, recorded keys-first under IRIs, takes the SELECT-list row its reads now return")
    void startup_reRecordsAGroupedVirtualProductsColumns() {
        String keyFirstUnderIris =
                "[{\"name\":\"http://x/integration/affiliation\",\"typeName\":\"VARCHAR\",\"jdbcType\":12},"
                        + "{\"name\":\"papers\",\"typeName\":\"BIGINT\",\"jdbcType\":-5}]";
        String selectList =
                "[{\"name\":\"papers\",\"typeName\":\"BIGINT\",\"jdbcType\":-5},"
                        + "{\"name\":\"affiliation\",\"typeName\":\"VARCHAR\",\"jdbcType\":12}]";
        DataProduct grouped = products.save(TENANT, virtualProductWithColumns("grouped",
                "SELECT COUNT(*) AS papers, IAuthor.affiliation FROM IAuthor\n  group  by IAuthor.affiliation",
                DataProductStatus.READY, null, keyFirstUnderIris));
        // A star over one class recorded under IRIs is not a startup case: installations start
        // fresh at the release that gave it local names, and the promote's re-check re-records it.
        DataProduct loneStar = products.save(TENANT, virtualProductWithColumns("lone_star",
                "SELECT * FROM IAuthor", DataProductStatus.READY, null, keyFirstUnderIris));
        List<String> asked = new ArrayList<>();
        queryEngine.script("oql-references", req -> {
            asked.add(req.parameters().get("oqls"));
            return OperatorResult.success(Map.of("status", "ok", "references",
                    "[{\"status\":\"ok\",\"classes\":[],\"datasetIds\":[],\"columns\":" + selectList + "}]"));
        });

        assertThat(service.reRecordLegacyVirtualColumns()).isEqualTo(1);

        assertThat(ProductColumn.fromJson(products.findById(TENANT, grouped.id()).orElseThrow().outputSchema()))
                .extracting(ProductColumn::name).containsExactly("papers", "affiliation");
        assertThat(products.findById(TENANT, loneStar.id()).orElseThrow().outputSchema())
                .isEqualTo(keyFirstUnderIris);
        assertThat(asked).singleElement().asString().contains("group  by").doesNotContain("SELECT * FROM IAuthor");

        // Re-recorded, it no longer looks like a product from before the change: nothing is asked.
        asked.clear();
        assertThat(service.reRecordLegacyVirtualColumns()).isZero();
        assertThat(asked).isEmpty();
    }

    @Test
    @DisplayName("UD3.B3: nothing legacy, nothing asked — a tenant whose virtual products are already class-qualified, and a MATERIALIZED one, never reach the engine")
    void startup_leavesCurrentAndMaterializedProductsAlone() {
        products.save(TENANT, virtualProductWithColumns("current", DataProductStatus.READY, null, CLASS_COLUMNS));
        products.save(TENANT, DataProduct.draft(UUID.randomUUID(), TENANT_ID, PROJECT_ID, "mat", null, OQL,
                ACTIVE_VERSION, null, Instant.now()).materialized("snap", 1L, T0_COLUMNS, Instant.now()));

        assertThat(service.reRecordLegacyVirtualColumns()).isZero();
        assertThat(queryEngine.requests).isEmpty();
    }

    @Test
    @DisplayName("UD3.B3: a query that no longer resolves, an answer with no row shape and an engine that cannot answer all leave the recorded columns alone — and never throw")
    void startup_leavesWhatItCannotResolve() {
        DataProduct broken = products.save(TENANT, virtualProductWithColumns("broken", DataProductStatus.READY, null,
                T0_COLUMNS));
        DataProduct quiet = products.save(TENANT, virtualProductWithColumns("quiet", DataProductStatus.READY, null,
                T0_COLUMNS));
        queryEngine.script("oql-references", req -> OperatorResult.success(Map.of("status", "ok", "references",
                "[{\"status\":\"error\",\"errorCode\":\"INVALID_OQL\",\"message\":\"Unknown class\"},"
                        + "{\"status\":\"ok\",\"classes\":[],\"datasetIds\":[]}]")));

        assertThat(service.reRecordLegacyVirtualColumns()).isZero();
        assertThat(products.findById(TENANT, broken.id()).orElseThrow().outputSchema()).isEqualTo(T0_COLUMNS);
        assertThat(products.findById(TENANT, broken.id()).orElseThrow().status())
                .as("failing it is the promote's job, not the startup's").isEqualTo(DataProductStatus.READY);
        assertThat(products.findById(TENANT, quiet.id()).orElseThrow().outputSchema()).isEqualTo(T0_COLUMNS);

        queryEngine.script("oql-references", req -> OperatorResult.failure("BOOM", "graph store is not up yet"));
        assertThat(service.reRecordLegacyVirtualColumns()).isZero();
        assertThat(products.findById(TENANT, quiet.id()).orElseThrow().outputSchema()).isEqualTo(T0_COLUMNS);
    }

    @Test
    @DisplayName("C1: an engine that cannot answer leaves every VIRTUAL product as it was — the promote never fails over it")
    void promote_leavesVirtualProductsWhenTheCheckCannotRun() {
        DataProduct ready = products.save(TENANT, virtualProduct("ready", DataProductStatus.READY, null));
        queryEngine.script("oql-references", req -> OperatorResult.failure("BOOM", "engine down"));

        graphStore.current = version(UUID.randomUUID(), 5, "ACTIVE");
        service.markStaleForVersionChange(TENANT, PROJECT_ID);

        assertThat(products.findById(TENANT, ready.id()).orElseThrow().status()).isEqualTo(DataProductStatus.READY);
    }

    // ─── preview ──────────────────────────────────────────────────────────────

    @Test
    @DisplayName("C1: a preview read by a person is metered as a PREVIEW of the product, with its rows (J6-F9)")
    void preview_isMeteredForItsReader() {
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        queryEngine.script("run-oql", req -> OperatorResult.success(
                Map.of("status", "ok", "result", "{\"rows\":[[1],[2]],\"rowCount\":2}")));
        DataProduct created = service.create(TENANT, PROJECT_ID, "papers", null, OQL, null,
                ProductAccessMode.VIRTUAL);
        UUID reader = UUID.randomUUID();

        service.preview(TENANT, created.id(), 100, reader);

        assertThat(usageEvents.ofKind(UsageKind.PREVIEW)).singleElement().satisfies(e -> {
            assertThat(e.productId()).isEqualTo(created.id());
            assertThat(e.userId()).isEqualTo(reader);
            assertThat(e.rowCount()).isEqualTo(2L);
            assertThat(e.byteCount()).isNull();
        });
    }

    @Test
    @DisplayName("C1: a preview that fails meters nothing — nothing was read")
    void preview_failureIsNotMetered() {
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        queryEngine.script("run-oql", req -> OperatorResult.failure("INVALID_OQL", "gone"));
        DataProduct created = service.create(TENANT, PROJECT_ID, "papers", null, OQL, null,
                ProductAccessMode.VIRTUAL);

        assertThatThrownBy(() -> service.preview(TENANT, created.id(), 100, UUID.randomUUID()))
                .isInstanceOf(QueryFailedException.class);
        assertThat(usageEvents.ofKind(UsageKind.PREVIEW)).isEmpty();
    }

    @Test
    @DisplayName("a VIRTUAL product whose query names a class the active schema no longer has fails its preview with the engine's code and sentence")
    void preview_virtual_thatNoLongerPlansCarriesTheEnginesRefusal() {
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        queryEngine.script("run-oql", req -> OperatorResult.failure("INVALID_OQL",
                "Unknown class 'Paper'. Available: IVenue"));
        DataProduct created = service.create(TENANT, PROJECT_ID, "papers", null, OQL, null,
                ProductAccessMode.VIRTUAL);

        assertThatThrownBy(() -> service.preview(TENANT, created.id(), 100))
                .isInstanceOfSatisfying(QueryFailedException.class, e -> {
                    assertThat(e.errorCode()).isEqualTo("INVALID_OQL");
                    assertThat(e.getMessage()).isEqualTo("Unknown class 'Paper'. Available: IVenue");
                });
    }

    @Test
    @DisplayName("a preview the engine failed on an exception it did not anticipate stays a server error, not a 422 carrying its raw text")
    void preview_materialized_engineCatchAllIsNotTheCallersFault() {
        queryEngine.script("preview-parquet", req -> OperatorResult.failure("QUERY_ENGINE_ERROR",
                "Fuseki request to http://graph.internal:3030 failed"));
        DataProduct ready = products.save(TENANT, DataProduct.draft(UUID.randomUUID(), TENANT.uuid(),
                PROJECT_ID, "built", null, OQL, UUID.randomUUID(), null, java.time.Instant.now())
                .materialized("snap-1", 3L, null, java.time.Instant.now()));

        assertThatThrownBy(() -> service.preview(TENANT, ready.id(), 100))
                .isInstanceOf(IllegalStateException.class)
                .isNotInstanceOf(QueryFailedException.class);
    }

    @Test
    @DisplayName("a preview the engine could not run because the lake is down is the outage, naming the lake")
    void preview_materialized_outageIsDependencyUnavailable() {
        queryEngine.script("preview-parquet", req -> new DependencyUnavailableException(
                DependencyUnavailableException.Component.LAKE, "refused", null).toFailure());
        DataProduct ready = products.save(TENANT, DataProduct.draft(UUID.randomUUID(), TENANT.uuid(),
                PROJECT_ID, "built", null, OQL, UUID.randomUUID(), null, java.time.Instant.now())
                .materialized("snap-1", 3L, null, java.time.Instant.now()));

        assertThatThrownBy(() -> service.preview(TENANT, ready.id(), 100))
                .isInstanceOfSatisfying(DependencyUnavailableException.class, e ->
                        assertThat(e.component()).isEqualTo(DependencyUnavailableException.Component.LAKE));
    }

    @Test
    @DisplayName("preview of a VIRTUAL product runs its OQL through run-oql, not preview-parquet")
    void preview_virtual_runsItsOqlThroughRunOql() {
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        queryEngine.script("run-oql", req -> OperatorResult.success(
                Map.of("status", "ok", "result", "{\"rows\":[]}")));

        DataProduct created = service.create(TENANT, PROJECT_ID, "papers", null, OQL, null,
                ProductAccessMode.VIRTUAL);
        String payload = service.preview(TENANT, created.id(), 100);

        assertThat(payload).isEqualTo("{\"rows\":[]}");
        assertThat(queryEngine.requests).extracting(OperatorRequest::operation)
                .containsExactly("rewrite-oql", "run-oql");
        assertThat(queryEngine.requests.get(1).parameters()).containsEntry("oql", OQL);
    }

    @Test
    @DisplayName("preview of a VIRTUAL product forwards the caller's limit — an agent asking for 20 rows gets 20, not 1000 (V37 gap 3)")
    void preview_virtual_forwardsTheLimit() {
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        queryEngine.script("run-oql", req -> OperatorResult.success(
                Map.of("status", "ok", "result", "{\"rows\":[]}")));

        DataProduct created = service.create(TENANT, PROJECT_ID, "papers", null, OQL, null,
                ProductAccessMode.VIRTUAL);
        service.preview(TENANT, created.id(), 20);

        assertThat(queryEngine.requests.get(1).parameters()).containsEntry("limit", "20");
    }

    @Test
    @DisplayName("a build records the schema version the engine planned it against (UI-OD12)")
    void materialize_recordsTheVersionItWasBuiltAgainst() throws IOException {
        UUID promotedLater = UUID.randomUUID();
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        Path parquet = Files.createTempFile("test-product-", ".parquet");
        Files.write(parquet, new byte[] {1});
        queryEngine.script("materialize-oql", req -> OperatorResult.success(Map.of(
                "status", "ok",
                "parquetPath", parquet.toAbsolutePath().toString(),
                "rowCount", "1",
                "schemaVersionId", promotedLater.toString())));

        DataProduct created = service.create(TENANT, PROJECT_ID, "papers", null, OQL, null);
        service.materialize(TENANT, created.id(), null);

        DataProduct ready = products.findById(TENANT, created.id()).orElseThrow();
        assertThat(ready.builtAgainstVersionId()).isEqualTo(promotedLater);
        assertThat(ready.schemaVersionId()).isEqualTo(ACTIVE_VERSION);
    }

    @Test
    @DisplayName("an engine that does not say which version it planned against records none rather than guessing")
    void materialize_withoutAReportedVersionRecordsNone() throws IOException {
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        Path parquet = Files.createTempFile("test-product-", ".parquet");
        Files.write(parquet, new byte[] {1});
        queryEngine.script("materialize-oql", req -> OperatorResult.success(Map.of(
                "status", "ok",
                "parquetPath", parquet.toAbsolutePath().toString(),
                "rowCount", "1")));

        DataProduct created = service.create(TENANT, PROJECT_ID, "papers", null, OQL, null);
        service.materialize(TENANT, created.id(), null);

        assertThat(products.findById(TENANT, created.id()).orElseThrow().builtAgainstVersionId()).isNull();
    }

    private static final String PROVENANCE_A = "{\"planning\":{\"degradation\":\"NONE\"},\"leaves\":["
            + "{\"datasetId\":\"d1\",\"read\":\"COPY\",\"snapshotId\":\"row-snap-2\"}]}";
    private static final String PROVENANCE_B = "{\"planning\":{\"degradation\":\"BEST_SO_FAR\"},\"leaves\":["
            + "{\"datasetId\":\"d1\",\"read\":\"LIVE\"}]}";

    private Path script(String provenance) throws IOException {
        Path parquet = Files.createTempFile("test-product-", ".parquet");
        Files.write(parquet, new byte[] {1});
        Map<String, String> result = new java.util.LinkedHashMap<>(Map.of(
                "status", "ok", "parquetPath", parquet.toAbsolutePath().toString(), "rowCount", "1"));
        if (provenance != null) {
            result.put("buildProvenance", provenance);
        }
        queryEngine.script("materialize-oql", req -> OperatorResult.success(result));
        return parquet;
    }

    @Test
    @DisplayName("a build records what it read — live or which copy, and the planner's account — on the product and in the job result (UI Tier D6, J6-F16)")
    void materialize_recordsWhatTheBuildRead() throws IOException {
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        script(PROVENANCE_A);

        DataProduct created = service.create(TENANT, PROJECT_ID, "papers", null, OQL, null);
        UUID jobId = service.materialize(TENANT, created.id(), null);

        assertThat(products.findById(TENANT, created.id()).orElseThrow().buildProvenance()).isEqualTo(PROVENANCE_A);
        assertThat(jobs.findById(TENANT, jobId).orElseThrow().resultJson())
                .as("the build's account rides in the job's result too")
                .contains("buildProvenance").contains("row-snap-2");
    }

    @Test
    @DisplayName("an engine that reports no provenance gets an explicit unavailable marker, never null — and the build still succeeds")
    void materialize_withoutProvenanceRecordsTheUnavailableMarker() throws IOException {
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        script(null);

        DataProduct created = service.create(TENANT, PROJECT_ID, "papers", null, OQL, null);
        UUID jobId = service.materialize(TENANT, created.id(), null);

        assertThat(jobs.findById(TENANT, jobId).orElseThrow().status()).isEqualTo(JobStatus.SUCCEEDED);
        String stored = products.findById(TENANT, created.id()).orElseThrow().buildProvenance();
        assertThat(BuildProvenance.isUnavailable(stored)).as(String.valueOf(stored)).isTrue();
        assertThat(BuildProvenance.parse(stored)).as("a marker is no account").isNull();
    }

    @Test
    @DisplayName("a rebuild whose provenance cannot be produced does not leave the previous build's account over rows it did not read (UD2.B2)")
    void materialize_aRebuildWithoutProvenanceDoesNotKeepTheOldAccount() throws IOException {
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        script(PROVENANCE_A);
        DataProduct created = service.create(TENANT, PROJECT_ID, "papers", null, OQL, null);
        service.materialize(TENANT, created.id(), null);
        assertThat(products.findById(TENANT, created.id()).orElseThrow().buildProvenance()).isEqualTo(PROVENANCE_A);

        script(null); // the engine's lookup failed this time
        service.materialize(TENANT, created.id(), null);

        DataProduct rebuilt = products.findById(TENANT, created.id()).orElseThrow();
        assertThat(rebuilt.status()).isEqualTo(DataProductStatus.READY);
        assertThat(rebuilt.buildProvenance()).as("the stale account is gone").isNotEqualTo(PROVENANCE_A);
        assertThat(BuildProvenance.isUnavailable(rebuilt.buildProvenance())).isTrue();
    }

    @Test
    @DisplayName("each successful build replaces the account; a failed refresh keeps the last good build's, like the snapshot it describes")
    void materialize_provenanceFollowsTheSnapshotItDescribes() throws IOException {
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        script(PROVENANCE_A);
        DataProduct created = service.create(TENANT, PROJECT_ID, "papers", null, OQL, null);
        service.materialize(TENANT, created.id(), null);

        queryEngine.script("materialize-oql", req -> OperatorResult.failure("BOOM", "the source is down"));
        service.materialize(TENANT, created.id(), null);
        DataProduct failed = products.findById(TENANT, created.id()).orElseThrow();
        assertThat(failed.status()).isEqualTo(DataProductStatus.FAILED);
        assertThat(failed.buildProvenance()).isEqualTo(PROVENANCE_A);

        script(PROVENANCE_B);
        service.materialize(TENANT, created.id(), null);
        assertThat(products.findById(TENANT, created.id()).orElseThrow().buildProvenance()).isEqualTo(PROVENANCE_B);
    }

    @Test
    @DisplayName("preview of a MATERIALIZED product with no snapshot yet is still rejected, unchanged")
    void preview_materialized_withoutSnapshotStillRejected() {
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));

        DataProduct created = service.create(TENANT, PROJECT_ID, "papers", null, OQL, null);

        assertThatThrownBy(() -> service.preview(TENANT, created.id(), 100))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("materialize it first");
    }

    // ─── delete ───────────────────────────────────────────────────────────────

    @Test
    @DisplayName("a product outside any cube is deleted")
    void delete_removes_an_ordinary_product() {
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        DataProduct created = service.create(TENANT, PROJECT_ID, "papers", null, OQL, null);

        service.delete(TENANT, created.id());

        assertThat(products.findById(TENANT, created.id())).isEmpty();
    }

    @Test
    @DisplayName("a cube's star member is refused, naming the cube, and survives")
    void delete_refuses_a_cube_member() {
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        DataProduct fact = service.create(TENANT, PROJECT_ID, "sales_fact", null, OQL, null);
        cubes.save(TENANT, cubeHolding("sales", fact.id()));

        assertThatThrownBy(() -> service.delete(TENANT, fact.id()))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("cube 'sales'")
                .hasMessageContaining("delete the cube");
        assertThat(products.findById(TENANT, fact.id())).isPresent();
    }

    @Test
    @DisplayName("cube membership is known before a delete is attempted, per product (J6-F17)")
    void cubeMembership_namesTheCubeHoldingEachMember() {
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        DataProduct fact = service.create(TENANT, PROJECT_ID, "sales_fact", null, OQL, null);
        DataProduct loose = service.create(TENANT, PROJECT_ID, "papers", null, OQL, null);
        cubes.save(TENANT, cubeHolding("sales", fact.id()));

        Map<UUID, String> membership = service.cubeMembership(TENANT, PROJECT_ID);

        assertThat(membership).containsEntry(fact.id(), "sales").doesNotContainKey(loose.id());
    }

    @Test
    @DisplayName("a cube in another project holding the same id does not block — membership is per project")
    void delete_only_consults_the_products_own_project() {
        queryEngine.script("rewrite-oql", req -> OperatorResult.success(Map.of("status", "ok")));
        DataProduct created = service.create(TENANT, PROJECT_ID, "papers", null, OQL, null);
        CubeRecord elsewhere = cubeHolding("other", created.id());
        cubes.save(TENANT, new CubeRecord(elsewhere.id(), elsewhere.tenantId(), UUID.randomUUID(),
                elsewhere.name(), null, elsewhere.factClassIri(), elsewhere.definitionJson(),
                elsewhere.productIdsJson(), elsewhere.schemaVersionId(), null,
                elsewhere.createdAt()));

        service.delete(TENANT, created.id());

        assertThat(products.findById(TENANT, created.id())).isEmpty();
    }

    private static CubeRecord cubeHolding(String name, UUID... productIds) {
        String ids = java.util.Arrays.stream(productIds)
                .map(id -> "\"" + id + "\"")
                .collect(java.util.stream.Collectors.joining(",", "[", "]"));
        return new CubeRecord(UUID.randomUUID(), TENANT_ID, PROJECT_ID, name, null,
                "http://aran/global#Sales", "{}", ids, ACTIVE_VERSION, null, Instant.now());
    }

    // ─── fakes ────────────────────────────────────────────────────────────────

    private static GraphVersion version(UUID id, int number, String status) {
        return new GraphVersion(id, TENANT_ID, PROJECT_ID, number, status, Instant.now(), null, null, null);
    }

    /** FakeGraphStore whose {@code currentVersion} is settable. */
    private static final class PinnableGraphStore extends FakeGraphStore {
        GraphVersion current;
        /** Another project's live version, when a test gives one; every other project reads {@link #current}. */
        final Map<UUID, GraphVersion> others = new java.util.HashMap<>();

        @Override
        public GraphVersion currentVersion(TenantContext tenant, UUID projectId) {
            return others.getOrDefault(projectId, current);
        }
    }

    /** A query-engine operator whose operations are scripted per test. */
    private static final class ScriptedQueryEngine implements Operator {
        final Map<String, Function<OperatorRequest, OperatorResult>> script = new LinkedHashMap<>();
        final List<OperatorRequest> requests = new ArrayList<>();

        void script(String operation, Function<OperatorRequest, OperatorResult> fn) {
            script.put(operation, fn);
        }

        @Override
        public String getOperatorId() {
            return "query-engine";
        }

        @Override
        public String getDisplayName() {
            return "scripted query engine";
        }

        @Override
        public OperatorResult execute(OperatorRequest request) {
            requests.add(request);
            Function<OperatorRequest, OperatorResult> fn = script.get(request.operation());
            if (fn == null) {
                return OperatorResult.failure("UNKNOWN_OPERATION",
                        "not scripted: " + request.operation());
            }
            return fn.apply(request);
        }
    }

}
