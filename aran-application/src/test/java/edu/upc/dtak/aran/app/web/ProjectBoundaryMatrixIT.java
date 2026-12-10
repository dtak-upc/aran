package edu.upc.dtak.aran.app.web;

import edu.upc.dtak.aran.app.BaseIntegrationTest;
import edu.upc.dtak.aran.app.JwtTestHelper;
import edu.upc.dtak.aran.app.testsupport.FakeLake;
import edu.upc.dtak.aran.app.testsupport.TenantSeeder;
import edu.upc.dtak.aran.core.domain.NxVocab;
import edu.upc.dtak.aran.core.domain.ApiTokenScope;
import edu.upc.dtak.aran.core.domain.DataProduct;
import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRegistration;
import edu.upc.dtak.aran.core.domain.FileSystemRepository;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.GraphVersionPort;
import edu.upc.dtak.aran.core.domain.JobRepository;
import edu.upc.dtak.aran.core.domain.LakeClient;
import edu.upc.dtak.aran.core.domain.LicenseEntitlements;
import edu.upc.dtak.aran.core.domain.LicensePlan;
import edu.upc.dtak.aran.core.domain.LicenseStatus;
import edu.upc.dtak.aran.core.domain.MappingKinds;
import edu.upc.dtak.aran.core.domain.ModelMapping;
import edu.upc.dtak.aran.core.domain.TenantRepository;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.domain.UserRepository;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.licensing.LicenseAdminPort;
import edu.upc.dtak.aran.core.licensing.LicenseProvider;
import edu.upc.dtak.aran.core.service.ApiTokenService;
import edu.upc.dtak.aran.core.service.DataProductService;
import edu.upc.dtak.aran.core.service.DataRepositoryService;
import edu.upc.dtak.aran.core.service.DatasetService;
import edu.upc.dtak.aran.core.service.IntegrationModelService;
import edu.upc.dtak.aran.core.service.JobEventPublisher;
import edu.upc.dtak.aran.core.service.JobService;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.concurrent.Executor;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.request.RequestPostProcessor;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

/**
 * The project boundary, door by door and caller by caller, asserted from one table.
 *
 * <p>Two projects of one organisation, Alpha and Beta, each publish a schema with a class of the
 * same name, {@code People}, over different rows, and one materialised product of the same name.
 * Every caller tries one read and, where the door has one, one change on Alpha through every
 * door: the project REST families, the operator API, the query export, the version and graph
 * routes, jobs, activity and the dashboard, JDBC through the real Avatica driver, and Iceberg
 * with a warehouse. The expected answer of each cell is in {@link #EXPECTED}; the test runs every
 * cell, then fails once with every cell that disagreed, so a reader sees the whole boundary
 * rather than its first crack.
 *
 * <p>A JDBC or Iceberg client authenticates with a token, so a person signed in through the
 * browser is represented there by a READ token of their own.
 *
 * <p>The Beta rows read the other project side by side over REST, JDBC and Iceberg: the same
 * class and product names answer each project's own rows, and only to its readers.
 */
@DisplayName("Project boundary — every caller against every door of a project, from one table")
class ProjectBoundaryMatrixIT extends BaseIntegrationTest {

    /** Runs a job on its own thread and joins it, so a bootstrap is done when registration returns. */
    @TestConfiguration
    static class DirectExecutorJobConfig {
        @Bean
        @Primary
        JobService directJobService(JobRepository jobRepository, JobEventPublisher publisher) {
            Executor awaitedOffThread = task -> {
                Thread worker = new Thread(task, "matrix-job-worker");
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

    /** The callers, in the table's column order. */
    private static final List<String> CALLERS = List.of(
            "nonMember", "viewer", "editor", "admin", "outsideOwner",
            "viewerRead", "viewerFull", "editorFull", "otherOrg");

    /**
     * What each caller gets from each cell, in {@link #CALLERS} order.
     *
     * <ul>
     *   <li>{@code ok} — answered, with Alpha's data (or, on a Beta row, Beta's)</li>
     *   <li>{@code pass} — a change the project gate let through: done, or refused for its content
     *       (400, 409 or 422), never for who asked; the gate's own 400s never count</li>
     *   <li>{@code 404} — the project, or the thing in it, does not exist for this caller</li>
     *   <li>{@code none} — answered, with nothing of the project</li>
     *   <li>{@code gone} — JDBC: the catalog does not exist for this caller</li>
     *   <li>{@code role} — 403 {@code PROJECT_ROLE_REQUIRED}</li>
     *   <li>{@code ro} — 403: the token is read-only (the refusal a READ token always had)</li>
     *   <li>{@code adm} — 403: a token cannot reach an administrative route</li>
     *   <li>{@code same} — an id of Beta's, named under Alpha, answers in the status and the words
     *       of an id that names nothing: a second sentence would confirm it exists</li>
     * </ul>
     *
     * Worksheets are personal: a viewer saves their own, so its change row reads like a read. The
     * changing operation is {@code drift-probe}, which every caller past the gate gets refused for
     * its content (Alpha's datasets are uploads, not live tables); what the row shows is who gets
     * that far. The dashboard row is {@code ok} when the summary counts exactly the projects the
     * caller reads.
     */
    private static final Map<String, String> EXPECTED = table(
            //                                      nonMem viewer editor admin owner vRead vFull eFull other
            "jdbc: catalogs list Alpha",            "none  ok     ok     ok    ok    ok    ok    ok    none",
            "jdbc: graph statement",                "gone  ok     ok     ok    ok    ok    ok    ok    gone",
            "jdbc: products statement",             "gone  ok     ok     ok    ok    ok    ok    ok    gone",
            "jdbc: sources statement",              "gone  ok     ok     ok    ok    ok    ok    ok    gone",
            "jdbc: Beta's graph by name",           "ok    gone   gone   gone  ok    gone  gone  gone  gone",
            "iceberg: config",                      "404   ok     ok     ok    ok    ok    ok    ok    404",
            "iceberg: list tables",                 "404   ok     ok     ok    ok    ok    ok    ok    404",
            "iceberg: load table",                  "404   ok     ok     ok    ok    ok    ok    ok    404",
            "iceberg: data file",                   "404   ok     ok     ok    ok    ok    ok    ok    404",
            "iceberg: Beta's table",                "ok    404    404    404   ok    404   404   404   404",

            "project: read",                        "404   ok     ok     ok    ok    ok    ok    ok    404",
            "members: read",                        "404   ok     ok     ok    ok    ok    ok    ok    404",
            "repositories: read",                   "404   ok     ok     ok    ok    ok    ok    ok    404",
            "datasets: read",                       "404   ok     ok     ok    ok    ok    ok    ok    404",
            "model: read",                          "404   ok     ok     ok    ok    ok    ok    ok    404",
            "products: read",                       "404   ok     ok     ok    ok    ok    ok    ok    404",
            "worksheets: read",                     "404   ok     ok     ok    ok    ok    ok    ok    404",
            "operators: catalog",                   "404   ok     ok     ok    ok    ok    ok    ok    404",
            "export: Alpha",                        "404   ok     ok     ok    ok    ok    ok    ok    404",
            "export: Beta",                         "ok    404    404    404   ok    404   404   404   404",
            "versions: list",                       "404   ok     ok     ok    ok    ok    ok    ok    404",
            "versions: get",                        "404   ok     ok     ok    ok    ok    ok    ok    404",
            "versions: diff",                       "404   ok     ok     ok    ok    ok    ok    ok    404",
            "versions: promote impact",             "404   ok     ok     ok    ok    ok    ok    ok    404",
            "graph: a dataset's source graph",      "404   ok     ok     ok    ok    ok    ok    ok    404",
            "jobs: one of Alpha's",                 "404   ok     ok     ok    ok    ok    ok    ok    404",
            "jobs: list",                           "none  ok     ok     ok    ok    ok    ok    ok    none",
            "activity: Alpha's",                    "none  ok     ok     ok    ok    adm   adm   adm   none",
            "dashboard: counts readable projects",  "ok    ok     ok     ok    ok    ok    ok    ok    ok",

            "ids: Beta's repository under Alpha",   "same  same   same   same  same  same  same  same  same",
            "ids: Beta's dataset under Alpha",      "same  same   same   same  same  same  same  same  same",
            "ids: Beta's dataset in an alignment",  "same  same   same   same  same  same  same  same  same",

            "members: change a role",               "404   role   role   pass  pass  ro    role  role  404",
            "repositories: create",                 "404   role   pass   pass  role  ro    role  pass  404",
            "datasets: edit",                       "404   role   pass   pass  role  ro    role  pass  404",
            "model: review a mapping",              "404   role   pass   pass  role  ro    role  pass  404",
            "products: create",                     "404   role   pass   pass  role  ro    role  pass  404",
            "worksheets: save one's own",           "404   pass   pass   pass  pass  ro    pass  pass  404",
            "operators: a changing operation",      "404   role   pass   pass  role  ro    role  pass  404",
            "versions: promote",                    "404   role   pass   pass  role  ro    role  pass  404",
            "versions: rollback",                   "404   role   pass   pass  pass  ro    role  pass  404");

    private static final Set<String> ALPHA_ROWS = Set.of("Alice", "Bob", "Carol", "Dave");
    private static final Set<String> BETA_ROWS = Set.of("Ana", "Bea", "Cal", "Dan");
    private static final String PRODUCT = "people_export";
    private static final String WORKSHEET = "{\"title\":\"t\",\"tabs\":[{\"id\":\"tab-1\",\"title\":\"T\","
            + "\"lang\":\"oql\",\"oql\":\"\",\"sql\":\"\"}]}";

    /** A caller: a browser session ({@code jwt}) or a token ({@code bearer}); JDBC and Iceberg use {@code clientToken}. */
    private record Caller(String name, @Nullable RequestPostProcessor jwt, @Nullable String bearer,
                          String clientToken, int readableProjects) {}

    /** One published project. */
    private record Published(UUID id, String handle, UUID repositoryId, UUID datasetId,
                             UUID classMappingId, UUID firstActiveVersion, UUID activeVersion,
                             DataProduct product) {}

    @LocalServerPort private int port;
    @MockitoBean private LicenseProvider licenseProvider;
    @MockitoBean private LakeClient lakeClient;

    @Autowired private MockMvc mockMvc;
    @Autowired private TenantRepository tenants;
    @Autowired private UserRepository users;
    @Autowired private LicenseAdminPort licenseAdmin;
    @Autowired private DataRepositoryService repositoryService;
    @Autowired private DatasetService datasetService;
    @Autowired private IntegrationModelService modelService;
    @Autowired private DataProductService productService;
    @Autowired private ApiTokenService apiTokens;
    @Autowired private JobRepository jobs;
    @Autowired private GraphVersionPort graphVersions;
    @Autowired private edu.upc.dtak.aran.core.testing.InMemoryGraphStore graphStore;

    private final HttpClient http = HttpClient.newHttpClient();
    private TenantContext tenant;
    private UUID tenantId;
    private Published alpha;
    private Published beta;
    private UUID adminId;
    private UUID bystanderId;
    private UUID alphaJob;
    private UUID alphaActive;
    private String alphaSourcesTable;

    @Test
    @DisplayName("every cell of the table answers as the table says")
    void theBoundaryHoldsAtEveryDoor() throws Exception {
        FakeLake.wire(lakeClient);
        when(licenseProvider.findFor(any(UUID.class))).thenAnswer(inv -> Optional.of(new LicenseEntitlements(
                inv.getArgument(0), LicensePlan.ENTERPRISE, LicenseStatus.ACTIVE,
                Integer.MAX_VALUE, Integer.MAX_VALUE, null, null, Set.of(), null)));
        List<Caller> callers = seed();
        Class.forName("org.apache.calcite.avatica.remote.Driver");

        Map<String, Map<String, String>> observed = new LinkedHashMap<>();
        for (String cell : EXPECTED.keySet()) {
            Map<String, String> row = new LinkedHashMap<>();
            for (Caller caller : callers) {
                String answer;
                try {
                    answer = cell(cell, caller);
                } catch (Exception | AssertionError e) {
                    answer = "threw " + e;
                }
                row.put(caller.name(), answer);
            }
            observed.put(cell, row);
        }

        List<String> wrong = new ArrayList<>();
        EXPECTED.forEach((cell, expected) -> {
            String[] want = expected.trim().split("\\s+");
            for (int i = 0; i < CALLERS.size(); i++) {
                String got = observed.get(cell).get(CALLERS.get(i));
                boolean matches = want[i].equals(got)
                        || ("pass".equals(want[i]) && (got.equals("ok") || got.startsWith("refused for its content")));
                if (!matches) {
                    wrong.add(cell + " / " + CALLERS.get(i) + ": expected " + want[i] + ", got " + got);
                }
            }
        });
        assertThat(wrong).as("cells that disagree with the table").isEmpty();
    }

    // ─── the cells ──────────────────────────────────────────────────────────────────────

    private String cell(String cell, Caller c) throws Exception {
        String p = "/api/projects/" + alpha.id();
        String r = p + "/repositories/" + alpha.repositoryId();
        String d = r + "/datasets/" + alpha.datasetId();
        String tag = c.name().toLowerCase(Locale.ROOT);
        return switch (cell) {
            case "jdbc: catalogs list Alpha" -> jdbc(c, conn -> catalogs(conn).contains(alpha.handle()) ? "ok" : "none");
            case "jdbc: graph statement" -> jdbcRows(c, "SELECT People.name FROM " + alpha.handle() + ".graph.People",
                    ALPHA_ROWS);
            case "jdbc: products statement" -> jdbcRows(c, "SELECT name FROM " + alpha.handle() + ".products." + PRODUCT,
                    ALPHA_ROWS);
            case "jdbc: sources statement" -> jdbcRows(c, "SELECT s.name FROM " + alpha.handle() + ".sources."
                    + alphaSourcesTable + " s", ALPHA_ROWS);
            case "jdbc: Beta's graph by name" -> jdbcRows(c, "SELECT People.name FROM " + beta.handle()
                    + ".graph.People", BETA_ROWS);
            case "iceberg: config" -> iceberg(c, "/api/iceberg/v1/config?warehouse=" + alpha.handle(), null);
            case "iceberg: list tables" -> iceberg(c, "/api/iceberg/v1/" + alpha.handle()
                    + "/namespaces/products/tables", PRODUCT);
            case "iceberg: load table" -> iceberg(c, "/api/iceberg/v1/" + alpha.handle()
                    + "/namespaces/products/tables/" + PRODUCT, alpha.product().id().toString());
            case "iceberg: data file" -> iceberg(c, "/api/iceberg/files/" + alpha.product().id() + "/"
                    + alpha.product().snapshotId() + "/data/data.parquet", null);
            case "iceberg: Beta's table" -> iceberg(c, "/api/iceberg/v1/" + beta.handle()
                    + "/namespaces/products/tables/" + PRODUCT, beta.product().id().toString());

            case "project: read" -> rest(c, get(p));
            case "members: read" -> rest(c, get(p + "/members"));
            case "repositories: read" -> rest(c, get(p + "/repositories"));
            case "datasets: read" -> rest(c, get(r + "/datasets"));
            case "model: read" -> rest(c, get(p + "/model"));
            case "products: read" -> rest(c, get(p + "/products"));
            case "worksheets: read" -> rest(c, get(p + "/worksheets"));
            case "operators: catalog" -> naming(c, json(post("/api/operators/query-engine/invoke"),
                    "{\"operation\":\"catalog\",\"parameters\":{\"projectId\":\"" + alpha.id() + "\"}}"),
                    alpha.datasetId().toString(), beta.datasetId().toString());
            case "export: Alpha" -> export(c, alpha, ALPHA_ROWS, BETA_ROWS);
            case "export: Beta" -> export(c, beta, BETA_ROWS, ALPHA_ROWS);
            case "versions: list" -> rest(c, get("/api/schema/versions").param("projectId", alpha.id().toString()));
            case "versions: get" -> rest(c, get("/api/graph/schema/" + alphaActive));
            case "versions: diff" -> rest(c, get("/api/schema/versions/" + alpha.firstActiveVersion() + "/diff/"
                    + alphaActive));
            case "versions: promote impact" -> rest(c, get("/api/schema/versions/" + alphaActive + "/promote-impact"));
            case "graph: a dataset's source graph" -> rest(c, get("/api/graph/source/" + alpha.datasetId()));
            case "jobs: one of Alpha's" -> rest(c, get("/api/jobs/" + alphaJob));
            case "jobs: list" -> listed(c, get("/api/jobs"), alpha.id().toString());
            case "activity: Alpha's" -> activity(c);
            case "dashboard: counts readable projects" -> dashboard(c);

            case "ids: Beta's repository under Alpha" -> asMissing(c, beta.repositoryId(),
                    id -> get(p + "/repositories/" + id + "/datasets"));
            case "ids: Beta's dataset under Alpha" -> asMissing(c, beta.datasetId(),
                    id -> json(post(p + "/model/sources/" + id + "/wrappers/check"),
                            "{\"classIri\":\"x\",\"sql\":\"SELECT 1\"}"));
            case "ids: Beta's dataset in an alignment" -> asMissing(c, beta.datasetId(),
                    id -> json(post(p + "/model/mappings"), "{\"kind\":\"class\",\"label\":\"L\",\"sourceIri\":\""
                            + NxVocab.SOURCE_NS + id + "/x\",\"targetIri\":\"" + NxVocab.SOURCE_NS + id + "/y\"}"));

            case "members: change a role" -> rest(c, json(patch(p + "/members/" + bystanderId), "{\"role\":\"VIEWER\"}"));
            case "repositories: create" -> rest(c, json(post(p + "/repositories"),
                    "{\"type\":\"FILE_SYSTEM\",\"name\":\"r-" + tag + "\",\"description\":\"\"}"));
            case "datasets: edit" -> rest(c, json(put(d), "{\"name\":\"people1\",\"description\":\"seen by " + tag + "\"}"));
            case "model: review a mapping" -> rest(c, json(patch(p + "/model/mappings/" + alpha.classMappingId()),
                    "{\"status\":\"ACCEPTED\",\"comment\":\"seen by " + tag + "\"}"));
            case "products: create" -> rest(c, json(post(p + "/products"),
                    "{\"name\":\"p_" + tag + "\",\"oql\":\"SELECT People.name FROM People\"}"));
            case "worksheets: save one's own" -> rest(c, json(post(p + "/worksheets"), WORKSHEET));
            case "operators: a changing operation" -> rest(c, json(post("/api/operators/bootstrapping/invoke"),
                    "{\"operation\":\"drift-probe\",\"parameters\":{\"datasetId\":\"" + alpha.datasetId() + "\"}}"));
            case "versions: promote" -> rest(c, post("/api/graph/promote/" + freshDraft()));
            case "versions: rollback" -> rest(c, post("/api/schema/versions/" + alpha.firstActiveVersion() + "/rollback"));
            default -> throw new IllegalStateException("no such cell: " + cell);
        };
    }

    // ─── setup ──────────────────────────────────────────────────────────────────────────

    private List<Caller> seed() throws Exception {
        TenantSeeder seeder = new TenantSeeder(tenants, users, licenseAdmin);
        TenantSeeder.Seeded org = seeder.tenant("matrix", "Matrix", null);
        tenantId = org.tenantId();
        tenant = org.context();
        String s = org.suffix();
        TenantSeeder.Member admin = seeder.member(tenantId, "ada-" + s, "Ada", TenantRole.MEMBER);
        TenantSeeder.Member editor = seeder.member(tenantId, "eddie-" + s, "Eddie", TenantRole.MEMBER);
        TenantSeeder.Member viewer = seeder.member(tenantId, "vic-" + s, "Vic", TenantRole.MEMBER);
        TenantSeeder.Member bystander = seeder.member(tenantId, "mia-" + s, "Mia", TenantRole.MEMBER);
        TenantSeeder.Member betaAdmin = seeder.member(tenantId, "bea-" + s, "Bea", TenantRole.MEMBER);
        TenantSeeder.Member nonMember = seeder.member(tenantId, "nel-" + s, "Nel", TenantRole.MEMBER);
        TenantSeeder.Member owner = seeder.member(tenantId, "olga-" + s, "Olga", TenantRole.OWNER);
        TenantSeeder.Seeded otherOrg = seeder.tenant("elsewhere", "Elsewhere", null);
        TenantSeeder.Member stranger = seeder.member(otherOrg.tenantId(), "frank-" + s, "Frank", TenantRole.MEMBER);
        adminId = admin.user().id();
        bystanderId = bystander.user().id();

        // Through the routes, as a person does, so Activity holds the project's own lines.
        UUID alphaId = createProject(admin, "Alpha");
        UUID betaId = createProject(betaAdmin, "Beta");
        addMember(admin, alphaId, viewer.user().id(), "VIEWER");
        addMember(admin, alphaId, editor.user().id(), "EDITOR");
        addMember(admin, alphaId, bystanderId, "VIEWER");
        addMember(betaAdmin, betaId, nonMember.user().id(), "VIEWER");

        alpha = publish(new AuthenticatedUser(adminId, "ada-" + s, tenantId, TenantRole.MEMBER), alphaId, "alpha",
                "Alice", "Bob", "Carol", "Dave");
        beta = publish(new AuthenticatedUser(betaAdmin.user().id(), "bea-" + s, tenantId, TenantRole.MEMBER), betaId,
                "beta", "Ana", "Bea", "Cal", "Dan");
        alphaActive = alpha.activeVersion();
        alphaJob = jobs.findRecent(tenant, List.of(alphaId), 1).get(0).id();

        String viewerRead = token(tenant, viewer, ApiTokenScope.READ);
        String viewerFull = token(tenant, viewer, ApiTokenScope.FULL);
        String editorFull = token(tenant, editor, ApiTokenScope.FULL);
        List<Caller> callers = List.of(
                new Caller("nonMember", nonMember.as(), null, token(tenant, nonMember, ApiTokenScope.READ), 1),
                new Caller("viewer", viewer.as(), null, viewerRead, 1),
                new Caller("editor", editor.as(), null, token(tenant, editor, ApiTokenScope.READ), 1),
                new Caller("admin", admin.as(), null, token(tenant, admin, ApiTokenScope.READ), 1),
                new Caller("outsideOwner", owner.as(), null, token(tenant, owner, ApiTokenScope.READ), 2),
                new Caller("viewerRead", null, viewerRead, viewerRead, 1),
                new Caller("viewerFull", null, viewerFull, viewerFull, 1),
                new Caller("editorFull", null, editorFull, editorFull, 1),
                new Caller("otherOrg", stranger.as(), null, token(otherOrg.context(), stranger, ApiTokenScope.READ), 0));
        assertThat(callers).extracting(Caller::name).containsExactlyElementsOf(CALLERS);

        try (Connection conn = DriverManager.getConnection(jdbcUrl(viewerRead))) {
            try (ResultSet rs = conn.getMetaData().getTables(alpha.handle(), "sources", null, null)) {
                assertThat(rs.next()).as("Alpha's sources tier lists its source classes").isTrue();
                alphaSourcesTable = rs.getString("TABLE_NAME");
            }
        }
        return callers;
    }

    private UUID createProject(TenantSeeder.Member who, String name) throws Exception {
        String body = mockMvc.perform(json(post("/api/projects"), "{\"name\":\"" + name + "\",\"description\":\"\"}")
                        .with(who.as()))
                .andReturn().getResponse().getContentAsString();
        return UUID.fromString(com.jayway.jsonpath.JsonPath.read(body, "$.id"));
    }

    private void addMember(TenantSeeder.Member admin, UUID project, UUID userId, String role) throws Exception {
        int status = mockMvc.perform(json(post("/api/projects/" + project + "/members"),
                        "{\"userId\":\"" + userId + "\",\"role\":\"" + role + "\"}").with(admin.as()))
                .andReturn().getResponse().getStatus();
        assertThat(status).as("adding a member").isEqualTo(201);
    }

    /**
     * A live schema with one class, People, merged from two two-row sources, promoted twice so
     * the first version is there to roll back to, and one materialised product over it.
     */
    private Published publish(AuthenticatedUser admin, UUID projectId, String handle,
                              String a, String b, String c, String d) throws Exception {
        DataRepository repo = repositoryService.createRepository(admin, projectId,
                new FileSystemRepository(UUID.randomUUID(), projectId, tenantId, "uploads", ""));
        DatasetRegistration first = datasetService.registerDatasetWithFile(admin, projectId, repo.id(),
                new Dataset(UUID.randomUUID(), repo.id(), "people1", ""), people(1, a, 2, b),
                "application/octet-stream", "people1.parquet");
        DatasetRegistration second = datasetService.registerDatasetWithFile(admin, projectId, repo.id(),
                new Dataset(UUID.randomUUID(), repo.id(), "people2", ""), people(3, c, 4, d),
                "application/octet-stream", "people2.parquet");
        String class1 = modelService.addSource(tenant, projectId, first.dataset().id()).get(0).classIri();
        String class2 = modelService.addSource(tenant, projectId, second.dataset().id()).get(0).classIri();
        ModelMapping classMapping = modelService.addMapping(tenant, projectId, MappingKinds.CLASS,
                class1, class2, "People", admin.userId(), null);
        for (String property : List.of("id", "name")) {
            modelService.addMapping(tenant, projectId, MappingKinds.DATATYPE,
                    class1 + "/" + property, class2 + "/" + property, property, admin.userId(), null);
        }
        GraphVersion first1 = promote(projectId, admin.userId());
        GraphVersion latest = promote(projectId, admin.userId());
        // The version routes read the version rows, which the Fuseki adapter writes and the
        // in-memory graph store does not: the rows are saved here, as the adapter would.
        graphVersions.save(tenant, new GraphVersion(first1.id(), tenantId, projectId, first1.versionNumber(),
                "HISTORICAL", first1.createdAt(), admin.userId(), first1.promotedAt(), null));
        graphVersions.save(tenant, latest);
        DataProduct product = productService.create(tenant, projectId, PRODUCT, null,
                "SELECT People.id, People.name FROM People", admin.userId());
        productService.materialize(tenant, product.id(), admin.userId());
        DataProduct materialized = productService.get(tenant, product.id());
        assertThat(materialized.snapshotId()).as("the product is materialised").isNotNull();
        return new Published(projectId, handle, repo.id(), first.dataset().id(),
                classMapping.id(), first1.id(), latest.id(), materialized);
    }

    private GraphVersion promote(UUID projectId, UUID actor) {
        Map<String, String> compiled = modelService.rebuildToDraft(tenant, projectId, actor);
        return modelService.promoteRun(tenant, projectId, UUID.fromString(compiled.get("integrationRunId")), actor);
    }

    /** A new draft of Alpha's schema for one promote cell; the cell before may have promoted the last. */
    private String freshDraft() {
        String draft = modelService.rebuildToDraft(tenant, alpha.id(), adminId).get("draftVersionId");
        graphVersions.save(tenant, java.util.Objects.requireNonNull(graphStore.lastDraft()));
        return draft;
    }

    private String token(TenantContext in, TenantSeeder.Member who, ApiTokenScope scope) {
        return apiTokens.create(in, who.user().id(), "matrix-" + scope, scope, null).secret();
    }

    private static byte[] people(long id1, String name1, long id2, String name2) throws Exception {
        Class.forName("org.duckdb.DuckDBDriver");
        Path tmp = Files.createTempFile("matrix-people-", ".parquet");
        try {
            try (Connection duck = DriverManager.getConnection("jdbc:duckdb:");
                 Statement st = duck.createStatement()) {
                st.execute("CREATE TABLE t(id BIGINT, name VARCHAR)");
                st.execute(String.format(Locale.ROOT, "INSERT INTO t VALUES (%d, '%s'), (%d, '%s')",
                        id1, name1, id2, name2));
                st.execute("COPY t TO '" + tmp.toAbsolutePath() + "' (FORMAT PARQUET)");
            }
            return Files.readAllBytes(tmp);
        } finally {
            Files.deleteIfExists(tmp);
        }
    }

    // ─── doors ──────────────────────────────────────────────────────────────────────────

    private MockHttpServletResponse call(Caller c, MockHttpServletRequestBuilder request) throws Exception {
        if (c.jwt() != null) {
            request.with(c.jwt());
        } else {
            request.header("Authorization", "Bearer " + c.bearer());
        }
        return mockMvc.perform(request).andReturn().getResponse();
    }

    private String rest(Caller c, MockHttpServletRequestBuilder request) throws Exception {
        MockHttpServletResponse response = call(c, request);
        return classify(response.getStatus(), response.getContentAsString());
    }

    /** {@code same} when {@code theirs} answers exactly as an id that names nothing. */
    private String asMissing(Caller c, UUID theirs, Function<UUID, MockHttpServletRequestBuilder> request)
            throws Exception {
        UUID nothing = UUID.randomUUID();
        MockHttpServletResponse their = call(c, request.apply(theirs));
        MockHttpServletResponse none = call(c, request.apply(nothing));
        String theirAnswer = their.getStatus() + " " + their.getContentAsString().replace(theirs.toString(), "<id>");
        String noAnswer = none.getStatus() + " " + none.getContentAsString().replace(nothing.toString(), "<id>");
        return theirAnswer.equals(noAnswer) ? "same" : "differs: " + theirAnswer + " | " + noAnswer;
    }

    /** {@code ok} when the answer names {@code wanted} and not {@code unwanted}. */
    private String naming(Caller c, MockHttpServletRequestBuilder request, String wanted, String unwanted)
            throws Exception {
        MockHttpServletResponse response = call(c, request);
        String answer = classify(response.getStatus(), response.getContentAsString());
        if (!"ok".equals(answer)) {
            return answer;
        }
        String body = response.getContentAsString();
        return body.contains(wanted) && !body.contains(unwanted) ? "ok" : "wrong content: " + body;
    }

    private String export(Caller c, Published project, Set<String> own, Set<String> other) throws Exception {
        MockHttpServletResponse response = call(c, json(post("/api/query/export"), "{\"projectId\":\"" + project.id()
                + "\",\"oql\":\"SELECT People.name FROM People\",\"format\":\"csv\"}"));
        String answer = classify(response.getStatus(), response.getContentAsString());
        if (!"ok".equals(answer)) {
            return answer;
        }
        String body = response.getContentAsString();
        return own.stream().allMatch(body::contains) && other.stream().noneMatch(body::contains)
                ? "ok" : "wrong rows: " + body;
    }

    /** {@code ok} when the listing holds something of {@code projectId}, {@code none} when it holds nothing. */
    private String listed(Caller c, MockHttpServletRequestBuilder request, String projectId) throws Exception {
        MockHttpServletResponse response = call(c, request);
        String answer = classify(response.getStatus(), response.getContentAsString());
        if (!"ok".equals(answer)) {
            return answer;
        }
        return response.getContentAsString().contains(projectId) ? "ok" : "none";
    }

    private String activity(Caller c) throws Exception {
        MockHttpServletResponse response = call(c, get("/api/activity").param("projectId", alpha.id().toString()));
        String answer = classify(response.getStatus(), response.getContentAsString());
        if (!"ok".equals(answer)) {
            return answer;
        }
        List<String> targets = com.jayway.jsonpath.JsonPath.read(response.getContentAsString(), "$.events[*].targetId");
        return targets.isEmpty() ? "none" : "ok";
    }

    private String dashboard(Caller c) throws Exception {
        MockHttpServletResponse response = call(c, get("/api/dashboard/summary"));
        String answer = classify(response.getStatus(), response.getContentAsString());
        if (!"ok".equals(answer)) {
            return answer;
        }
        int projects = com.jayway.jsonpath.JsonPath.read(response.getContentAsString(), "$.projects");
        return projects == c.readableProjects() ? "ok" : "counted " + projects + " projects";
    }

    private interface JdbcCheck {
        String apply(Connection conn) throws SQLException;
    }

    private String jdbc(Caller c, JdbcCheck check) throws Exception {
        try (Connection conn = DriverManager.getConnection(jdbcUrl(c.clientToken()))) {
            return check.apply(conn);
        } catch (SQLException e) {
            return String.valueOf(e.getMessage()).contains("does not exist") ? "gone" : "failed: " + e.getMessage();
        }
    }

    private String jdbcRows(Caller c, String sql, Set<String> own) throws Exception {
        return jdbc(c, conn -> {
            Set<String> rows = new HashSet<>();
            try (Statement st = conn.createStatement(); ResultSet rs = st.executeQuery(sql)) {
                while (rs.next()) {
                    rows.add(rs.getString(1));
                }
            }
            return !rows.isEmpty() && own.containsAll(rows) ? "ok" : "wrong rows: " + rows;
        });
    }

    private static List<String> catalogs(Connection conn) throws SQLException {
        List<String> found = new ArrayList<>();
        try (ResultSet rs = conn.getMetaData().getCatalogs()) {
            while (rs.next()) {
                found.add(rs.getString("TABLE_CAT"));
            }
        }
        return found;
    }

    private String iceberg(Caller c, String path, @Nullable String mustName) throws Exception {
        HttpResponse<String> response = http.send(HttpRequest.newBuilder(URI.create("http://localhost:" + port + path))
                .header("Authorization", "Bearer " + c.clientToken()).GET().build(), HttpResponse.BodyHandlers.ofString());
        String answer = classify(response.statusCode(), response.body());
        if ("ok".equals(answer) && mustName != null && !response.body().contains(mustName)) {
            return "answered without " + mustName;
        }
        return answer;
    }

    private String jdbcUrl(String token) {
        return "jdbc:avatica:remote:url=http://localhost:" + port + "/api/jdbc"
                + ";serialization=json;authentication=BASIC;avatica_user=aran;avatica_password=" + token;
    }

    private static MockHttpServletRequestBuilder json(MockHttpServletRequestBuilder request, String body) {
        return request.contentType(MediaType.APPLICATION_JSON).content(body);
    }

    private static String classify(int status, String body) {
        if (status >= 200 && status < 300) {
            return "ok";
        }
        if (status == 404) {
            // A 404 must read as a missing thing: one that names a project has told the caller
            // the thing exists.
            return body.contains("Alpha") || body.contains("Beta") ? "404 naming a project: " + body : "404";
        }
        if (status == 403 && body.contains("PROJECT_ROLE_REQUIRED")) {
            return "role";
        }
        if (status == 403 && body.contains("This API token is read-only.")) {
            return "ro";
        }
        if (status == 403 && body.contains("interactive session")) {
            return "adm";
        }
        // The operator gate refuses with 400s of its own; read as content refusals they would
        // turn a gate regression on an editor's change into a "pass".
        if (status == 400 && (body.contains(OperatorParameterAccess.ONE_PROJECT)
                || body.contains(OperatorInvocationController.JOB_PROJECT_REQUIRED))) {
            return "refused by the project gate (400): " + body;
        }
        if (status == 400 || status == 409 || status == 422) {
            return "refused for its content (" + status + "): " + body;
        }
        return status + ": " + body;
    }

    private static Map<String, String> table(String... cells) {
        Map<String, String> out = new LinkedHashMap<>();
        for (int i = 0; i < cells.length; i += 2) {
            assertThat(cells[i + 1].trim().split("\\s+")).as(cells[i]).hasSize(CALLERS.size());
            out.put(cells[i], cells[i + 1]);
        }
        return out;
    }
}
