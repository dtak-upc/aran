package edu.upc.dtak.aran.app.web;

import static org.hamcrest.Matchers.containsInAnyOrder;
import static org.hamcrest.Matchers.hasSize;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import edu.upc.dtak.aran.app.BaseIntegrationTest;
import edu.upc.dtak.aran.app.JwtTestHelper;
import edu.upc.dtak.aran.core.domain.DataProduct;
import edu.upc.dtak.aran.core.domain.DataProductRepository;
import edu.upc.dtak.aran.core.domain.DataProductStatus;
import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.DatasetStatus;
import edu.upc.dtak.aran.core.domain.FileSystemRepository;
import edu.upc.dtak.aran.core.domain.IntegrationModel;
import edu.upc.dtak.aran.core.domain.IntegrationModelRepository;
import edu.upc.dtak.aran.core.domain.Membership;
import edu.upc.dtak.aran.core.domain.ModelMapping;
import edu.upc.dtak.aran.core.domain.ModelSource;
import edu.upc.dtak.aran.core.domain.ProductAccessMode;
import edu.upc.dtak.aran.core.domain.Project;
import edu.upc.dtak.aran.core.domain.ProjectMember;
import edu.upc.dtak.aran.core.domain.ProjectRole;
import edu.upc.dtak.aran.core.domain.ProjectRepository;
import edu.upc.dtak.aran.core.domain.Tenant;
import edu.upc.dtak.aran.core.domain.TenantRepository;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.domain.User;
import edu.upc.dtak.aran.core.domain.UserRepository;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.MockMvc;

/**
 * The dashboard's onboarding counts and its attention list, over HTTP and real Postgres (UI audit
 * J1-F2, J1-F11): what is waiting on a person is derived from the objects' own state, scoped to
 * the projects the caller can open, and reading it writes nothing.
 */
@DisplayName("GET /api/dashboard/summary — onboarding progress and what needs attention")
class DashboardAttentionIT extends BaseIntegrationTest {

    @Autowired MockMvc mockMvc;
    @Autowired TenantRepository tenants;
    @Autowired UserRepository users;
    @Autowired ProjectRepository projects;
    @Autowired DataRepositoryRepository repositories;
    @Autowired DatasetRepository datasets;
    @Autowired DataProductRepository products;
    @Autowired IntegrationModelRepository models;

    private UUID tenantId;
    private TenantContext tenant;
    private User member;
    private Project papers;
    private Project finance;

    @BeforeEach
    void setUp() {
        String suffix = UUID.randomUUID().toString().substring(0, 8);
        tenantId = UUID.randomUUID();
        tenants.save(new Tenant(tenantId, "attention-" + suffix, "Attention " + suffix, Instant.now()));
        tenant = new TenantContext(tenantId.toString());
        member = users.save(new User(UUID.randomUUID(), "member-" + suffix, "m-" + suffix + "@example.com",
                "Mario Member", Instant.now()));
        tenants.saveMembership(new Membership(UUID.randomUUID(), member.id(), tenantId, TenantRole.MEMBER, Instant.now()));
        papers = project("papers", member);
        finance = project("finance");
    }

    private Project project(String name, User... members) {
        Project project = projects.save(tenant, new Project(UUID.randomUUID(), tenantId, name, "", member.id(),
                Instant.now()));
        for (User m : members) {
            projects.addMember(tenant, new ProjectMember(UUID.randomUUID(), project.id(), m.id(), Instant.now(), ProjectRole.ADMIN));
        }
        return project;
    }

    private Dataset dataset(Project in, String name, DatasetStatus status) {
        DataRepository repo = repositories.save(tenant, new FileSystemRepository(
                UUID.randomUUID(), in.id(), tenantId, "files-" + name, ""));
        return datasets.save(tenant, new Dataset(UUID.randomUUID(), repo.id(), name, "", "snap", List.of(), null, status));
    }

    private DataProduct product(Project in, String name, DataProductStatus status, String lastError) {
        return products.save(tenant, new DataProduct(UUID.randomUUID(), tenantId, in.id(), name, null, "SELECT 1",
                UUID.randomUUID(), ProductAccessMode.MATERIALIZED, status,
                status == DataProductStatus.FAILED ? null : "snap", null, null, null, lastError, member.id(),
                Instant.now()));
    }

    @Test
    @DisplayName("failed and drifted datasets and failed and stale products are listed with their project, most urgent first — and only for projects the member can see")
    void attentionIsScopedAndDerived() throws Exception {
        Dataset failed = dataset(papers, "acm.csv", DatasetStatus.FAILED);
        dataset(papers, "dblp.csv", DatasetStatus.DRIFTED);
        dataset(papers, "ok.csv", DatasetStatus.READY);
        product(papers, "Top venues", DataProductStatus.STALE, null);
        product(papers, "Counts", DataProductStatus.FAILED, "the lake said no");
        // Another project's trouble is not this member's to see.
        dataset(finance, "secret.csv", DatasetStatus.FAILED);
        product(finance, "Hidden", DataProductStatus.FAILED, "x");

        mockMvc.perform(get("/api/dashboard/summary").with(JwtTestHelper.subject(member.subject(), tenantId)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.attentionTotal").value(4))
                .andExpect(jsonPath("$.attention", hasSize(4)))
                .andExpect(jsonPath("$.attention[0].kind").value("DATASET_FAILED"))
                .andExpect(jsonPath("$.attention[0].subjectId").value(failed.id().toString()))
                .andExpect(jsonPath("$.attention[0].projectName").value("papers"))
                .andExpect(jsonPath("$.attention[0].repositoryId").value(failed.repositoryId().toString()))
                .andExpect(jsonPath("$.attention[1].kind").value("PRODUCT_FAILED"))
                .andExpect(jsonPath("$.attention[1].detail").value("the lake said no"))
                .andExpect(jsonPath("$.attention[*].kind",
                        containsInAnyOrder("DATASET_FAILED", "PRODUCT_FAILED", "DATASET_DRIFTED", "PRODUCT_STALE")))
                .andExpect(jsonPath("$.attention[*].subjectName",
                        containsInAnyOrder("acm.csv", "Counts", "dblp.csv", "Top venues")));
    }

    @Test
    @DisplayName("enrolled datasets and accepted alignments count the visible projects' models, and a read creates no model")
    void onboardingCounts() throws Exception {
        Dataset acm = dataset(papers, "acm.csv", DatasetStatus.READY);
        IntegrationModel model = models.getOrCreate(tenant, papers.id());
        models.addSource(tenant, new ModelSource(UUID.randomUUID(), tenantId, model.id(), acm.id(), "urn:acm#Paper",
                null, null, null, false));
        models.addMapping(tenant, new ModelMapping(UUID.randomUUID(), tenantId, model.id(), "class", "urn:acm#Paper",
                "urn:int#Paper", null, ModelMapping.ACCEPTED, null, null, null, Instant.now()));
        models.addMapping(tenant, new ModelMapping(UUID.randomUUID(), tenantId, model.id(), "class", "urn:acm#Venue",
                "urn:int#Venue", null, ModelMapping.SUGGESTED, null, null, null, Instant.now()));
        // finance's model exists too, and is not visible to the member.
        IntegrationModel hidden = models.getOrCreate(tenant, finance.id());
        models.addMapping(tenant, new ModelMapping(UUID.randomUUID(), tenantId, hidden.id(), "class", "urn:x#A",
                "urn:int#A", null, ModelMapping.ACCEPTED, null, null, null, Instant.now()));

        mockMvc.perform(get("/api/dashboard/summary").with(JwtTestHelper.subject(member.subject(), tenantId)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.enrolledDatasets").value(1))
                .andExpect(jsonPath("$.acceptedAlignments").value(1))
                .andExpect(jsonPath("$.attentionTotal").value(0));
    }

    @Test
    @DisplayName("reading the summary of a tenant whose projects have no model yet creates none")
    void readingCreatesNothing() throws Exception {
        mockMvc.perform(get("/api/dashboard/summary").with(JwtTestHelper.subject(member.subject(), tenantId)))
                .andExpect(status().isOk());

        org.assertj.core.api.Assertions.assertThat(models.findAllModels(tenant)).isEmpty();
    }
}
