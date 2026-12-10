package edu.upc.dtak.aran.app.web;

import edu.upc.dtak.aran.app.BaseIntegrationTest;
import edu.upc.dtak.aran.app.JwtTestHelper;
import edu.upc.dtak.aran.app.testsupport.TenantSeeder;
import edu.upc.dtak.aran.core.domain.DataProduct;
import edu.upc.dtak.aran.core.domain.DataProductRepository;
import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRefresh;
import edu.upc.dtak.aran.core.domain.DatasetRefreshRepository;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.FileSystemRepository;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.GraphVersionPort;
import edu.upc.dtak.aran.core.domain.IntegrationModel;
import edu.upc.dtak.aran.core.domain.IntegrationModelRepository;
import edu.upc.dtak.aran.core.domain.Job;
import edu.upc.dtak.aran.core.domain.JobRepository;
import edu.upc.dtak.aran.core.domain.JobStatus;
import edu.upc.dtak.aran.core.domain.LicensePlan;
import edu.upc.dtak.aran.core.domain.MappingKinds;
import edu.upc.dtak.aran.core.domain.ModelBundle;
import edu.upc.dtak.aran.core.domain.ModelConstraint;
import edu.upc.dtak.aran.core.domain.ModelMapping;
import edu.upc.dtak.aran.core.domain.NxVocab;
import edu.upc.dtak.aran.core.domain.SchemaGraphs;
import edu.upc.dtak.aran.core.domain.TenantRepository;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.domain.UserRepository;
import edu.upc.dtak.aran.core.domain.ApiTokenScope;
import edu.upc.dtak.aran.core.domain.AuditedActor;
import edu.upc.dtak.aran.core.licensing.LicenseAdminPort;
import edu.upc.dtak.aran.core.service.ApiTokenService;
import edu.upc.dtak.aran.core.source.RefreshPolicy;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import edu.upc.dtak.aran.core.testing.InMemoryGraphStore;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.ModelFactory;
import org.apache.jena.vocabulary.RDF;
import org.apache.jena.vocabulary.RDFS;
import org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.JwtRequestPostProcessor;
import org.springframework.test.web.servlet.ResultActions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static org.hamcrest.Matchers.containsString;

/**
 * S2-1: project visibility is an authorization invariant ({@code ProjectService}'s javadoc), and
 * the repositories/datasets branch honours it for the URL's project and repository, and binds each
 * dataset id to that repository (the cross-project cases below) — but the model,
 * products and cubes controllers took a bare
 * {@code projectId} from the URL and never asked. A tenant MEMBER with no
 * {@code ProjectMember} row could read and edit another project's integration model, and create,
 * materialize or delete its products and cubes, by knowing the project UUID. Cross-tenant isolation
 * held throughout; this is the intra-tenant half.
 *
 * <p>Same-tenant, two people: alice owns a project bob cannot see. The answer bob must get is the
 * one {@code ProjectAccess.requireReadable} gives everywhere else — 404, indistinguishable from "no such
 * project" — never 403, which would confirm the project exists.
 */
// The cube routes exist only where the deployment enabled them (aran.cubes.enabled, default
// false — see CubeController). Without this the cube half of this test would pass for the wrong
// reason: bob's 404 would be "no such route", not "no such project", and alice's 200 would fail.
@org.springframework.test.context.TestPropertySource(properties = "aran.cubes.enabled=true")
@DisplayName("Project-scoped routes — model, products, cubes and jobs are gated on project visibility")
class ProjectScopedAuthorizationIT extends BaseIntegrationTest {

    @Autowired MockMvc mockMvc;
    @Autowired TenantRepository tenants;
    @Autowired UserRepository users;
    @Autowired DataProductRepository products;
    @Autowired GraphVersionPort graphVersions;
    @Autowired IntegrationModelRepository models;
    @Autowired JobRepository jobs;
    @Autowired DataRepositoryRepository repositories;
    @Autowired DatasetRepository datasets;
    @Autowired DatasetRefreshRepository refreshes;
    @Autowired InMemoryGraphStore graphStore;
    @Autowired JdbcTemplate jdbc;

    @Autowired LicenseAdminPort licenseAdmin;
    @Autowired ApiTokenService apiTokens;

    /**
     * A tenant of this test's own, on a plan whose project limit three projects do not reach. The
     * shared seeded tenant is on FREE, and its limit is exactly what other ITs assert, so creating
     * projects there is a 402 waiting to happen in a full run.
     */
    private UUID tenantId;
    private String ownerSubject;
    private String bobSubject;
    private UUID ownerId;

    @BeforeEach
    void setUp() {
        TenantSeeder seeder = new TenantSeeder(tenants, users, licenseAdmin);
        TenantSeeder.Seeded seeded = seeder.tenant("authz", "Authz", LicensePlan.PRO);
        tenantId = seeded.tenantId();

        ownerSubject = "owner-" + seeded.suffix();
        ownerId = seeder.member(tenantId, ownerSubject, "Owner", TenantRole.OWNER).user().id();

        bobSubject = "bob-" + seeded.suffix();
        seeder.member(tenantId, bobSubject, "Bob Member", TenantRole.MEMBER);
    }

    /** The tenant role is read from the membership row, so one JWT shape serves both people. */
    private org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.JwtRequestPostProcessor owner() {
        return JwtTestHelper.subject(ownerSubject, tenantId);
    }

    @Test
    @DisplayName("a tenant member who is not a project member gets 404 from the project's model, products and cubes")
    void non_member_is_told_the_project_does_not_exist() throws Exception {
        UUID project = createProjectAs(owner(), "alice-private");

        // The owner sees all three surfaces...
        mockMvc.perform(get("/api/projects/{p}/model", project).with(owner()))
                .andExpect(status().isOk());
        mockMvc.perform(get("/api/projects/{p}/products", project).with(owner()))
                .andExpect(status().isOk());
        mockMvc.perform(get("/api/projects/{p}/cubes", project).with(owner()))
                .andExpect(status().isOk());

        // ...and bob, same tenant, no ProjectMember row, is told there is no such project.
        var bob = JwtTestHelper.subject(bobSubject, tenantId);
        mockMvc.perform(get("/api/projects/{p}/model", project).with(bob))
                .andExpect(status().isNotFound());
        mockMvc.perform(get("/api/projects/{p}/products", project).with(bob))
                .andExpect(status().isNotFound());
        mockMvc.perform(get("/api/projects/{p}/cubes", project).with(bob))
                .andExpect(status().isNotFound());
        mockMvc.perform(get("/api/projects/{p}/cubes/evidence", project).with(bob))
                .andExpect(status().isNotFound());

        // Writes too — this is the half that changed query results for everyone in the project.
        mockMvc.perform(post("/api/projects/{p}/products", project).with(bob)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"p\",\"description\":\"\",\"oql\":\"SELECT X.a FROM X\"}"))
                .andExpect(status().isNotFound());
        mockMvc.perform(post("/api/projects/{p}/model/compile", project).with(bob))
                .andExpect(status().isNotFound());
        mockMvc.perform(post("/api/projects/{p}/model/constraints", project).with(bob)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"classIri\":\"http://x/C\",\"expression\":\"a > 1\"}"))
                .andExpect(status().isNotFound());
        // C2's two model routes: the check reads every enrolled schema, and keeping candidates
        // writes SUGGESTED rows into the model — neither may be reached through a project bob
        // cannot see.
        mockMvc.perform(post("/api/projects/{p}/model/validate", project).with(bob))
                .andExpect(status().isNotFound());
        mockMvc.perform(post("/api/projects/{p}/model/suggestions/joins", project).with(bob)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"candidates\":[{\"iriA\":\"http://x/a\",\"iriB\":\"http://x/b\",\"label\":\"j\"}]}"))
                .andExpect(status().isNotFound());
        assertThat(models.load(new TenantContext(tenantId.toString()), project).mappings())
                .as("nothing was kept through a project bob cannot see").isEmpty();
    }

    @Test
    @DisplayName("a project a member CAN see does not let them reach another project's product by id")
    void a_visible_project_is_not_a_door_to_another_projects_rows() throws Exception {
        UUID alicesProject = createProjectAs(owner(), "alice-only");
        UUID bobsProject = createProjectAs(JwtTestHelper.subject(bobSubject, tenantId), "bob-own");

        TenantContext tenant = new TenantContext(tenantId.toString());
        GraphVersion version = graphVersions.save(tenant, new GraphVersion(
                UUID.randomUUID(), tenantId, alicesProject, 1, "DRAFT", Instant.now(), null, null, null));
        DataProduct alicesProduct = products.save(tenant, DataProduct.draft(
                UUID.randomUUID(), tenantId, alicesProject, "orders", "", "SELECT X.a FROM X",
                version.id(), null, Instant.now()));

        mockMvc.perform(get("/api/projects/{p}/products/{id}", alicesProject, alicesProduct.id())
                        .with(owner()))
                .andExpect(status().isOk());
        // Bob names a project he is a member of, and someone else's product id under it.
        mockMvc.perform(get("/api/projects/{p}/products/{id}", bobsProject, alicesProduct.id())
                        .with(JwtTestHelper.subject(bobSubject, tenantId)))
                .andExpect(status().isNotFound());
    }

    @Test
    @DisplayName("a project a member CAN see does not let them decide, enforce or delete another"
            + " project's mappings and constraints by id")
    void a_visible_project_is_not_a_door_to_another_projects_model_rows() throws Exception {
        UUID alicesProject = createProjectAs(owner(), "alice-model");
        UUID bobsProject = createProjectAs(JwtTestHelper.subject(bobSubject, tenantId), "bob-model");

        TenantContext tenant = new TenantContext(tenantId.toString());
        IntegrationModel alicesModel = models.getOrCreate(tenant, alicesProject);
        ModelMapping mapping = models.addMapping(tenant, new ModelMapping(UUID.randomUUID(),
                tenantId, alicesModel.id(), MappingKinds.CLASS, "http://ex/A", "http://ex/B",
                "Paper", ModelMapping.ACCEPTED, null, null, null, Instant.now()));
        ModelConstraint discovered = models.addConstraint(tenant, new ModelConstraint(
                UUID.randomUUID(), tenantId, alicesModel.id(), "http://ex/Paper", "a = a", false,
                Instant.now(), "DISCOVERED"));
        ModelConstraint manual = models.addConstraint(tenant, new ModelConstraint(
                UUID.randomUUID(), tenantId, alicesModel.id(), "http://ex/Paper", "a > 1", false,
                Instant.now(), "MANUAL"));

        // Under her own URL the V43 refusal holds, as it always did.
        mockMvc.perform(patch("/api/projects/{p}/model/constraints/{id}", alicesProject, discovered.id())
                        .with(owner()).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"enforced\":true}"))
                .andExpect(status().isBadRequest());

        // Bob names the project he can see and alice's row ids under it.
        var bob = JwtTestHelper.subject(bobSubject, tenantId);
        mockMvc.perform(patch("/api/projects/{p}/model/mappings/{id}", bobsProject, mapping.id())
                        .with(bob).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"status\":\"REJECTED\"}"))
                .andExpect(status().isNotFound());
        mockMvc.perform(delete("/api/projects/{p}/model/mappings/{id}", bobsProject, mapping.id())
                        .with(bob))
                .andExpect(status().isNotFound());
        mockMvc.perform(patch("/api/projects/{p}/model/constraints/{id}", bobsProject, discovered.id())
                        .with(bob).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"enforced\":true}"))
                .andExpect(status().isNotFound());
        mockMvc.perform(patch("/api/projects/{p}/model/constraints/{id}", bobsProject, manual.id())
                        .with(bob).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"enforced\":true}"))
                .andExpect(status().isNotFound());
        mockMvc.perform(delete("/api/projects/{p}/model/constraints/{id}", bobsProject, manual.id())
                        .with(bob))
                .andExpect(status().isNotFound());

        ModelBundle after = models.load(tenant, alicesProject);
        assertThat(after.mappings()).singleElement()
                .satisfies(m -> assertThat(m.status()).isEqualTo(ModelMapping.ACCEPTED));
        assertThat(after.constraints()).extracting(ModelConstraint::id)
                .containsExactlyInAnyOrder(discovered.id(), manual.id());
        assertThat(models.findEnforcedConstraints(tenant, alicesProject))
                .as("nothing bob sent reached the tenant's enforced set").isEmpty();
    }

    @Test
    @DisplayName("another project's jobs are not listed, read or streamed — they carry that"
            + " project's row ids (a compile's appliedMappingIds)")
    void another_projects_jobs_are_invisible() throws Exception {
        UUID alicesProject = createProjectAs(owner(), "alice-jobs");
        UUID bobsProject = createProjectAs(JwtTestHelper.subject(bobSubject, tenantId), "bob-jobs");

        TenantContext tenant = new TenantContext(tenantId.toString());
        UUID appliedMapping = UUID.randomUUID();
        Job alicesJob = jobs.save(tenant, new Job(UUID.randomUUID(), tenantId, alicesProject,
                "model:compile", JobStatus.SUCCEEDED, Map.of("projectId", alicesProject.toString()),
                "done", 100, "{\"appliedMappingIds\":\"[\\\"" + appliedMapping + "\\\"]\"}",
                null, null, null, Instant.now(), Instant.now(), Instant.now()));
        Job bobsJob = jobs.save(tenant, Job.pending(UUID.randomUUID(), tenantId, bobsProject,
                "model:compile", Map.of(), null, Instant.now()));

        mockMvc.perform(get("/api/jobs/{id}", alicesJob.id()).with(owner()))
                .andExpect(status().isOk());

        var bob = JwtTestHelper.subject(bobSubject, tenantId);
        mockMvc.perform(get("/api/jobs/{id}", alicesJob.id()).with(bob))
                .andExpect(status().isNotFound());
        mockMvc.perform(get("/api/jobs/{id}/events", alicesJob.id()).with(bob))
                .andExpect(status().isNotFound());
        mockMvc.perform(get("/api/jobs").param("projectId", alicesProject.toString()).with(bob))
                .andExpect(status().isNotFound());
        String listing = mockMvc.perform(get("/api/jobs").param("limit", "100").with(bob))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        assertThat(listing).contains(bobsJob.id().toString())
                .doesNotContain(alicesJob.id().toString())
                .doesNotContain(appliedMapping.toString());
    }

    @Test
    @DisplayName("a job names its dataset, product or project for a member — and names nothing for"
            + " a tenant member outside the project (J8-F7)")
    void job_subjects_are_named_only_for_the_objects_project_members() throws Exception {
        UUID alicesProject = createProjectAs(owner(), "alice-subjects");
        TenantContext tenant = new TenantContext(tenantId.toString());
        DataRepository repo = repositories.save(tenant,
                new FileSystemRepository(UUID.randomUUID(), alicesProject, tenantId, "uploads", ""));
        Dataset payroll = datasets.save(tenant, new Dataset(UUID.randomUUID(), repo.id(), "payroll_2026", ""));
        GraphVersion version = graphVersions.save(tenant, new GraphVersion(
                UUID.randomUUID(), tenantId, alicesProject, 1, "DRAFT", Instant.now(), null, null, null));
        DataProduct product = products.save(tenant, DataProduct.draft(
                UUID.randomUUID(), tenantId, alicesProject, "top_authors", "", "SELECT X.a FROM X",
                version.id(), null, Instant.now()));

        Job bootstrap = jobs.save(tenant, Job.pending(UUID.randomUUID(), tenantId, alicesProject,
                "dataset:bootstrap", Map.of("datasetId", payroll.id().toString()), null, Instant.now()));
        Job materialize = jobs.save(tenant, Job.pending(UUID.randomUUID(), tenantId, alicesProject,
                "product:materialize", Map.of("productId", product.id().toString()), null, Instant.now()));
        Job rebuild = jobs.save(tenant, Job.pending(UUID.randomUUID(), tenantId, alicesProject,
                "model:compile", Map.of(), null, Instant.now()));
        // An operator job is filed under its dataset's project, like every other job.
        Job profile = jobs.save(tenant, Job.pending(UUID.randomUUID(), tenantId, alicesProject,
                "operator:profiling:profile", Map.of("datasetId", payroll.id().toString()), null, Instant.now()));
        // A row with no project, as an unscoped operator submission once wrote, is nobody's.
        Job unscoped = jobs.save(tenant, Job.pending(UUID.randomUUID(), tenantId, null,
                "operator:profiling:profile", Map.of("datasetId", payroll.id().toString()), null, Instant.now()));

        String asOwner = mockMvc.perform(get("/api/jobs").param("limit", "100").with(owner()))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        assertThat(subjectOf(asOwner, bootstrap)).containsEntry("kind", "dataset")
                .containsEntry("name", "payroll_2026").containsEntry("repositoryId", repo.id().toString());
        assertThat(subjectOf(asOwner, materialize)).containsEntry("kind", "product")
                .containsEntry("name", "top_authors");
        assertThat(subjectOf(asOwner, rebuild)).containsEntry("kind", "project");
        assertThat(subjectOf(asOwner, rebuild).get("name")).asString().startsWith("alice-subjects-");
        assertThat(subjectOf(asOwner, profile)).containsEntry("name", "payroll_2026");
        // The single-job route names it the same way.
        mockMvc.perform(get("/api/jobs/{id}", bootstrap.id()).with(owner()))
                .andExpect(status().isOk())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers
                        .jsonPath("$.subject.name").value("payroll_2026"));

        String asBob = mockMvc.perform(get("/api/jobs").param("limit", "100")
                        .with(JwtTestHelper.subject(bobSubject, tenantId)))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        assertThat(asBob).doesNotContain(profile.id().toString())
                .doesNotContain(unscoped.id().toString())
                .doesNotContain("payroll_2026")
                .doesNotContain(repo.id().toString());
        assertThat(asOwner).as("an owner reads every project, and a job of none is still nobody's")
                .doesNotContain(unscoped.id().toString());
        mockMvc.perform(get("/api/jobs/{id}", unscoped.id()).with(owner()))
                .andExpect(status().isNotFound());
    }

    /** Alice's project with a repository and a dataset, and Bob's project with a repository. */
    private record CrossProject(UUID alicesProject, DataRepository alicesRepo, Dataset alicesDataset,
                                UUID bobsProject, DataRepository bobsRepo) {}

    private CrossProject crossProject(String name) throws Exception {
        UUID alicesProject = createProjectAs(owner(), "alice-" + name);
        UUID bobsProject = createProjectAs(JwtTestHelper.subject(bobSubject, tenantId), "bob-" + name);
        TenantContext tenant = new TenantContext(tenantId.toString());
        DataRepository alicesRepo = repositories.save(tenant,
                new FileSystemRepository(UUID.randomUUID(), alicesProject, tenantId, "alice-files", ""));
        Dataset alicesDataset = datasets.save(tenant,
                new Dataset(UUID.randomUUID(), alicesRepo.id(), "salaries", ""));
        DataRepository bobsRepo = repositories.save(tenant,
                new FileSystemRepository(UUID.randomUUID(), bobsProject, tenantId, "bob-files", ""));
        return new CrossProject(alicesProject, alicesRepo, alicesDataset, bobsProject, bobsRepo);
    }

    @Test
    @DisplayName("another project's dataset id under one's own repository URL is a 404 on delete,"
            + " preview, preview-wrapper, drift history and the three refresh routes")
    void another_projects_dataset_is_not_reachable_through_ones_own_repository() throws Exception {
        CrossProject x = crossProject("datasets");
        TenantContext tenant = new TenantContext(tenantId.toString());
        UUID ownerId = users.findBySubject(ownerSubject).orElseThrow().id();
        refreshes.save(tenant, DatasetRefresh.manual(x.alicesDataset().id(), tenantId,
                x.alicesRepo().id(), x.alicesProject(), ownerId, "salaries"));

        var bob = JwtTestHelper.subject(bobSubject, tenantId);
        String base = "/api/projects/{p}/repositories/{r}/datasets/{d}";
        Object[] bobsUrl = {x.bobsProject(), x.bobsRepo().id(), x.alicesDataset().id()};

        // Every route's status is collected before asserting, so a failure names each route that
        // let bob through rather than only the first.
        Map<String, Integer> statuses = new java.util.LinkedHashMap<>();
        statuses.put("preview", mockMvc.perform(get(base + "/preview", bobsUrl).with(bob))
                .andReturn().getResponse().getStatus());
        statuses.put("preview-wrapper", mockMvc.perform(post(base + "/preview-wrapper", bobsUrl)
                        .with(bob).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"wrapper\":\"SELECT * FROM ${SNAPSHOT}\"}"))
                .andReturn().getResponse().getStatus());
        statuses.put("drift history", mockMvc.perform(get(base + "/drift/history", bobsUrl).with(bob))
                .andReturn().getResponse().getStatus());
        statuses.put("read refresh policy", mockMvc.perform(get(base + "/refresh-policy", bobsUrl)
                        .with(bob))
                .andReturn().getResponse().getStatus());
        statuses.put("set refresh policy", mockMvc.perform(put(base + "/refresh-policy", bobsUrl)
                        .with(bob).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"policy\":\"EVERY\",\"intervalSeconds\":3600}"))
                .andReturn().getResponse().getStatus());
        statuses.put("refresh now", mockMvc.perform(post(base + "/refresh", bobsUrl).with(bob))
                .andReturn().getResponse().getStatus());
        statuses.put("delete", mockMvc.perform(delete(base, bobsUrl).with(bob))
                .andReturn().getResponse().getStatus());
        assertThat(statuses).allSatisfy((route, code) ->
                assertThat(code).as(route).isEqualTo(404));

        assertThat(datasets.findById(tenant, x.alicesDataset().id()))
                .as("alice's dataset survives bob's delete").isPresent();
        assertThat(refreshes.findByDataset(tenant, x.alicesDataset().id()).orElseThrow().policy())
                .as("bob did not re-schedule alice's refresh").isInstanceOf(RefreshPolicy.Manual.class);
        // Under her own URL the same routes still answer: the check binds, it does not block.
        mockMvc.perform(get(base + "/refresh-policy", x.alicesProject(), x.alicesRepo().id(),
                        x.alicesDataset().id()).with(owner()))
                .andExpect(status().isOk());
        mockMvc.perform(get(base + "/drift/history", x.alicesProject(), x.alicesRepo().id(),
                        x.alicesDataset().id()).with(owner()))
                .andExpect(status().isOk());
    }

    @Test
    @DisplayName("the refresh routes answer the same 404 for another project's dataset that has no"
            + " refresh record, so the answer never says whether it exists elsewhere")
    void refresh_routes_do_not_tell_an_uploaded_dataset_elsewhere_from_an_unknown_id() throws Exception {
        CrossProject x = crossProject("uploaded");
        var bob = JwtTestHelper.subject(bobSubject, tenantId);
        String base = "/api/projects/{p}/repositories/{r}/datasets/{d}";

        for (UUID datasetId : new UUID[] {x.alicesDataset().id(), UUID.randomUUID()}) {
            Object[] bobsUrl = {x.bobsProject(), x.bobsRepo().id(), datasetId};
            mockMvc.perform(get(base + "/refresh-policy", bobsUrl).with(bob))
                    .andExpect(status().isNotFound());
            mockMvc.perform(put(base + "/refresh-policy", bobsUrl).with(bob)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"policy\":\"EVERY\",\"intervalSeconds\":3600}"))
                    .andExpect(status().isNotFound());
            mockMvc.perform(post(base + "/refresh", bobsUrl).with(bob))
                    .andExpect(status().isNotFound());
        }
    }

    @Test
    @DisplayName("scheduling or starting a refresh of an uploaded dataset is a 409 NO_UPSTREAM with its sentence, not a 500")
    void refreshing_an_uploaded_dataset_is_a_conflict() throws Exception {
        CrossProject x = crossProject("no-upstream");
        String base = "/api/projects/{p}/repositories/{r}/datasets/{d}";
        Object[] alicesUrl = {x.alicesProject(), x.alicesRepo().id(), x.alicesDataset().id()};

        mockMvc.perform(put(base + "/refresh-policy", alicesUrl).with(owner())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"policy\":\"EVERY\",\"intervalSeconds\":3600}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.errorCode").value("NO_UPSTREAM"))
                .andExpect(jsonPath("$.detail").value(org.hamcrest.Matchers.startsWith(
                        "This dataset has no upstream to refresh from")));
        mockMvc.perform(post(base + "/refresh", alicesUrl).with(owner()))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.errorCode").value("NO_UPSTREAM"))
                .andExpect(jsonPath("$.detail").value("This dataset has no upstream to refresh from."));
    }

    @Test
    @DisplayName("a model enrols only its own project's datasets")
    void a_model_cannot_enrol_another_projects_dataset() throws Exception {
        CrossProject x = crossProject("enrol");
        TenantContext tenant = new TenantContext(tenantId.toString());
        // A bootstrapped source graph, so an unchecked enrolment would succeed rather than fail
        // for want of one.
        Model sourceGraph = ModelFactory.createDefaultModel();
        sourceGraph.createResource(NxVocab.SOURCE_NS + x.alicesDataset().id() + "/salaries")
                .addProperty(RDF.type, RDFS.Class);
        graphStore.addTriples(tenant, SchemaGraphs.source(x.alicesDataset().id()), sourceGraph);

        mockMvc.perform(post("/api/projects/{p}/model/sources", x.bobsProject())
                        .with(JwtTestHelper.subject(bobSubject, tenantId))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"datasetId\":\"" + x.alicesDataset().id() + "\"}"))
                .andExpect(status().isNotFound());
        assertThat(models.load(tenant, x.bobsProject()).sources()).isEmpty();

        // Suggestions name both datasets' classes and are kept in the URL project's model.
        Dataset bobsDataset = datasets.save(tenant, new Dataset(UUID.randomUUID(), x.bobsRepo().id(), "bonuses", ""));
        for (String pair : List.of(
                "\"leftDatasetId\":\"" + bobsDataset.id() + "\",\"rightDatasetId\":\"" + x.alicesDataset().id() + "\"",
                "\"leftDatasetId\":\"" + x.alicesDataset().id() + "\",\"rightDatasetId\":\"" + bobsDataset.id() + "\"")) {
            mockMvc.perform(post("/api/projects/{p}/model/suggest", x.bobsProject())
                            .with(JwtTestHelper.subject(bobSubject, tenantId))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{" + pair + "}"))
                    .andExpect(status().isNotFound());
        }
        assertThat(models.load(tenant, x.bobsProject()).mappings()).isEmpty();

        mockMvc.perform(post("/api/projects/{p}/model/sources", x.alicesProject()).with(owner())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"datasetId\":\"" + x.alicesDataset().id() + "\"}"))
                .andExpect(status().isCreated());
    }

    @Test
    @DisplayName("incremental integration and constraint discovery take only the URL project's"
            + " datasets, and start no job for another project's")
    void model_jobs_take_only_the_projects_own_datasets() throws Exception {
        CrossProject x = crossProject("model-jobs");
        TenantContext tenant = new TenantContext(tenantId.toString());
        Dataset bobsDataset = datasets.save(tenant,
                new Dataset(UUID.randomUUID(), x.bobsRepo().id(), "bonuses", ""));
        var bob = JwtTestHelper.subject(bobSubject, tenantId);

        for (UUID datasetId : new UUID[] {x.alicesDataset().id(), UUID.randomUUID()}) {
            mockMvc.perform(post("/api/projects/{p}/model/incremental-integrate", x.bobsProject())
                            .with(bob).contentType(MediaType.APPLICATION_JSON)
                            .content("{\"datasetId\":\"" + datasetId + "\"}"))
                    .andExpect(status().isNotFound());
            mockMvc.perform(post("/api/projects/{p}/model/constraints/discover", x.bobsProject())
                            .with(bob).contentType(MediaType.APPLICATION_JSON)
                            .content("{\"datasetId\":\"" + datasetId + "\",\"classIri\":\"x\"}"))
                    .andExpect(status().isNotFound());
        }
        assertThat(jdbc.queryForObject("SELECT count(*) FROM job WHERE project_id = ?",
                Integer.class, x.bobsProject())).as("no job was started").isZero();

        // Bob's own dataset passes the check: the job is accepted (whatever it then finds).
        mockMvc.perform(post("/api/projects/{p}/model/incremental-integrate", x.bobsProject())
                        .with(bob).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"datasetId\":\"" + bobsDataset.id() + "\"}"))
                .andExpect(status().isAccepted());
        mockMvc.perform(post("/api/projects/{p}/model/constraints/discover", x.bobsProject())
                        .with(bob).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"datasetId\":\"" + bobsDataset.id() + "\",\"classIri\":\"x\"}"))
                .andExpect(status().isAccepted());
    }

    @Test
    @DisplayName("drift repair rewrites only the URL project's mappings, only under the URL"
            + " dataset's IRIs")
    void drift_repair_is_scoped_to_the_urls_project_and_dataset() throws Exception {
        CrossProject x = crossProject("repair");
        TenantContext tenant = new TenantContext(tenantId.toString());
        String alicesClass = NxVocab.SOURCE_NS + x.alicesDataset().id() + "/salaries";
        ModelMapping alices = models.addMapping(tenant, new ModelMapping(UUID.randomUUID(),
                tenantId, models.getOrCreate(tenant, x.alicesProject()).id(), MappingKinds.DATATYPE,
                alicesClass + "/amount", "http://global/amount", "amount", ModelMapping.ACCEPTED,
                null, null, null, Instant.now()));
        // Bob's project aligned the same IRIs once; an honest repair in alice's project must not
        // rewrite bob's alignment.
        ModelMapping bobs = models.addMapping(tenant, new ModelMapping(UUID.randomUUID(),
                tenantId, models.getOrCreate(tenant, x.bobsProject()).id(), MappingKinds.DATATYPE,
                alicesClass + "/amount", "http://global/pay", "pay", ModelMapping.ACCEPTED,
                null, null, null, Instant.now()));
        Dataset bobsDataset = datasets.save(tenant,
                new Dataset(UUID.randomUUID(), x.bobsRepo().id(), "pay", ""));
        String repair = "{\"renames\":[{\"fromIri\":\"" + alicesClass + "/amount\","
                + "\"toIri\":\"" + alicesClass + "/gross\"}]}";
        String route = "/api/projects/{p}/repositories/{r}/datasets/{d}/drift/repair";
        var bob = JwtTestHelper.subject(bobSubject, tenantId);

        // Bob, through his own URL: alice's dataset id is a 404, and his own dataset id does not
        // let him name alice's IRIs.
        mockMvc.perform(post(route, x.bobsProject(), x.bobsRepo().id(), x.alicesDataset().id())
                        .with(bob).contentType(MediaType.APPLICATION_JSON).content(repair))
                .andExpect(status().isNotFound());
        mockMvc.perform(post(route, x.bobsProject(), x.bobsRepo().id(), bobsDataset.id())
                        .with(bob).contentType(MediaType.APPLICATION_JSON).content(repair))
                .andExpect(status().isBadRequest());
        assertThat(models.load(tenant, x.alicesProject()).mappings()).singleElement()
                .satisfies(m -> assertThat(m.id()).isEqualTo(alices.id()));

        // Alice, through hers: her mapping moves, bob's stays where it was.
        mockMvc.perform(post(route, x.alicesProject(), x.alicesRepo().id(), x.alicesDataset().id())
                        .with(owner()).contentType(MediaType.APPLICATION_JSON).content(repair))
                .andExpect(status().isOk())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers
                        .jsonPath("$.rewritten").value(1));
        assertThat(models.load(tenant, x.alicesProject()).mappings()).singleElement()
                .satisfies(m -> assertThat(m.sourceIri()).isEqualTo(alicesClass + "/gross"));
        assertThat(models.load(tenant, x.bobsProject()).mappings()).singleElement()
                .satisfies(m -> {
                    assertThat(m.id()).isEqualTo(bobs.id());
                    assertThat(m.sourceIri()).isEqualTo(alicesClass + "/amount");
                });
    }

    /** The `subject` of `job` in a GET /api/jobs listing, or null when it has none. */
    private static Map<String, Object> subjectOf(String listing, Job job) {
        java.util.List<Map<String, Object>> subjects = com.jayway.jsonpath.JsonPath.read(
                listing, "$[?(@.id == '" + job.id() + "')].subject");
        assertThat(subjects).hasSize(1);
        return subjects.getFirst();
    }

    // ── The operator API ─────────────────────────────────────────────────────

    private ResultActions operator(JwtRequestPostProcessor as, String operatorId, String route,
                                   String operation, String parameters) throws Exception {
        return mockMvc.perform(post("/api/operators/{o}/" + route, operatorId).with(as)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"operation\":\"" + operation + "\",\"parameters\":" + parameters + "}"));
    }

    private int operatorJobs() {
        Integer count = jdbc.queryForObject(
                "SELECT count(*) FROM job WHERE tenant_id = ? AND job_type LIKE 'operator:%'", Integer.class, tenantId);
        return count == null ? 0 : count;
    }

    @Test
    @DisplayName("a member of no project cannot compile a schema draft through the operator API — 403, nothing written")
    void the_operator_api_refuses_compile() throws Exception {
        UUID project = createProjectAs(owner(), "alice-compile");
        TenantContext tenant = new TenantContext(tenantId.toString());
        DataRepository repo = repositories.save(tenant,
                new FileSystemRepository(UUID.randomUUID(), project, tenantId, "uploads", ""));
        Dataset payroll = datasets.save(tenant, new Dataset(UUID.randomUUID(), repo.id(), "payroll", ""));
        GraphVersion draftBefore = graphStore.lastDraft();
        String compile = "{\"sourceDatasetIds\":\"[\\\"" + payroll.id() + "\\\"]\","
                + "\"alignments\":\"[]\",\"classWrappers\":\"[]\"}";

        var bob = JwtTestHelper.subject(bobSubject, tenantId);
        for (String route : List.of("invoke", "submit")) {
            operator(bob, "schema-integration", route, "compile", compile)
                    .andExpect(status().isForbidden())
                    .andExpect(jsonPath("$.detail", containsString("internal to Aran")));
            operator(bob, "schema-integration", route, "incremental-integrate", "{}")
                    .andExpect(status().isForbidden());
            // Not an owner either: only the model's own compile writes a draft.
            operator(owner(), "schema-integration", route, "compile", compile)
                    .andExpect(status().isForbidden());
        }
        assertThat(graphStore.lastDraft()).as("no draft was written").isSameAs(draftBefore);
        assertThat(operatorJobs()).as("no job was started").isZero();
    }

    @Test
    @DisplayName("a member cannot bootstrap, profile or join another project's dataset through the operator API")
    void the_operator_api_checks_dataset_parameters_against_projects() throws Exception {
        UUID alicesProject = createProjectAs(owner(), "alice-data");
        UUID bobsProject = createProjectAs(JwtTestHelper.subject(bobSubject, tenantId), "bob-data");
        TenantContext tenant = new TenantContext(tenantId.toString());
        DataRepository alicesRepo = repositories.save(tenant,
                new FileSystemRepository(UUID.randomUUID(), alicesProject, tenantId, "uploads", ""));
        Dataset payroll = datasets.save(tenant, new Dataset(UUID.randomUUID(), alicesRepo.id(), "payroll", ""));
        DataRepository bobsRepo = repositories.save(tenant,
                new FileSystemRepository(UUID.randomUUID(), bobsProject, tenantId, "uploads", ""));
        Dataset bobs = datasets.save(tenant, new Dataset(UUID.randomUUID(), bobsRepo.id(), "bobs", ""));

        var bob = JwtTestHelper.subject(bobSubject, tenantId);
        for (String route : List.of("invoke", "submit")) {
            operator(bob, "bootstrapping", route, "bootstrap",
                    "{\"datasetId\":\"" + payroll.id() + "\",\"force\":\"true\"}")
                    .andExpect(status().isNotFound());
            operator(bob, "profiling", route, "profile",
                    "{\"datasetId\":\"" + payroll.id() + "\",\"snapshotId\":\"s\"}")
                    .andExpect(status().isNotFound());
            // His own dataset beside hers is no door either.
            operator(bob, "join-discovery", route, "discover",
                    "{\"datasetIdA\":\"" + bobs.id() + "\",\"datasetIdB\":\"" + payroll.id() + "\"}")
                    .andExpect(status().isNotFound());
            // Filing a job under her project is refused the same way.
            operator(bob, "bootstrapping", route, "bootstrap",
                    "{\"datasetId\":\"" + bobs.id() + "\",\"projectId\":\"" + alicesProject + "\"}")
                    .andExpect(status().isNotFound());
        }
        assertThat(operatorJobs()).as("no job was started").isZero();

        // A snapshot id names no project, and a query plan prints every snapshot id of the schema.
        // It is accepted only as the current snapshot of a dataset the caller can see.
        Dataset snapshotted = datasets.save(tenant, new Dataset(UUID.randomUUID(), alicesRepo.id(), "ledger", "",
                "snap-" + UUID.randomUUID()));
        Dataset bobsSnapshotted = datasets.save(tenant, new Dataset(UUID.randomUUID(), bobsRepo.id(), "bobs-ledger",
                "", "snap-" + UUID.randomUUID()));
        for (String route : List.of("invoke", "submit")) {
            operator(bob, "profiling", route, "profile",
                    "{\"snapshotId\":\"" + snapshotted.snapshotId() + "\"}")
                    .andExpect(status().isBadRequest());
            operator(bob, "profiling", route, "profile",
                    "{\"datasetId\":\"" + bobsSnapshotted.id() + "\",\"snapshotId\":\""
                            + snapshotted.snapshotId() + "\"}")
                    .andExpect(status().isNotFound());
            // What only the compile tail sends is refused outright.
            operator(bob, "profiling", route, "profile",
                    "{\"datasetId\":\"" + bobsSnapshotted.id() + "\",\"snapshotId\":\""
                            + bobsSnapshotted.snapshotId() + "\",\"wrapperSql\":\"SELECT * FROM ${SNAPSHOT}\","
                            + "\"classIri\":\"http://x/C\"}")
                    .andExpect(status().isBadRequest());
            operator(bob, "profiling", route, "profile",
                    "{\"datasetId\":\"" + bobsSnapshotted.id() + "\",\"federated\":\"true\"}")
                    .andExpect(status().isBadRequest());
        }
        assertThat(operatorJobs()).as("no job was started").isZero();
        // His own dataset with its own snapshot passes the gate and becomes a job.
        operator(bob, "profiling", "submit", "profile",
                "{\"datasetId\":\"" + bobsSnapshotted.id() + "\",\"snapshotId\":\""
                        + bobsSnapshotted.snapshotId() + "\"}")
                .andExpect(status().isAccepted());

        // A member of the dataset's project, and an owner who is one, pass the gate; the operation
        // then runs and fails on its own terms, since the dataset has no bytes.
        int asBob = operator(bob, "bootstrapping", "invoke", "bootstrap",
                "{\"datasetId\":\"" + bobs.id() + "\"}").andReturn().getResponse().getStatus();
        int asOwner = operator(owner(), "bootstrapping", "invoke", "bootstrap",
                "{\"datasetId\":\"" + payroll.id() + "\"}").andReturn().getResponse().getStatus();
        assertThat(List.of(asBob, asOwner)).as("past the gate").doesNotContain(403, 404);
    }

    @Test
    @DisplayName("an operator job is filed under its dataset's project; one that names no project, or two,"
            + " is not started")
    void operator_jobs_are_filed_under_one_project() throws Exception {
        CrossProject x = crossProject("filed");
        TenantContext tenant = new TenantContext(tenantId.toString());
        Dataset bobs = datasets.save(tenant, new Dataset(UUID.randomUUID(), x.bobsRepo().id(), "bobs",
                "", "snap-" + UUID.randomUUID()));
        var bob = JwtTestHelper.subject(bobSubject, tenantId);

        // No projectId: the dataset says whose job it is.
        String submitted = operator(bob, "profiling", "submit", "profile",
                "{\"datasetId\":\"" + bobs.id() + "\",\"snapshotId\":\"" + bobs.snapshotId() + "\"}")
                .andExpect(status().isAccepted())
                .andReturn().getResponse().getContentAsString();
        UUID jobId = UUID.fromString(com.jayway.jsonpath.JsonPath.read(submitted, "$.jobId"));
        assertThat(jdbc.queryForObject("SELECT project_id FROM job WHERE id = ?", UUID.class, jobId))
                .isEqualTo(x.bobsProject());
        mockMvc.perform(get("/api/jobs/{id}", jobId).with(bob)).andExpect(status().isOk());
        int before = operatorJobs();

        // Nothing names a project: no job is started that nobody could read.
        operator(bob, "profiling", "submit", "profile", "{}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail").value(
                        "A job belongs to a project: name a dataset of one of your projects, or pass projectId."));
        // An owner who edits both projects still reads one project's datasets per request.
        mockMvc.perform(post("/api/projects/{p}/members", x.bobsProject()).with(bob)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"userId\":\"" + ownerId + "\",\"role\":\"EDITOR\"}"))
                .andExpect(status().isCreated());
        for (String route : List.of("invoke", "submit")) {
            operator(owner(), "join-discovery", route, "discover",
                    "{\"datasetIdA\":\"" + bobs.id() + "\",\"datasetIdB\":\"" + x.alicesDataset().id() + "\"}")
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.detail").value(ONE_PROJECT));
            operator(owner(), "profiling", route, "profile",
                    "{\"datasetId\":\"" + x.alicesDataset().id() + "\",\"projectId\":\"" + x.bobsProject() + "\"}")
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.detail").value(ONE_PROJECT));
        }
        assertThat(operatorJobs()).as("no further job was started").isEqualTo(before);
    }

    private static final String ONE_PROJECT = "The datasets and the project one request names must all belong"
            + " to one project: a project reads only its own datasets.";

    @Test
    @DisplayName("a READ token cannot verify a wrapper — it executes the SQL it is given")
    void a_read_token_cannot_verify_a_wrapper() throws Exception {
        String secret = apiTokens.create(new TenantContext(tenantId.toString()), ownerId, "notebook",
                ApiTokenScope.READ, null).secret();
        mockMvc.perform(post("/api/operators/query-engine/invoke")
                        .header("Authorization", "Bearer " + secret)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"operation\":\"verify-wrapper\",\"parameters\":{\"datasetId\":\""
                                + UUID.randomUUID() + "\",\"classIri\":\"http://x/C\",\"sql\":\"SELECT 1\"}}"))
                .andExpect(status().isForbidden())
                // The scope refuses it before the internal-operation gate could, so this fails
                // if verify-wrapper is ever put back on the READ list.
                .andExpect(jsonPath("$.detail", containsString("READ-scope")));
    }

    // ── Promote and rollback of a project's schema ─────────────────────────

    /** A schema version of {@code project} in both stores the routes read. */
    private GraphVersion version(UUID project, String status) {
        TenantContext tenant = new TenantContext(tenantId.toString());
        Model graph = ModelFactory.createDefaultModel();
        graph.add(graph.createResource("http://example.org/C" + UUID.randomUUID()), RDF.type, RDFS.Class);
        GraphVersion draft = graphStore.replaceDraft(tenant, project, graph, new AuditedActor(ownerId));
        return graphVersions.save(tenant, new GraphVersion(draft.id(), tenantId, project, draft.versionNumber(),
                status, draft.createdAt(), ownerId, null, null));
    }

    @Test
    @DisplayName("a draft is promoted into its own project's live schema; another project's member cannot, even"
            + " naming it from their own project")
    void a_draft_is_promoted_by_its_projects_editors_only() throws Exception {
        TenantContext tenant = new TenantContext(tenantId.toString());
        UUID alicesProject = createProjectAs(owner(), "alice-promote");
        UUID bobsProject = createProjectAs(JwtTestHelper.subject(bobSubject, tenantId), "bob-promote");
        GraphVersion draft = version(alicesProject, "DRAFT");

        mockMvc.perform(post("/api/graph/promote/{d}", draft.id()).with(JwtTestHelper.subject(bobSubject, tenantId)))
                .andExpect(status().isNotFound());
        assertThat(graphStore.currentVersion(tenant, alicesProject)).as("nothing was promoted").isNull();

        mockMvc.perform(post("/api/graph/promote/{d}", draft.id()).with(owner()))
                .andExpect(status().isOk());
        assertThat(graphStore.currentVersion(tenant, alicesProject).id()).isEqualTo(draft.id());
        assertThat(graphStore.currentVersion(tenant, bobsProject)).as("bob's project has no live schema").isNull();
    }

    @Test
    @DisplayName("rollback follows promote: a member of another project cannot, a member of the version's"
            + " project can, an owner can")
    void rollback_follows_the_promote_rule() throws Exception {
        String carolSubject = "carol-" + UUID.randomUUID().toString().substring(0, 8);
        new TenantSeeder(tenants, users, licenseAdmin).member(tenantId, carolSubject, "Carol", TenantRole.MEMBER);
        var carol = JwtTestHelper.subject(carolSubject, tenantId);
        var bob = JwtTestHelper.subject(bobSubject, tenantId);
        UUID carolsProject = createProjectAs(carol, "carol-schema");
        UUID bobsProject = createProjectAs(bob, "bob-schema");
        GraphVersion first = version(carolsProject, "HISTORICAL");
        GraphVersion second = version(carolsProject, "HISTORICAL");

        // The versions page reads the answer from the list rather than re-deriving the rule.
        assertThat(canRollBack(carol, carolsProject, first)).isTrue();
        assertThat(canRollBack(owner(), carolsProject, first)).isTrue();
        mockMvc.perform(get("/api/schema/versions").param("projectId", carolsProject.toString()).with(bob))
                .andExpect(status().isNotFound());
        // Bob names his own project: carol's versions are not in its history.
        String bobsList = mockMvc.perform(get("/api/schema/versions").param("projectId", bobsProject.toString())
                        .with(bob))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        assertThat(bobsList).doesNotContain(first.id().toString());

        TenantContext tenant = new TenantContext(tenantId.toString());
        mockMvc.perform(post("/api/schema/versions/{id}/rollback", first.id()).with(bob))
                .andExpect(status().isNotFound());
        mockMvc.perform(get("/api/schema/versions/{a}/diff/{b}", first.id(), second.id()).with(bob))
                .andExpect(status().isNotFound());
        assertThat(graphStore.currentVersion(tenant, carolsProject)).as("nothing was rolled back").isNull();

        mockMvc.perform(post("/api/schema/versions/{id}/rollback", first.id()).with(carol))
                .andExpect(status().isOk());
        mockMvc.perform(post("/api/schema/versions/{id}/rollback", second.id()).with(owner()))
                .andExpect(status().isOk());
        assertThat(graphStore.currentVersion(tenant, bobsProject)).as("bob's project is untouched").isNull();
    }

    @Test
    @DisplayName("a diff of two projects' versions is a 400, even for an owner who reads both")
    void a_cross_project_diff_is_refused() throws Exception {
        UUID one = createProjectAs(owner(), "diff-one");
        UUID two = createProjectAs(owner(), "diff-two");
        GraphVersion a = version(one, "HISTORICAL");
        GraphVersion b = version(two, "HISTORICAL");

        mockMvc.perform(get("/api/schema/versions/{a}/diff/{b}", a.id(), b.id()).with(owner()))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail", containsString("different projects")));
    }

    private boolean canRollBack(JwtRequestPostProcessor as, UUID project, GraphVersion version) throws Exception {
        String listing = mockMvc.perform(get("/api/schema/versions").param("projectId", project.toString()).with(as))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        List<Boolean> values = com.jayway.jsonpath.JsonPath.read(
                listing, "$[?(@.id == '" + version.id() + "')].canRollBack");
        assertThat(values).hasSize(1);
        return values.getFirst();
    }

    @Test
    @DisplayName("V42: an integration_model row cannot point at a project that does not exist")
    void integration_model_rows_need_a_real_project() {
        assertThatThrownBy(() -> jdbc.update(
                "INSERT INTO integration_model (id, tenant_id, project_id) VALUES (?, ?, ?)",
                UUID.randomUUID(), tenantId, UUID.randomUUID()))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    private UUID createProjectAs(
            org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.JwtRequestPostProcessor as,
            String name) throws Exception {
        String body = mockMvc.perform(post("/api/projects").with(as)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"" + name + "-" + UUID.randomUUID() + "\",\"description\":\"\"}"))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString();
        return UUID.fromString(com.jayway.jsonpath.JsonPath.read(body, "$.id"));
    }
}
