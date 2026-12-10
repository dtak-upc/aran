package edu.upc.dtak.aran.app.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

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
import edu.upc.dtak.aran.core.service.DatasetVersionService;
import edu.upc.dtak.aran.core.service.IntegrationModelService;
import edu.upc.dtak.aran.core.service.JobEventPublisher;
import edu.upc.dtak.aran.core.service.JobService;
import edu.upc.dtak.aran.core.service.ProjectService;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Executor;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

/**
 * One dataset walked from registered to live, reading {@code reach} from the dataset list route
 * at each step, against a real Fuseki: the reach compares the copy the ACTIVE graph pins with the
 * dataset row's, and only the production graph store writes the pins the query engine reads and
 * the version rows a draft is checked against.
 */
@DisplayName("GET /api/datasets: reach follows a dataset from not enrolled to live and through a new copy")
@TestPropertySource(properties = "aran.test.graph-store=fuseki")
// Its own Fuseki and graph-store property make a context no other class shares; see SchemaRollbackQueryIT.
@org.springframework.test.annotation.DirtiesContext
class DatasetReachIT extends BaseIntegrationTest {

    private static final String FUSEKI_PASSWORD = "test-only-" + UUID.randomUUID();

    private static final org.testcontainers.containers.GenericContainer<?> FUSEKI =
            new org.testcontainers.containers.GenericContainer<>("stain/jena-fuseki:5.1.0")
                    .withEnv("ADMIN_PASSWORD", FUSEKI_PASSWORD)
                    .withExposedPorts(3030)
                    .waitingFor(org.testcontainers.containers.wait.strategy.Wait.forHttp("/$/ping").forPort(3030)
                            .forStatusCode(200).withStartupTimeout(Duration.ofMinutes(2)));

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
    @Autowired private DatasetVersionService versionService;
    @Autowired private IntegrationModelService modelService;

    private final ObjectMapper json = new ObjectMapper();
    private final UUID tenantId = UUID.randomUUID();
    private final UUID userId = UUID.randomUUID();
    private final String subject = "reach-it-" + userId;

    @Test
    @DisplayName("not enrolled → not compiled → in draft → live → earlier copy → earlier copy, newest in the draft → live")
    void reachFollowsTheDataset() throws Exception {
        FakeLake.wire(lakeClient);
        when(licenseProvider.findFor(any(UUID.class))).thenAnswer(inv ->
                java.util.Optional.of(new edu.upc.dtak.aran.core.domain.LicenseEntitlements(
                        inv.getArgument(0), edu.upc.dtak.aran.core.domain.LicensePlan.ENTERPRISE,
                        edu.upc.dtak.aran.core.domain.LicenseStatus.ACTIVE,
                        Integer.MAX_VALUE, Integer.MAX_VALUE, null, null, Set.of(), null)));
        TenantContext tenant = new TenantContext(tenantId.toString());
        tenantRepository.save(new Tenant(tenantId, "reach-it-" + tenantId, "Reach IT", Instant.now()));
        userRepository.save(new User(userId, subject, subject + "@example.com", "Reach IT", Instant.now()));
        tenantRepository.saveMembership(new Membership(
                UUID.randomUUID(), userId, tenantId, TenantRole.OWNER, Instant.now()));
        graphStore.provision(tenant);
        AuthenticatedUser caller = new AuthenticatedUser(userId, subject, tenantId, TenantRole.OWNER);

        Project project = projectService.createProject(caller, "Reach IT", "desc", "PUBLIC", "#fff");
        DataRepository repo = dataRepositoryService.createRepository(caller, project.id(),
                new FileSystemRepository(UUID.randomUUID(), project.id(), tenantId, "Repo", "desc"));
        UUID people1 = register(caller, project, repo, "people1", "name\nAlice\nBob\n");
        UUID people2 = register(caller, project, repo, "people2", "name\nCarol\n");

        assertThat(reach(people1).get("state").asText()).isEqualTo("NOT_ENROLLED");

        String class1 = modelService.addSource(tenant, project.id(), people1).get(0).classIri();
        String class2 = modelService.addSource(tenant, project.id(), people2).get(0).classIri();
        assertThat(reach(people1).get("state").asText()).isEqualTo("NOT_COMPILED");

        modelService.addMapping(tenant, project.id(), MappingKinds.CLASS, class1, class2, "People", userId, null);
        modelService.addMapping(tenant, project.id(), MappingKinds.DATATYPE,
                class1 + "/name", class2 + "/name", "name", userId, null);
        UUID run1 = rebuild(tenant, project);
        JsonNode inDraft = reach(people1);
        assertThat(inDraft.get("state").asText()).isEqualTo("IN_DRAFT");
        assertThat(inDraft.get("draftVersionNumber").asInt()).isEqualTo(1);

        modelService.promoteRun(tenant, project.id(), run1, userId);
        JsonNode live = reach(people1);
        assertThat(live.get("state").asText()).isEqualTo("LIVE");
        assertThat(live.get("versionNumber").asInt()).isEqualTo(1);
        assertThat(json.convertValue(live.get("classes"), String[].class)).containsExactly("People");

        // A new copy of the same shape: the row moves, the ACTIVE graph's pin does not.
        versionService.uploadVersion(caller, project.id(), repo.id(), people1,
                "name\nAlice\nBob\nEve\n".getBytes(StandardCharsets.UTF_8), "text/csv", "people1.csv");
        JsonNode older = reach(people1);
        assertThat(older.get("state").asText()).isEqualTo("LIVE_OLDER_COPY");
        assertThat(older.get("versionNumber").asInt()).isEqualTo(1);
        assertThat(older.get("draftVersionNumber").isNull()).isTrue();
        assertThat(reach(people2).get("state").asText()).as("the other dataset's copy did not move").isEqualTo("LIVE");

        UUID run2 = rebuild(tenant, project);
        JsonNode rebuilt = reach(people1);
        assertThat(rebuilt.get("state").asText()).isEqualTo("LIVE_OLDER_COPY");
        assertThat(rebuilt.get("draftVersionNumber").asInt()).as("the draft already reads the new copy").isEqualTo(2);

        modelService.promoteRun(tenant, project.id(), run2, userId);
        JsonNode promoted = reach(people1);
        assertThat(promoted.get("state").asText()).isEqualTo("LIVE");
        assertThat(promoted.get("versionNumber").asInt()).isEqualTo(2);
    }

    private UUID register(AuthenticatedUser caller, Project project, DataRepository repo, String name, String csv) {
        DatasetRegistration reg = datasetService.registerDatasetWithFile(caller, project.id(), repo.id(),
                new Dataset(UUID.randomUUID(), repo.id(), name, "desc"),
                csv.getBytes(StandardCharsets.UTF_8), "text/csv", name + ".csv");
        return reg.dataset().id();
    }

    private UUID rebuild(TenantContext tenant, Project project) {
        Map<String, String> compiled = modelService.rebuildToDraft(tenant, project.id(), userId);
        return UUID.fromString(compiled.get("integrationRunId"));
    }

    /** The dataset's {@code reach} as the list route answers it. */
    private JsonNode reach(UUID datasetId) throws Exception {
        JsonNode list = json.readTree(mockMvc.perform(get("/api/datasets")
                        .with(JwtTestHelper.subject(subject, tenantId)))
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8));
        for (JsonNode d : list) {
            if (d.get("id").asText().equals(datasetId.toString())) {
                return d.get("reach");
            }
        }
        throw new AssertionError("dataset " + datasetId + " is not listed: " + list);
    }
}
