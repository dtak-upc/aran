package edu.upc.dtak.aran.core.service;

import edu.upc.dtak.aran.core.domain.DataProduct;
import edu.upc.dtak.aran.core.domain.DataProductStatus;
import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetStatus;
import edu.upc.dtak.aran.core.domain.FileSystemRepository;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.IntegrationModel;
import edu.upc.dtak.aran.core.domain.IntegrationRun;
import edu.upc.dtak.aran.core.domain.IntegrationRunMode;
import edu.upc.dtak.aran.core.domain.ModelMapping;
import edu.upc.dtak.aran.core.domain.ModelSource;
import edu.upc.dtak.aran.core.domain.ProductAccessMode;
import edu.upc.dtak.aran.core.domain.Project;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.fake.InMemoryDataProductRepository;
import edu.upc.dtak.aran.core.fake.InMemoryIntegrationModelRepository;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.service.WorkspaceStatusService.AttentionItem;
import edu.upc.dtak.aran.core.service.WorkspaceStatusService.AttentionKind;
import edu.upc.dtak.aran.core.service.WorkspaceStatusService.DatasetPlacement;
import edu.upc.dtak.aran.core.service.WorkspaceStatusService.Status;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * What the home page says about the state of the workspace (UI audit J1-F2, J1-F11): how far a
 * tenant has got, and which objects are waiting on a person — derived from state, scoped to what
 * the caller can open, never written.
 */
@DisplayName("WorkspaceStatusService — onboarding progress and what needs attention")
class WorkspaceStatusServiceTest {

    private static final UUID TENANT = UUID.fromString("bbbbbbbb-0000-0000-0000-0000000000b1");
    private static final TenantContext CTX = new TenantContext(TENANT.toString());
    private static final Instant T0 = Instant.parse("2026-09-30T10:00:00Z");

    private InMemoryDataProductRepository products;
    private InMemoryIntegrationModelRepository models;
    private WorkspaceStatusService service;
    private AuthenticatedUser caller;
    private Project papers;
    private Project finance;
    private DataRepository uploads;

    @BeforeEach
    void setUp() {
        products = new InMemoryDataProductRepository();
        models = new InMemoryIntegrationModelRepository();
        service = new WorkspaceStatusService(products, models);
        caller = new AuthenticatedUser(UUID.randomUUID(), "s", TENANT, TenantRole.MEMBER);
        papers = new Project(UUID.randomUUID(), TENANT, "papers", "", caller.userId(), T0);
        finance = new Project(UUID.randomUUID(), TENANT, "finance", "", caller.userId(), T0);
        uploads = new FileSystemRepository(UUID.randomUUID(), papers.id(), TENANT, "uploads", "");
    }

    private Dataset dataset(String name, DatasetStatus status) {
        return new Dataset(UUID.randomUUID(), uploads.id(), name, "", null, List.of(), null, status);
    }

    private DatasetPlacement placed(Dataset dataset) {
        return new DatasetPlacement(papers, uploads, dataset);
    }

    private DataProduct product(Project in, String name, DataProductStatus status, String lastError) {
        DataProduct p = new DataProduct(UUID.randomUUID(), TENANT, in.id(), name, null, "SELECT 1",
                UUID.randomUUID(), ProductAccessMode.MATERIALIZED, status,
                status == DataProductStatus.FAILED ? null : "snap", null, null, null, lastError,
                caller.userId(), T0);
        products.save(CTX, p);
        return p;
    }

    private GraphVersion draft(int number, UUID projectId) {
        return new GraphVersion(UUID.randomUUID(), TENANT, projectId, number, "DRAFT", T0, null, null, null);
    }

    private static List<AttentionKind> kinds(Status status) {
        return status.attention().stream().map(AttentionItem::kind).toList();
    }

    @Test
    @DisplayName("a quiet workspace has nothing waiting and nothing enrolled")
    void quietWorkspace() {
        Status status = service.statusOf(caller, List.of(papers), List.of(placed(dataset("ok", DatasetStatus.READY))), List.of());

        assertThat(status.attention()).isEmpty();
        assertThat(status.attentionTotal()).isZero();
        assertThat(status.enrolledDatasets()).isZero();
        assertThat(status.acceptedAlignments()).isZero();
    }

    @Test
    @DisplayName("failed and drifted datasets, failed and stale products, each with its project and what is wrong, most urgent first")
    void whatNeedsAttention() {
        Dataset failed = dataset("acm.csv", DatasetStatus.FAILED);
        Dataset drifted = dataset("dblp.csv", DatasetStatus.DRIFTED);
        DataProduct stale = product(papers, "Top venues", DataProductStatus.STALE, null);
        DataProduct broken = product(papers, "Counts", DataProductStatus.FAILED, "  lake said no\n");
        product(papers, "Fine", DataProductStatus.READY, null);

        Status status = service.statusOf(caller, List.of(papers, finance),
                List.of(placed(dataset("ready.csv", DatasetStatus.READY)), placed(drifted), placed(failed),
                        placed(dataset("pending.csv", DatasetStatus.PENDING))),
                List.of());

        assertThat(kinds(status)).containsExactly(AttentionKind.DATASET_FAILED, AttentionKind.PRODUCT_FAILED,
                AttentionKind.DATASET_DRIFTED, AttentionKind.PRODUCT_STALE);
        AttentionItem failedItem = status.attention().get(0);
        assertThat(failedItem.subjectId()).isEqualTo(failed.id());
        assertThat(failedItem.subjectName()).isEqualTo("acm.csv");
        assertThat(failedItem.projectName()).isEqualTo("papers");
        assertThat(failedItem.repositoryId()).isEqualTo(uploads.id());
        AttentionItem brokenItem = status.attention().get(1);
        assertThat(brokenItem.subjectId()).isEqualTo(broken.id());
        assertThat(brokenItem.detail()).isEqualTo("lake said no");
        assertThat(status.attention().get(3).subjectId()).isEqualTo(stale.id());
        assertThat(status.attentionTotal()).isEqualTo(4);
    }

    @Test
    @DisplayName("a failed or drifted dataset is listed under its display label, keeping its id for the link (UI-OD8)")
    void aLabelledDatasetIsNamedByItsLabel() {
        Dataset drifted = new Dataset(UUID.randomUUID(), uploads.id(), "acm", "", null, List.of(), null,
                DatasetStatus.DRIFTED, "ACM papers (quarterly export)");
        Dataset failed = new Dataset(UUID.randomUUID(), uploads.id(), "dblp", "", null, List.of(), null,
                DatasetStatus.FAILED, "DBLP");
        Dataset unlabelled = dataset("crossref", DatasetStatus.FAILED);

        Status status = service.statusOf(caller, List.of(papers),
                List.of(placed(drifted), placed(failed), placed(unlabelled)), List.of());

        assertThat(status.attention()).extracting(AttentionItem::subjectName)
                .describedAs("a label where there is one, the identifier where there is not; failures first")
                .containsExactly("DBLP", "crossref", "ACM papers (quarterly export)");
        // The link still goes by id: a label is a name a person chose, never an address.
        assertThat(status.attention()).extracting(AttentionItem::subjectId)
                .containsExactly(failed.id(), unlabelled.id(), drifted.id());
        assertThat(status.attention()).extracting(AttentionItem::repositoryId).containsOnly(uploads.id());
    }

    @Test
    @DisplayName("only the projects the caller was handed are read: a product of another project is not listed")
    void scopedToVisibleProjects() {
        product(finance, "Not yours", DataProductStatus.FAILED, "x");

        Status status = service.statusOf(caller, List.of(papers), List.of(), List.of());

        assertThat(status.attention()).isEmpty();
    }

    @Test
    @DisplayName("past the cap the list is cut and the total says how many were left out")
    void capKeepsTheTotal() {
        List<DatasetPlacement> many = new ArrayList<>();
        for (int i = 0; i < WorkspaceStatusService.ATTENTION_LIMIT + 5; i++) {
            many.add(placed(dataset(String.format("d%02d.csv", i), DatasetStatus.FAILED)));
        }

        Status status = service.statusOf(caller, List.of(papers), many, List.of());

        assertThat(status.attention()).hasSize(WorkspaceStatusService.ATTENTION_LIMIT);
        assertThat(status.attentionTotal()).isEqualTo(WorkspaceStatusService.ATTENTION_LIMIT + 5);
        assertThat(status.attention().get(0).subjectName()).isEqualTo("d00.csv");
    }

    @Test
    @DisplayName("a long failure is clipped for a list row")
    void longErrorsAreClipped() {
        product(papers, "Counts", DataProductStatus.FAILED, "x".repeat(1000));

        AttentionItem item = service.statusOf(caller, List.of(papers), List.of(), List.of()).attention().get(0);

        assertThat(item.detail()).hasSize(240).endsWith("…");
    }

    @Test
    @DisplayName("a draft compiled by a project the caller belongs to is theirs to promote, and names the project")
    void draftOfAVisibleProject() {
        GraphVersion waiting = draft(3, papers.id());

        Status status = service.statusOf(caller, List.of(papers), List.of(), List.of(waiting));

        assertThat(status.attention()).singleElement().satisfies(item -> {
            assertThat(item.kind()).isEqualTo(AttentionKind.SCHEMA_DRAFT);
            assertThat(item.subjectName()).isEqualTo("v3");
            assertThat(item.version()).isEqualTo(3);
            assertThat(item.projectId()).isEqualTo(papers.id());
            assertThat(item.projectName()).isEqualTo("papers");
        });
    }

    @Test
    @DisplayName("a draft another project compiled is not reported to someone who is not in that project — they could not promote it")
    void draftOfAnInvisibleProjectIsHidden() {
        GraphVersion waiting = draft(3, finance.id());

        Status status = service.statusOf(caller, List.of(papers), List.of(), List.of(waiting));

        assertThat(status.attention()).isEmpty();
    }

    @Test
    @DisplayName("enrolled datasets are distinct and accepted alignments are only the accepted ones, of visible projects' models only")
    void onboardingCounts() {
        UUID dataset = UUID.randomUUID();
        IntegrationModel mine = models.getOrCreate(CTX, papers.id());
        models.addSource(CTX, source(mine, dataset, "urn:a#One"));
        models.addSource(CTX, source(mine, dataset, "urn:a#Two"));
        models.addSource(CTX, source(mine, UUID.randomUUID(), "urn:b#One"));
        models.addMapping(CTX, mapping(mine, "urn:a#One", "urn:i#A", ModelMapping.ACCEPTED));
        models.addMapping(CTX, mapping(mine, "urn:a#Two", "urn:i#B", ModelMapping.SUGGESTED));
        models.addMapping(CTX, mapping(mine, "urn:b#One", "urn:i#C", ModelMapping.REJECTED));
        IntegrationModel theirs = models.getOrCreate(CTX, finance.id());
        models.addSource(CTX, source(theirs, UUID.randomUUID(), "urn:c#One"));
        models.addMapping(CTX, mapping(theirs, "urn:c#One", "urn:i#D", ModelMapping.ACCEPTED));

        Status status = service.statusOf(caller, List.of(papers), List.of(), List.of());

        assertThat(status.enrolledDatasets()).isEqualTo(2);
        assertThat(status.acceptedAlignments()).isEqualTo(1);
    }

    @Test
    @DisplayName("reading the status never creates a model for a project that has none")
    void neverCreatesAModel() {
        service.statusOf(caller, List.of(papers, finance), List.of(), List.of());

        assertThat(models.findAllModels(CTX)).isEmpty();
    }

    private ModelSource source(IntegrationModel model, UUID datasetId, String classIri) {
        return new ModelSource(UUID.randomUUID(), TENANT, model.id(), datasetId, classIri, null, null, null, false);
    }

    private ModelMapping mapping(IntegrationModel model, String source, String target, String status) {
        return new ModelMapping(UUID.randomUUID(), TENANT, model.id(), "class", source, target, null, status,
                null, null, null, T0);
    }
}
