package edu.upc.dtak.aran.app.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.app.BaseIntegrationTest;
import edu.upc.dtak.aran.app.JwtTestHelper;
import edu.upc.dtak.aran.app.testsupport.FakeLake;
import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRegistration;
import edu.upc.dtak.aran.core.domain.FileSystemRepository;
import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.JobRepository;
import edu.upc.dtak.aran.core.domain.LakeClient;
import edu.upc.dtak.aran.core.domain.MappingKinds;
import edu.upc.dtak.aran.core.domain.Membership;
import edu.upc.dtak.aran.core.domain.Project;
import edu.upc.dtak.aran.core.domain.Tenant;
import edu.upc.dtak.aran.core.domain.TenantRepository;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.domain.User;
import edu.upc.dtak.aran.core.domain.UserRepository;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.service.DataRepositoryService;
import edu.upc.dtak.aran.core.service.DatasetService;
import edu.upc.dtak.aran.core.service.IntegrationModelService;
import edu.upc.dtak.aran.core.service.JobEventPublisher;
import edu.upc.dtak.aran.core.service.JobService;
import edu.upc.dtak.aran.core.service.ProjectService;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Executor;
import org.apache.jena.rdf.model.Model;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.http.MediaType;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.wait.strategy.Wait;

/**
 * A rollback, end to end against a real Fuseki: the production graph store writes the active
 * graph the query engine reads, and Postgres holds the version rows the history shows. Every other
 * application test runs an in-memory graph store with its own version list, so it cannot see the
 * two stores disagree. Two versions are promoted (the second adds a class), the first is rolled
 * back to through its route, and the query route must then answer the first version's class with
 * its rows and refuse the second's.
 */
@DisplayName("Rollback: the query route reads the version the history calls ACTIVE")
@TestPropertySource(properties = "aran.test.graph-store=fuseki")
// Its own Fuseki and graph-store property make a context no other class shares. Cached, it would
// keep its heap and connections after the class stops Fuseki, and later classes' contexts then
// fail to load for want of heap, as KeycloakProxyIT's did.
@org.springframework.test.annotation.DirtiesContext
class SchemaRollbackQueryIT extends BaseIntegrationTest {

    /** Throwaway: the container lives only for this class. */
    private static final String FUSEKI_PASSWORD = "test-only-" + UUID.randomUUID();

    private static final GenericContainer<?> FUSEKI = new GenericContainer<>("stain/jena-fuseki:5.1.0")
            .withEnv("ADMIN_PASSWORD", FUSEKI_PASSWORD)
            .withExposedPorts(3030)
            .waitingFor(Wait.forHttp("/$/ping").forPort(3030).forStatusCode(200)
                    .withStartupTimeout(Duration.ofMinutes(2)));

    @DynamicPropertySource
    static void fuseki(DynamicPropertyRegistry registry) {
        if (!FUSEKI.isRunning()) {
            FUSEKI.start();
        }
        registry.add("aran.fuseki.base-url",
                () -> "http://" + FUSEKI.getHost() + ":" + FUSEKI.getMappedPort(3030));
        registry.add("aran.fuseki.username", () -> "admin");
        registry.add("aran.fuseki.password", () -> FUSEKI_PASSWORD);
    }

    @AfterAll
    static void stopFuseki() {
        FUSEKI.stop();
    }

    /** Runs a job on its own thread and waits for it, as the other end-to-end tests do. */
    @TestConfiguration
    static class AwaitedJobConfig {
        @Bean
        @Primary
        JobService awaitedJobService(JobRepository jobRepository, JobEventPublisher publisher) {
            Executor awaitedOffThread = task -> {
                Thread worker = new Thread(task, "test-job-worker");
                worker.start();
                try {
                    worker.join();
                } catch (InterruptedException ex) {
                    Thread.currentThread().interrupt();
                    throw new IllegalStateException("interrupted while awaiting the job", ex);
                }
            };
            return new JobService(jobRepository, awaitedOffThread, publisher);
        }
    }

    @MockitoBean private edu.upc.dtak.aran.core.licensing.LicenseProvider licenseProvider;
    @MockitoBean private LakeClient lakeClient;

    @Autowired private MockMvc mockMvc;
    @Autowired private GraphStore graphStore;
    @Autowired private TenantRepository tenantRepository;
    @Autowired private UserRepository userRepository;
    @Autowired private ProjectService projectService;
    @Autowired private DataRepositoryService dataRepositoryService;
    @Autowired private DatasetService datasetService;
    @Autowired private IntegrationModelService modelService;

    private final ObjectMapper json = new ObjectMapper();
    private final UUID tenantId = UUID.randomUUID();
    private final UUID userId = UUID.randomUUID();
    private final String subject = "rollback-it-" + userId;

    @Test
    @DisplayName("after a rollback to v1, v1's class answers with its rows and v2's class is refused")
    void rollback_is_what_queries_read() throws Exception {
        assertThat(graphStore.getClass().getSimpleName())
                .as("this test is only worth running against the production graph store")
                .isEqualTo("FusekiGraphStoreAdapter");
        FakeLake.wire(lakeClient);
        when(licenseProvider.findFor(any(UUID.class))).thenAnswer(inv ->
                java.util.Optional.of(new edu.upc.dtak.aran.core.domain.LicenseEntitlements(
                        inv.getArgument(0), edu.upc.dtak.aran.core.domain.LicensePlan.ENTERPRISE,
                        edu.upc.dtak.aran.core.domain.LicenseStatus.ACTIVE,
                        Integer.MAX_VALUE, Integer.MAX_VALUE, null, null, Set.of(), null)));
        TenantContext tenant = new TenantContext(tenantId.toString());
        tenantRepository.save(new Tenant(tenantId, "rollback-it-" + tenantId, "Rollback IT", Instant.now()));
        userRepository.save(new User(userId, subject, subject + "@example.com", "Rollback IT", Instant.now()));
        tenantRepository.saveMembership(new Membership(
                UUID.randomUUID(), userId, tenantId, TenantRole.OWNER, Instant.now()));
        graphStore.provision(tenant);
        AuthenticatedUser caller = new AuthenticatedUser(userId, subject, tenantId, TenantRole.OWNER);

        Project project = projectService.createProject(caller, "Rollback IT", "desc", "PUBLIC", "#fff");
        DataRepository repo = dataRepositoryService.createRepository(caller, project.id(),
                new FileSystemRepository(UUID.randomUUID(), project.id(), tenantId, "Repo", "desc"));

        // v1: one integrated class, People, from two sources.
        alignPair(tenant, caller, project, repo, "people", "People", "name",
                "name\nAlice\nBob\n", "name\nCarol\nDave\n");
        GraphVersion v1 = rebuildAndPromote(tenant, project);

        // v2: the same model plus a second class, Pets.
        alignPair(tenant, caller, project, repo, "pets", "Pets", "petname",
                "petname\nRex\n", "petname\nTom\n");
        GraphVersion v2 = rebuildAndPromote(tenant, project);
        assertThat(runOql(project.id(), "SELECT Pets.petname FROM Pets").getResponse().getStatus())
                .as("v2 is active and has Pets").isEqualTo(200);

        mockMvc.perform(post("/api/schema/versions/{id}/rollback", v1.id())
                        .with(JwtTestHelper.subject(subject, tenantId)))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.status().isOk());

        // The query route reads v1's shape and v1's rows ...
        MvcResult people = runOql(project.id(), "SELECT People.name FROM People");
        assertThat(people.getResponse().getStatus()).isEqualTo(200);
        assertThat(namesOf(people)).containsExactlyInAnyOrder("Alice", "Bob", "Carol", "Dave");
        // ... and refuses the class only v2 had.
        MvcResult pets = runOql(project.id(), "SELECT Pets.petname FROM Pets");
        assertThat(pets.getResponse().getStatus()).isEqualTo(422);
        assertThat(pets.getResponse().getContentAsString(StandardCharsets.UTF_8)).contains("Pets");

        // The history and the graph queries read agree: one ACTIVE row, a new version number,
        // and the active graph is that row's version graph, which is v1's shape.
        JsonNode versions = json.readTree(mockMvc.perform(get("/api/schema/versions").param("projectId", project.id().toString())
                        .with(JwtTestHelper.subject(subject, tenantId)))
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8));
        List<JsonNode> active = new ArrayList<>();
        versions.forEach(v -> {
            if ("ACTIVE".equals(v.get("status").asText())) {
                active.add(v);
            }
        });
        assertThat(active).hasSize(1);
        UUID activeId = UUID.fromString(active.get(0).get("id").asText());
        assertThat(activeId).isNotIn(v1.id(), v2.id());
        assertThat(active.get(0).get("notes").asText()).isEqualTo("Rollback to version " + v1.versionNumber());
        assertThat(graphStore.currentVersion(tenant, project.id()).id()).isEqualTo(activeId);
        Model activeGraph = graphStore.query(tenant,
                "CONSTRUCT { ?s ?p ?o } WHERE { GRAPH <" + edu.upc.dtak.aran.core.domain.SchemaGraphs.active(project.id())
                        + "> { ?s ?p ?o } }");
        assertThat(activeGraph.isIsomorphicWith(graphStore.readVersion(tenant, activeId)))
                .as("the active graph is the ACTIVE row's version graph").isTrue();
        assertThat(activeGraph.isIsomorphicWith(graphStore.readVersion(tenant, v1.id())))
                .as("and that is v1's shape").isTrue();
    }

    /** Two one-column CSV sources aligned into one integrated class, with their one column. */
    private void alignPair(TenantContext tenant, AuthenticatedUser caller, Project project,
                           DataRepository repo, String prefix, String label, String column,
                           String csv1, String csv2) {
        String class1 = enrol(tenant, caller, project, repo, prefix + "1", csv1);
        String class2 = enrol(tenant, caller, project, repo, prefix + "2", csv2);
        modelService.addMapping(tenant, project.id(), MappingKinds.CLASS, class1, class2, label, userId, null);
        modelService.addMapping(tenant, project.id(), MappingKinds.DATATYPE,
                class1 + "/" + column, class2 + "/" + column, column, userId, null);
    }

    private String enrol(TenantContext tenant, AuthenticatedUser caller, Project project,
                         DataRepository repo, String name, String csv) {
        DatasetRegistration reg = datasetService.registerDatasetWithFile(caller, project.id(), repo.id(),
                new Dataset(UUID.randomUUID(), repo.id(), name, "desc"),
                csv.getBytes(StandardCharsets.UTF_8), "text/csv", name + ".csv");
        return modelService.addSource(tenant, project.id(), reg.dataset().id()).get(0).classIri();
    }

    private GraphVersion rebuildAndPromote(TenantContext tenant, Project project) {
        Map<String, String> compiled = modelService.rebuildToDraft(tenant, project.id(), userId);
        UUID runId = UUID.fromString(compiled.get("integrationRunId"));
        return modelService.promoteRun(tenant, project.id(), runId, userId);
    }

    private MvcResult runOql(UUID projectId, String oql) throws Exception {
        String body = json.writeValueAsString(Map.of("operation", "run-oql",
                "parameters", Map.of("oql", oql, "projectId", projectId.toString())));
        return mockMvc.perform(post("/api/operators/{operatorId}/invoke", "query-engine")
                        .with(JwtTestHelper.subject(subject, tenantId))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andReturn();
    }

    private List<String> namesOf(MvcResult result) throws Exception {
        JsonNode payload = json.readTree(json.readTree(
                result.getResponse().getContentAsString(StandardCharsets.UTF_8)).get("data").get("result").asText());
        List<String> names = new ArrayList<>();
        payload.get("rows").forEach(row -> names.add(row.get(0).asText()));
        return names;
    }
}
