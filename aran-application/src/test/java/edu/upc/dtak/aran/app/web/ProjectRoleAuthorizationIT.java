package edu.upc.dtak.aran.app.web;

import edu.upc.dtak.aran.app.BaseIntegrationTest;
import edu.upc.dtak.aran.app.JwtTestHelper;
import edu.upc.dtak.aran.app.testsupport.TenantSeeder;
import edu.upc.dtak.aran.core.domain.ApiTokenScope;
import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.AuditedActor;
import edu.upc.dtak.aran.core.domain.FileSystemRepository;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.GraphVersionPort;
import edu.upc.dtak.aran.core.testing.InMemoryGraphStore;
import edu.upc.dtak.aran.core.domain.Job;
import edu.upc.dtak.aran.core.domain.JobRepository;
import edu.upc.dtak.aran.core.domain.LicensePlan;
import edu.upc.dtak.aran.core.domain.TenantRepository;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.domain.UserRepository;
import edu.upc.dtak.aran.core.licensing.LicenseAdminPort;
import edu.upc.dtak.aran.core.service.ApiTokenService;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.request.RequestPostProcessor;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsString;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Project roles across every controller family: for each, one read and one change, tried as a
 * viewer of the project, as a tenant member outside it and as an organization owner who is not
 * a member. A viewer and the owner read; neither may change (403 {@code PROJECT_ROLE_REQUIRED});
 * the outsider is told the project does not exist (404) either way, so a refusal never confirms
 * that a project exists to someone who cannot read it.
 */
// The cube routes exist only where the deployment enabled them; without this the cube rows would
// pass on "no such route" rather than on the project gate.
@org.springframework.test.context.TestPropertySource(properties = "aran.cubes.enabled=true")
@DisplayName("Project roles — a viewer and an outside owner read, only editors change, outsiders see nothing")
class ProjectRoleAuthorizationIT extends BaseIntegrationTest {

    @Autowired MockMvc mockMvc;
    @Autowired TenantRepository tenants;
    @Autowired UserRepository users;
    @Autowired LicenseAdminPort licenseAdmin;
    @Autowired DataRepositoryRepository repositories;
    @Autowired DatasetRepository datasets;
    @Autowired JobRepository jobs;
    @Autowired ApiTokenService apiTokens;
    @Autowired GraphVersionPort graphVersions;
    @Autowired InMemoryGraphStore graphStore;

    private UUID tenantId;
    private UUID viewerId;
    private String adaSubject;
    private String vicSubject;
    private String nelSubject;
    private String olgaSubject;
    private UUID project;
    private DataRepository repo;
    private Dataset dataset;
    private Job job;

    @BeforeEach
    void setUp() throws Exception {
        TenantSeeder seeder = new TenantSeeder(tenants, users, licenseAdmin);
        TenantSeeder.Seeded seeded = seeder.tenant("roles", "Roles", LicensePlan.PRO);
        tenantId = seeded.tenantId();
        adaSubject = "ada-" + seeded.suffix();
        vicSubject = "vic-" + seeded.suffix();
        nelSubject = "nel-" + seeded.suffix();
        olgaSubject = "olga-" + seeded.suffix();
        seeder.member(tenantId, adaSubject, "Ada Admin", TenantRole.MEMBER);
        viewerId = seeder.member(tenantId, vicSubject, "Vic Viewer", TenantRole.MEMBER).user().id();
        seeder.member(tenantId, nelSubject, "Nel Outsider", TenantRole.MEMBER);
        seeder.member(tenantId, olgaSubject, "Olga Owner", TenantRole.OWNER);

        // Ada, a plain member, creates the project, so the organization owner is not in it.
        String body = mockMvc.perform(post("/api/projects").with(as(adaSubject))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"roles-" + UUID.randomUUID() + "\",\"description\":\"\"}"))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString();
        project = UUID.fromString(com.jayway.jsonpath.JsonPath.read(body, "$.id"));
        mockMvc.perform(post("/api/projects/{p}/members", project).with(as(adaSubject))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"userId\":\"" + viewerId + "\",\"role\":\"VIEWER\"}"))
                .andExpect(status().isCreated());

        TenantContext tenant = seeded.context();
        repo = repositories.save(tenant, new FileSystemRepository(UUID.randomUUID(), project, tenantId, "uploads", ""));
        dataset = datasets.save(tenant, new Dataset(UUID.randomUUID(), repo.id(), "payroll", "",
                "snap-" + UUID.randomUUID()));
        job = jobs.save(tenant, Job.pending(UUID.randomUUID(), tenantId, project, "model:compile", Map.of(), null,
                Instant.now()));
    }

    private RequestPostProcessor as(String subject) {
        return JwtTestHelper.subject(subject, tenantId);
    }

    private ResultActions send(MockHttpServletRequestBuilder request, RequestPostProcessor who) throws Exception {
        return mockMvc.perform(request.with(who));
    }

    private static MockHttpServletRequestBuilder json(MockHttpServletRequestBuilder request, String body) {
        return request.contentType(MediaType.APPLICATION_JSON).content(body);
    }

    /** What a refused change must look like for someone who reads the project. */
    private static void refusedChange(ResultActions result) throws Exception {
        result.andExpect(status().isForbidden())
                .andExpect(jsonPath("$.errorCode").value("PROJECT_ROLE_REQUIRED"))
                .andExpect(jsonPath("$.detail", containsString("editor role")));
    }

    private int statusOf(ResultActions result) {
        return result.andReturn().getResponse().getStatus();
    }

    /** One family's read and change, tried as the three callers. */
    private void family(String name, MockHttpServletRequestBuilder read,
                        java.util.function.Supplier<MockHttpServletRequestBuilder> change) throws Exception {
        assertThat(statusOf(send(read, as(vicSubject)))).as("%s read as a viewer", name).isEqualTo(200);
        assertThat(statusOf(send(read, as(olgaSubject)))).as("%s read as an outside owner", name).isEqualTo(200);
        assertThat(statusOf(send(read, as(nelSubject)))).as("%s read as an outsider", name).isEqualTo(404);
        refusedChange(send(change.get(), as(vicSubject)));
        refusedChange(send(change.get(), as(olgaSubject)));
        assertThat(statusOf(send(change.get(), as(nelSubject)))).as("%s change as an outsider", name).isEqualTo(404);
    }

    @Test
    @DisplayName("project: reading it, and managing its members, which needs the admin role")
    void project() throws Exception {
        for (String who : List.of(vicSubject, olgaSubject)) {
            send(get("/api/projects/{p}", project), as(who)).andExpect(status().isOk());
            send(get("/api/projects/{p}/members", project), as(who)).andExpect(status().isOk());
        }
        send(get("/api/projects/{p}", project), as(vicSubject)).andExpect(jsonPath("$.myRole").value("VIEWER"));
        send(get("/api/projects/{p}", project), as(olgaSubject))
                .andExpect(jsonPath("$.myRole").value("OWNER_NOT_MEMBER"));
        send(get("/api/projects/{p}", project), as(nelSubject)).andExpect(status().isNotFound());
        send(get("/api/projects/{p}/members", project), as(nelSubject)).andExpect(status().isNotFound());

        send(delete("/api/projects/{p}/members/{u}", project, viewerId), as(vicSubject))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.errorCode").value("PROJECT_ROLE_REQUIRED"))
                .andExpect(jsonPath("$.detail", containsString("admin role")));
        send(delete("/api/projects/{p}/members/{u}", project, viewerId), as(nelSubject))
                .andExpect(status().isNotFound());
        // An owner manages the members of a project it is not in.
        send(delete("/api/projects/{p}/members/{u}", project, viewerId), as(olgaSubject))
                .andExpect(status().isNoContent());
    }

    @Test
    @DisplayName("repositories and datasets: list, and delete")
    void repositoriesAndDatasets() throws Exception {
        family("repositories", get("/api/projects/{p}/repositories", project),
                () -> delete("/api/projects/{p}/repositories/{r}", project, repo.id()));
        family("datasets", get("/api/projects/{p}/repositories/{r}/datasets", project, repo.id()),
                () -> delete("/api/projects/{p}/repositories/{r}/datasets/{d}", project, repo.id(), dataset.id()));
        assertThat(datasets.findById(new TenantContext(tenantId.toString()), dataset.id()))
                .as("nothing was deleted").isPresent();
    }

    @Test
    @DisplayName("model: read it, and compile it")
    void model() throws Exception {
        family("model", get("/api/projects/{p}/model", project),
                () -> post("/api/projects/{p}/model/compile", project));
    }

    @Test
    @DisplayName("products: list, and create")
    void products() throws Exception {
        family("products", get("/api/projects/{p}/products", project),
                () -> json(post("/api/projects/{p}/products", project),
                        "{\"name\":\"p\",\"description\":\"\",\"oql\":\"SELECT X.a FROM X\"}"));
    }

    @Test
    @DisplayName("cubes: list, and delete")
    void cubes() throws Exception {
        family("cubes", get("/api/projects/{p}/cubes", project),
                () -> delete("/api/projects/{p}/cubes/{c}", project, UUID.randomUUID()));
    }

    @Test
    @DisplayName("worksheets are personal: anyone who reads the project lists and saves their own, an outsider neither")
    void worksheets() throws Exception {
        String sheet = "{\"title\":\"mine\",\"tabs\":[{\"id\":\"tab-1\",\"title\":\"T\",\"lang\":\"oql\","
                + "\"oql\":\"SELECT X.a FROM X\",\"sql\":\"\"}]}";
        for (String who : List.of(vicSubject, olgaSubject)) {
            send(get("/api/projects/{p}/worksheets", project), as(who)).andExpect(status().isOk());
            send(json(post("/api/projects/{p}/worksheets", project), sheet), as(who))
                    .andExpect(status().isCreated());
        }
        send(get("/api/projects/{p}/worksheets", project), as(nelSubject)).andExpect(status().isNotFound());
        send(json(post("/api/projects/{p}/worksheets", project), sheet), as(nelSubject))
                .andExpect(status().isNotFound());
    }

    @Test
    @DisplayName("operator API: a query-engine read passes the gate, a profile is a change")
    void operatorApi() throws Exception {
        String read = "{\"operation\":\"check-oql\",\"parameters\":{\"oql\":\"SELECT X.a FROM X\",\"projectId\":\""
                + project + "\"}}";
        for (String who : List.of(vicSubject, olgaSubject)) {
            assertThat(statusOf(send(json(post("/api/operators/query-engine/invoke"), read), as(who))))
                    .as("a read past the project gate").isNotIn(403, 404);
        }
        send(json(post("/api/operators/query-engine/invoke"), read), as(nelSubject))
                .andExpect(status().isNotFound());

        String profile = "{\"operation\":\"profile\",\"parameters\":{\"datasetId\":\"" + dataset.id() + "\"}}";
        for (String route : List.of("invoke", "submit")) {
            refusedChange(send(json(post("/api/operators/profiling/" + route), profile), as(vicSubject)));
            refusedChange(send(json(post("/api/operators/profiling/" + route), profile), as(olgaSubject)));
            send(json(post("/api/operators/profiling/" + route), profile), as(nelSubject))
                    .andExpect(status().isNotFound());
        }
    }

    @Test
    @DisplayName("schema: the version list, a version's graph, a dataset's graph and an export are read by a viewer"
            + " and an outside owner, hidden from an outsider; promote and rollback need the editor role")
    void schema() throws Exception {
        TenantContext tenant = new TenantContext(tenantId.toString());
        org.apache.jena.rdf.model.Model graph = org.apache.jena.rdf.model.ModelFactory.createDefaultModel();
        graph.add(graph.createResource("http://example.org/C"), org.apache.jena.vocabulary.RDF.type,
                org.apache.jena.vocabulary.RDFS.Class);
        // The graph in the in-memory store, the row in the port: the routes read both.
        GraphVersion draft = graphVersions.save(tenant,
                graphStore.replaceDraft(tenant, project, graph, new AuditedActor(viewerId)));
        GraphVersion historical = graphVersions.save(tenant, new GraphVersion(UUID.randomUUID(), tenantId, project,
                draft.versionNumber() + 1, "HISTORICAL", Instant.now(), viewerId, Instant.now(), null));
        String export = "{\"projectId\":\"" + project + "\",\"oql\":\"SELECT X.a FROM X\",\"format\":\"csv\"}";

        for (String who : List.of(vicSubject, olgaSubject)) {
            send(get("/api/schema/versions").param("projectId", project.toString()), as(who))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$[?(@.id == '" + draft.id() + "')]").exists());
            send(get("/api/graph/schema/{v}", draft.id()), as(who)).andExpect(status().isOk());
            send(get("/api/schema/versions/{a}/diff/{b}", draft.id(), draft.id()), as(who))
                    .andExpect(status().isOk());
            send(get("/api/graph/source/{d}", dataset.id()), as(who)).andExpect(status().isOk());
            assertThat(statusOf(send(json(post("/api/query/export"), export), as(who))))
                    .as("an export past the project gate").isNotIn(403, 404);
        }
        send(get("/api/schema/versions").param("projectId", project.toString()), as(nelSubject))
                .andExpect(status().isNotFound());
        send(get("/api/graph/schema/{v}", draft.id()), as(nelSubject)).andExpect(status().isNotFound());
        send(get("/api/schema/versions/{a}/diff/{b}", draft.id(), draft.id()), as(nelSubject))
                .andExpect(status().isNotFound());
        send(get("/api/graph/source/{d}", dataset.id()), as(nelSubject)).andExpect(status().isNotFound());
        send(json(post("/api/query/export"), export), as(nelSubject)).andExpect(status().isNotFound());

        // A viewer changes nothing: the promote names the role; the rollback is refused too.
        refusedChange(send(post("/api/graph/promote/{d}", draft.id()), as(vicSubject)));
        refusedChange(send(post("/api/schema/versions/{id}/rollback", historical.id()), as(vicSubject)));
        send(post("/api/graph/promote/{d}", draft.id()), as(nelSubject)).andExpect(status().isNotFound());
        send(post("/api/schema/versions/{id}/rollback", historical.id()), as(nelSubject))
                .andExpect(status().isNotFound());
        assertThat(graphStore.currentVersion(tenant, project)).as("nothing was promoted or restored").isNull();

        // The admin who made the project promotes its draft into it.
        send(post("/api/graph/promote/{d}", draft.id()), as(adaSubject)).andExpect(status().isOk());
        assertThat(graphStore.currentVersion(tenant, project).id()).isEqualTo(draft.id());
    }

    @Test
    @DisplayName("jobs: the project's jobs are read by a viewer and an outside owner, and hidden from an outsider")
    void jobs() throws Exception {
        for (String who : List.of(vicSubject, olgaSubject)) {
            send(get("/api/jobs").param("projectId", project.toString()), as(who))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$[0].id").value(job.id().toString()));
            send(get("/api/jobs/{id}", job.id()), as(who)).andExpect(status().isOk());
        }
        send(get("/api/jobs").param("projectId", project.toString()), as(nelSubject))
                .andExpect(status().isNotFound());
        send(get("/api/jobs/{id}", job.id()), as(nelSubject)).andExpect(status().isNotFound());
    }

    @Test
    @DisplayName("activity: a viewer sees the project's lines, an outsider none")
    void activity() throws Exception {
        String asViewer = send(get("/api/activity").param("projectId", project.toString()), as(vicSubject))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        List<String> viewerTargets = com.jayway.jsonpath.JsonPath.read(asViewer, "$.events[*].targetId");
        assertThat(viewerTargets).isNotEmpty().allMatch(project.toString()::equals);

        String asOutsider = send(get("/api/activity").param("projectId", project.toString()), as(nelSubject))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        List<String> outsiderTargets = com.jayway.jsonpath.JsonPath.read(asOutsider, "$.events[*].targetId");
        assertThat(outsiderTargets).isEmpty();
    }

    @Test
    @DisplayName("tokens: a viewer's READ token reads; a viewer's FULL token is refused a change with PROJECT_ROLE_REQUIRED")
    void viewerTokens() throws Exception {
        TenantContext tenant = new TenantContext(tenantId.toString());
        String read = apiTokens.create(tenant, viewerId, "notebook", ApiTokenScope.READ, null).secret();
        String full = apiTokens.create(tenant, viewerId, "script", ApiTokenScope.FULL, null).secret();

        mockMvc.perform(get("/api/projects/{p}/model", project).header("Authorization", "Bearer " + read))
                .andExpect(status().isOk());
        mockMvc.perform(get("/api/projects/{p}/model", project).header("Authorization", "Bearer " + full))
                .andExpect(status().isOk());
        refusedChange(mockMvc.perform(post("/api/projects/{p}/model/compile", project)
                .header("Authorization", "Bearer " + full)));
        refusedChange(mockMvc.perform(json(post("/api/projects/{p}/products", project),
                        "{\"name\":\"p\",\"description\":\"\",\"oql\":\"SELECT X.a FROM X\"}")
                .header("Authorization", "Bearer " + full)));
    }
}
