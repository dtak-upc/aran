package edu.upc.dtak.aran.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import edu.upc.dtak.aran.core.domain.DataProduct;
import edu.upc.dtak.aran.core.domain.DataProductStatus;
import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRefresh;
import edu.upc.dtak.aran.core.domain.DatasetRefreshRepository;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.FileSystemRepository;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.GraphVersionPort;
import edu.upc.dtak.aran.core.domain.ProductAccessMode;
import edu.upc.dtak.aran.core.fake.StubOperator;
import edu.upc.dtak.aran.core.operator.Operator;
import edu.upc.dtak.aran.core.operator.OperatorOrchestrator;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.source.DatasetAccessMode;
import edu.upc.dtak.aran.core.source.RefreshPolicy;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Function;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * What a data product reads and which products read what (UI Tier C1): the leaves of one product's
 * plan with each one's copy age (J6-F2), and the classes and datasets many products name (the
 * reverse lookup behind "Used by", J2-F14, J4-F19) — both answered by the engine without running
 * anything.
 */
@DisplayName("ProductLineageService")
class ProductLineageServiceTest {

    private static final UUID TENANT_ID = UUID.randomUUID();
    private static final TenantContext TENANT = new TenantContext(TENANT_ID.toString());
    private static final UUID PROJECT = UUID.randomUUID();
    private static final UUID REPO = UUID.randomUUID();
    private static final UUID UPLOAD = UUID.randomUUID();
    private static final UUID REFRESHED = UUID.randomUUID();

    private final DataProductService products = mock(DataProductService.class);
    private final DatasetRepository datasets = mock(DatasetRepository.class);
    private final DataRepositoryRepository repositories = mock(DataRepositoryRepository.class);
    private final DatasetRefreshRepository refreshes = mock(DatasetRefreshRepository.class);
    private final GraphVersionPort graphVersions = mock(GraphVersionPort.class);
    private final List<OperatorRequest> asked = new ArrayList<>();

    private ProductLineageService service(Function<OperatorRequest, OperatorResult> engine) {
        Operator queryEngine = StubOperator.of("query-engine", request -> {
            asked.add(request);
            return engine.apply(request);
        });
        return new ProductLineageService(products, new OperatorOrchestrator(List.of(queryEngine)),
                datasets, repositories, refreshes, graphVersions);
    }

    private static DataProduct product(String oql) {
        return new DataProduct(UUID.randomUUID(), TENANT_ID, PROJECT, "p-" + oql.hashCode(), null, oql,
                UUID.randomUUID(), ProductAccessMode.VIRTUAL, DataProductStatus.READY, null, null, null, null,
                null, null, Instant.now());
    }

    @Test
    @DisplayName("sources lists every leaf the plan reads, each with how it is read and how old its copy is")
    void sourcesNameEachLeafAndItsCopyAge() {
        DataProduct p = product("SELECT IPaper.title FROM IPaper");
        when(products.get(TENANT, PROJECT, p.id())).thenReturn(p);
        Instant attached = Instant.parse("2026-08-01T10:00:00Z");
        Instant refreshedAt = Instant.parse("2026-09-30T06:00:00Z");
        when(datasets.findById(TENANT, UPLOAD)).thenReturn(Optional.of(
                new Dataset(UPLOAD, REPO, "acm_papers.csv", "", "snap-1")));
        when(datasets.findById(TENANT, REFRESHED)).thenReturn(Optional.of(
                new Dataset(REFRESHED, REPO, "papers", "", "snap-2")));
        when(datasets.snapshotTimes(eq(TENANT), anyCollection())).thenReturn(Map.of(
                UPLOAD, attached, REFRESHED, Instant.parse("2026-07-01T00:00:00Z")));
        when(repositories.findById(TENANT, REPO)).thenReturn(Optional.of(
                new FileSystemRepository(REPO, PROJECT, TENANT_ID, "uploads", "")));
        when(refreshes.findByDataset(TENANT, UPLOAD)).thenReturn(Optional.empty());
        when(refreshes.findByDataset(TENANT, REFRESHED)).thenReturn(Optional.of(new DatasetRefresh(
                REFRESHED, TENANT_ID, REPO, PROJECT, UUID.randomUUID(), "papers",
                new RefreshPolicy.Every(Duration.ofHours(6)), refreshedAt, refreshedAt.plus(Duration.ofHours(6)), null)));
        String gone = UUID.randomUUID().toString();

        // The graph pins exactly the copies the rows hold now, so the rows' ages are what a read serves.
        ProductLineageService.ProductSources sources = service(req -> OperatorResult.success(Map.of(
                "status", "ok",
                "leafDatasets", "[\"" + UPLOAD + "\",\"" + REFRESHED + "\",\"" + gone + "\"]",
                "leafSnapshots", "{\"" + UPLOAD + "\":\"snap-1\",\"" + REFRESHED + "\":\"snap-2\"}")))
                .sources(TENANT, PROJECT, p.id());

        assertThat(sources.planned()).isTrue();
        assertThat(asked).extracting(OperatorRequest::operation).containsExactly("rewrite-oql");
        assertThat(asked.get(0).parameters()).as("the engine is asked for the pins, which an Explain is not")
                .containsEntry(ProductLineageService.WITH_LEAF_SNAPSHOTS, "true");
        assertThat(sources.leaves()).hasSize(3);
        ProductLineageService.Leaf upload = sources.leaves().get(0);
        assertThat(upload.datasetName()).isEqualTo("acm_papers.csv");
        assertThat(upload.repositoryName()).isEqualTo("uploads");
        assertThat(upload.access()).isEqualTo(DatasetAccessMode.SNAPSHOT);
        assertThat(upload.copyAt()).isEqualTo(attached);
        assertThat(upload.copyHow()).isEqualTo("ATTACHED");
        assertThat(upload.copyServes()).as("the age names the artifact it measured").isEqualTo("PINNED");
        assertThat(upload.newerCopyAt()).isNull();
        assertThat(upload.refreshEverySeconds()).isNull();
        assertThat(upload.copyMayServe()).as("only a dual-access leaf has a copy to choose").isNull();
        assertThat(upload.copyNotServedBecause()).isNull();

        ProductLineageService.Leaf refreshed = sources.leaves().get(1);
        // The later of the two is the copy's age, and says which it is.
        assertThat(refreshed.copyAt()).isEqualTo(refreshedAt);
        assertThat(refreshed.copyHow()).isEqualTo("REFRESHED");
        assertThat(refreshed.refreshEverySeconds()).isEqualTo(6 * 3600L);

        // A leaf whose row is gone is listed, unnamed, never dropped.
        ProductLineageService.Leaf missing = sources.leaves().get(2);
        assertThat(missing.datasetId()).isEqualTo(gone);
        assertThat(missing.datasetName()).isNull();
        assertThat(missing.access()).isNull();
    }

    @Test
    @DisplayName("a read serves the copy the ACTIVE graph pinned, so a newer row copy is not reported as the age of what is read (review 3 of C1)")
    void aSnapshotLeafReportsTheCopyTheGraphPinsNotTheRowsNewerOne() {
        DataProduct p = product("SELECT IPaper.title FROM IPaper");
        when(products.get(TENANT, PROJECT, p.id())).thenReturn(p);
        UUID unpinned = UUID.randomUUID();
        Instant promoted = Instant.parse("2026-09-01T09:00:00Z");
        Instant rowCopy = Instant.parse("2026-09-30T06:00:00Z");
        // The row holds snap-new (re-imported yesterday); the last promote pinned snap-old, and only
        // a promote moves the pin, so every read and build still serves snap-old.
        when(datasets.findById(TENANT, UPLOAD)).thenReturn(Optional.of(
                new Dataset(UPLOAD, REPO, "acm_papers.csv", "", "snap-new")));
        when(datasets.findById(TENANT, unpinned)).thenReturn(Optional.of(
                new Dataset(unpinned, REPO, "other.csv", "", "snap-x")));
        when(datasets.snapshotTimes(eq(TENANT), anyCollection())).thenReturn(Map.of(UPLOAD, rowCopy, unpinned, rowCopy));
        when(repositories.findById(TENANT, REPO)).thenReturn(Optional.of(
                new FileSystemRepository(REPO, PROJECT, TENANT_ID, "uploads", "")));
        when(refreshes.findByDataset(eq(TENANT), any())).thenReturn(Optional.empty());
        when(graphVersions.findCurrentActive(TENANT, PROJECT)).thenReturn(Optional.of(
                new GraphVersion(UUID.randomUUID(), TENANT_ID, PROJECT, 3, "ACTIVE", promoted, null, promoted, null)));

        ProductLineageService.ProductSources sources = service(req -> OperatorResult.success(Map.of(
                "status", "ok",
                "leafDatasets", "[\"" + UPLOAD + "\",\"" + unpinned + "\"]",
                // `unpinned` is a leaf the engine named no pin for: nothing says which copy is read.
                "leafSnapshots", "{\"" + UPLOAD + "\":\"snap-old\"}"))).sources(TENANT, PROJECT, p.id());

        ProductLineageService.Leaf behind = sources.leaves().get(0);
        assertThat(behind.copyServes()).isEqualTo("PINNED");
        assertThat(behind.copyAt()).as("the row's newer copy is not the copy a read serves").isNull();
        assertThat(behind.copyHow()).isNull();
        assertThat(behind.newerCopyAt()).as("the newer copy is a fact about the dataset, kept apart").isEqualTo(rowCopy);
        ProductLineageService.Leaf noPin = sources.leaves().get(1);
        assertThat(noPin.copyServes()).isEqualTo("PINNED");
        assertThat(noPin.copyAt()).as("an unknown pin claims no age").isNull();
        // What the page needs to say "pinned at v3, promoted <date> — at least that old".
        assertThat(sources.schemaVersion()).isEqualTo(3);
        assertThat(sources.promotedAt()).isEqualTo(promoted);
    }

    @Test
    @DisplayName("a live table's copy counts as one the planner may serve only under placement's own gate (review of C1)")
    void dualAccessLeavesSayWhetherTheirCopyMayServe() {
        DataProduct p = product("SELECT IOrder.id FROM IOrder");
        when(products.get(TENANT, PROJECT, p.id())).thenReturn(p);
        Instant now = Instant.parse("2026-10-01T12:00:00Z");
        UUID fed = UUID.randomUUID();
        UUID manual = UUID.randomUUID();
        UUID fresh = UUID.randomUUID();
        UUID stale = UUID.randomUUID();
        UUID never = UUID.randomUUID();
        when(repositories.findById(TENANT, fed)).thenReturn(Optional.of(new edu.upc.dtak.aran.core.domain.RelationalDatabaseRepository(
                fed, PROJECT, TENANT_ID, "shop", "", "POSTGRESQL", "localhost", 5432, "shop", "u", "p", "public", true)));
        for (UUID id : List.of(manual, fresh, stale, never)) {
            when(datasets.findById(TENANT, id)).thenReturn(Optional.of(new Dataset(id, fed, "orders_" + id, "", "snap-" + id)));
        }
        when(datasets.snapshotTimes(eq(TENANT), anyCollection())).thenReturn(Map.of());
        when(refreshes.findByDataset(TENANT, manual)).thenReturn(Optional.of(refresh(manual, fed,
                new RefreshPolicy.Manual(), now.minus(Duration.ofDays(40)))));
        when(refreshes.findByDataset(TENANT, fresh)).thenReturn(Optional.of(refresh(fresh, fed,
                new RefreshPolicy.Every(Duration.ofHours(6)), now.minus(Duration.ofHours(7)))));
        when(refreshes.findByDataset(TENANT, stale)).thenReturn(Optional.of(refresh(stale, fed,
                new RefreshPolicy.Every(Duration.ofHours(6)), now.minus(Duration.ofHours(13)))));
        when(refreshes.findByDataset(TENANT, never)).thenReturn(Optional.of(refresh(never, fed,
                new RefreshPolicy.Every(Duration.ofHours(6)), null)));
        String leaves = "[\"" + manual + "\",\"" + fresh + "\",\"" + stale + "\",\"" + never + "\"]";
        Operator engine = scripted(req -> OperatorResult.success(Map.of("status", "ok", "leafDatasets", leaves)));

        List<ProductLineageService.Leaf> on = new ProductLineageService(products, new OperatorOrchestrator(List.of(engine)),
                datasets, repositories, refreshes, graphVersions, true, 2.0, java.time.Clock.fixed(now, java.time.ZoneOffset.UTC))
                .sources(TENANT, PROJECT, p.id()).leaves();
        assertThat(on).extracting(ProductLineageService.Leaf::access).containsOnly(DatasetAccessMode.LIVE_WITH_COPY);
        // A dual-access leaf's copy is the row's: the gate measures it and a forced snapshot serves it.
        assertThat(on).extracting(ProductLineageService.Leaf::copyServes).containsOnly("ROW");
        // A one-off import (Manual) is never served, however recent: every read of it is live.
        assertThat(on).extracting(ProductLineageService.Leaf::copyMayServe).containsExactly(false, true, false, false);
        // And why not, as the gate decided it — the page words this instead of guessing (review 2 of C1).
        assertThat(on).extracting(ProductLineageService.Leaf::copyNotServedBecause)
                .containsExactly("NO_SCHEDULE", null, "STALE", "NEVER_REFRESHED");

        // Placement switched off: no copy serves, whatever its policy.
        List<ProductLineageService.Leaf> off = new ProductLineageService(products, new OperatorOrchestrator(List.of(engine)),
                datasets, repositories, refreshes, graphVersions, false, 2.0, java.time.Clock.fixed(now, java.time.ZoneOffset.UTC))
                .sources(TENANT, PROJECT, p.id()).leaves();
        assertThat(off).extracting(ProductLineageService.Leaf::copyMayServe).containsOnly(false);
        // A fresh, interval-refreshed copy is not served because placement is off — not because of its age.
        assertThat(off).extracting(ProductLineageService.Leaf::copyNotServedBecause).containsOnly("PLACEMENT_OFF");
    }

    private static DatasetRefresh refresh(UUID dataset, UUID repo, RefreshPolicy policy, Instant last) {
        return new DatasetRefresh(dataset, TENANT_ID, repo, PROJECT, UUID.randomUUID(), "orders", policy, last,
                policy instanceof RefreshPolicy.Every ? Instant.parse("2026-10-01T13:00:00Z") : null, null);
    }

    private Operator scripted(Function<OperatorRequest, OperatorResult> engine) {
        return StubOperator.of("query-engine", request -> {
            asked.add(request);
            return engine.apply(request);
        });
    }

    @Test
    @DisplayName("an engine that failed is a failed read, never \"its query no longer plans\" (review 2 of C1)")
    void anEngineFailureIsNotAFactAboutTheProduct() {
        DataProduct p = product("SELECT IPaper.title FROM IPaper");
        when(products.get(TENANT, PROJECT, p.id())).thenReturn(p);

        // Fuseki restarting, an internal planner error: the product's definition is not at fault,
        // so the page must offer Retry rather than report its query as broken.
        assertThatThrownBy(() -> service(req -> OperatorResult.failure("QUERY_ENGINE_ERROR",
                "Connection refused: fuseki:3030")).sources(TENANT, PROJECT, p.id()))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("Connection refused: fuseki:3030");

        // No promoted schema is a fact the page states: nothing can be planned against none.
        ProductLineageService.ProductSources noSchema = service(req -> OperatorResult.failure("NO_SCHEMA",
                "No active global schema — promote an integrated schema version first.")).sources(TENANT, PROJECT, p.id());
        assertThat(noSchema.planned()).isFalse();
        assertThat(noSchema.reason()).contains("No active global schema");
    }

    @Test
    @DisplayName("a product whose OQL no longer plans says so, with the reason, and lists no leaves")
    void sourcesOfAProductThatNoLongerPlans() {
        DataProduct p = product("SELECT Gone.x FROM Gone");
        when(products.get(TENANT, PROJECT, p.id())).thenReturn(p);

        ProductLineageService.ProductSources sources = service(req ->
                OperatorResult.failure("INVALID_OQL", "Unknown class 'Gone'")).sources(TENANT, PROJECT, p.id());

        assertThat(sources.planned()).isFalse();
        assertThat(sources.reason()).contains("Unknown class 'Gone'");
        assertThat(sources.leaves()).isEmpty();
    }

    @Test
    @DisplayName("a leaf of another project is listed by id only: no name, repository, project, access or age")
    void aLeafOfAnotherProjectShowsNothingOfIt() {
        DataProduct p = product("SELECT IPaper.title FROM IPaper");
        when(products.get(TENANT, PROJECT, p.id())).thenReturn(p);
        UUID otherProject = UUID.randomUUID();
        UUID otherRepo = UUID.randomUUID();
        UUID foreign = UUID.randomUUID();
        when(datasets.findById(TENANT, UPLOAD)).thenReturn(Optional.of(
                new Dataset(UPLOAD, REPO, "acm_papers.csv", "", "snap-1")));
        when(datasets.findById(TENANT, foreign)).thenReturn(Optional.of(
                new Dataset(foreign, otherRepo, "salaries.csv", "", "snap-9")));
        when(datasets.snapshotTimes(eq(TENANT), anyCollection())).thenReturn(Map.of());
        when(repositories.findById(TENANT, REPO)).thenReturn(Optional.of(
                new FileSystemRepository(REPO, PROJECT, TENANT_ID, "uploads", "")));
        when(repositories.findById(TENANT, otherRepo)).thenReturn(Optional.of(
                new FileSystemRepository(otherRepo, otherProject, TENANT_ID, "hr-uploads", "")));
        when(refreshes.findByDataset(eq(TENANT), any())).thenReturn(Optional.empty());

        ProductLineageService.ProductSources sources = service(req -> OperatorResult.success(Map.of(
                "status", "ok",
                "leafDatasets", "[\"" + UPLOAD + "\",\"" + foreign + "\"]",
                "leafSnapshots", "{\"" + UPLOAD + "\":\"snap-1\",\"" + foreign + "\":\"snap-9\"}")))
                .sources(TENANT, PROJECT, p.id());

        assertThat(sources.leaves()).hasSize(2);
        assertThat(sources.leaves().get(0).datasetName()).isEqualTo("acm_papers.csv");
        assertThat(sources.leaves().get(1)).isEqualTo(new ProductLineageService.Leaf(foreign.toString(),
                null, null, null, null, null, null, null, null, null, null, null, null));
    }

    @Test
    @DisplayName("references asks once for every product and answers each in order, a broken one included")
    void referencesAnswerEachProduct() {
        DataProduct a = product("SELECT IPaper.title FROM IPaper");
        DataProduct b = product("SELECT Gone.x FROM Gone");

        List<ProductLineageService.ProductReference> refs = service(req -> OperatorResult.success(Map.of(
                "status", "ok",
                "references", "[{\"status\":\"ok\",\"classes\":[{\"iri\":\"urn:IPaper\",\"name\":\"IPaper\"}],"
                        + "\"datasetIds\":[\"ds-1\",\"ds-2\"]},"
                        + "{\"status\":\"error\",\"errorCode\":\"INVALID_OQL\",\"message\":\"Unknown class 'Gone'\"}]")))
                .references(TENANT, List.of(a, b));

        assertThat(asked).singleElement().satisfies(r -> {
            assertThat(r.operation()).isEqualTo("oql-references");
            assertThat(r.parameters().get("oqls")).contains("IPaper").contains("Gone");
        });
        assertThat(refs).hasSize(2);
        assertThat(refs.get(0).productId()).isEqualTo(a.id());
        assertThat(refs.get(0).resolves()).isTrue();
        assertThat(refs.get(0).classIris()).containsExactly("urn:IPaper");
        assertThat(refs.get(0).datasetIds()).containsExactly("ds-1", "ds-2");
        assertThat(refs.get(1).resolves()).isFalse();
        assertThat(refs.get(1).message()).contains("Gone");
    }

    @Test
    @DisplayName("references: nothing to ask asks nothing; no schema promoted reads as nothing used")
    void referencesEdgeCases() {
        assertThat(service(req -> { throw new AssertionError("asked"); }).references(TENANT, List.of())).isEmpty();
        assertThat(service(req -> OperatorResult.failure("NO_SCHEMA", "none"))
                .references(TENANT, List.of(product("SELECT A.x FROM A")))).isEmpty();
        assertThatThrownBy(() -> service(req -> OperatorResult.failure("BOOM", "engine down"))
                .references(TENANT, List.of(product("SELECT A.x FROM A"))))
                .isInstanceOf(IllegalStateException.class).hasMessageContaining("engine down");
    }
}
