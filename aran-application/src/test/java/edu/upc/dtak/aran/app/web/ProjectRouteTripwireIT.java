package edu.upc.dtak.aran.app.web;

import edu.upc.dtak.aran.app.BaseIntegrationTest;
import edu.upc.dtak.aran.app.JwtTestHelper;
import edu.upc.dtak.aran.app.testsupport.TenantSeeder;
import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.FileSystemRepository;
import edu.upc.dtak.aran.core.domain.LicensePlan;
import edu.upc.dtak.aran.core.domain.TenantRepository;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.domain.UserRepository;
import edu.upc.dtak.aran.core.licensing.LicenseAdminPort;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.AbstractMockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.request.RequestPostProcessor;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.servlet.mvc.method.RequestMappingInfo;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Every REST route with a project in its path, found by walking Spring's handler mapping rather
 * than listed by hand, is classified here as a read, a change or a members change. The test fails
 * on a route that is not classified, so a new project route cannot ship until someone has said
 * what access it needs, and then checks the classification against the server: a tenant member
 * outside the project gets the 404 of a missing project from every route, and a viewer gets the
 * 403 {@code PROJECT_ROLE_REQUIRED} from every change. Each route carries the smallest body its
 * validation accepts, because a 400 for a malformed body would answer before the project gate
 * and prove nothing. Every other route is on a reviewed list with the reason it holds the
 * boundary, so a route that returns a project's data without naming the project in its path
 * cannot ship unreviewed either.
 */
// The cube routes exist only where the deployment enabled them.
@org.springframework.test.context.TestPropertySource(properties = "aran.cubes.enabled=true")
@DisplayName("Project routes — every route is classified, refuses an outsider with 404 and a viewer's change with 403")
class ProjectRouteTripwireIT extends BaseIntegrationTest {

    enum Access { READ, CHANGE, ADMIN }

    /** A route's access and the request it is tried with; {@code $D} stands for the seeded dataset. */
    record Route(Access access, @Nullable String body, @Nullable String query) {}

    private static final String P = "/api/projects/{projectId}";
    private static final String R = P + "/repositories/{repositoryId}";
    private static final String D = R + "/datasets/{datasetId}";
    private static final String MULTIPART = " multipart";
    private static final String REPOSITORY = "{\"type\":\"FILE_SYSTEM\",\"name\":\"r\",\"description\":\"\"}";
    private static final String WRAPPER = "{\"classIri\":\"urn:x\",\"sql\":\"SELECT 1\"}";
    private static final String WORKSHEET = "{\"title\":\"t\",\"tabs\":[{\"id\":\"tab-1\",\"title\":\"T\","
            + "\"lang\":\"oql\",\"oql\":\"\",\"sql\":\"\"}]}";

    private static Route read() {
        return new Route(Access.READ, null, null);
    }

    private static Route read(String body) {
        return new Route(Access.READ, body, null);
    }

    private static Route change(@Nullable String body) {
        return new Route(Access.CHANGE, body, null);
    }

    /**
     * The classification. GET is a read; dry runs that write nothing are reads; worksheets are
     * reads because a worksheet is personal (only its owner changes it); every other write is a
     * change; managing members needs the admin role.
     */
    private static final Map<String, Route> ROUTES = Map.ofEntries(
            Map.entry("GET " + P, read()),
            Map.entry("GET " + P + "/members", read()),
            Map.entry("POST " + P + "/members", new Route(Access.ADMIN, "{\"userId\":\"" + UUID.randomUUID() + "\"}", null)),
            Map.entry("PATCH " + P + "/members/{userId}", new Route(Access.ADMIN, "{\"role\":\"EDITOR\"}", null)),
            Map.entry("DELETE " + P + "/members/{userId}", new Route(Access.ADMIN, null, null)),

            Map.entry("GET " + P + "/repositories", read()),
            Map.entry("POST " + P + "/repositories", change(REPOSITORY)),
            Map.entry("POST " + P + "/repositories/test-connection", change(REPOSITORY)),
            Map.entry("PUT " + R, change(REPOSITORY)),
            Map.entry("DELETE " + R, change(null)),
            Map.entry("POST " + R + "/test-connection", change(REPOSITORY)),
            Map.entry("GET " + R + "/scan", read()),
            Map.entry("GET " + R + "/preview", new Route(Access.READ, null, "datasetName=payroll")),

            Map.entry("GET " + R + "/datasets", read()),
            Map.entry("POST " + R + "/datasets", change("{\"name\":\"d\",\"description\":\"\"}")),
            Map.entry("POST " + R + "/datasets" + MULTIPART, change(null)),
            Map.entry("POST " + R + "/datasets/import", change("{\"tableName\":\"t\"}")),
            Map.entry("POST " + R + "/datasets/import-stream", change("{\"stream\":\"s\"}")),
            Map.entry("POST " + R + "/datasets/import-iceberg", change("{\"tableIdentifier\":\"a.b\"}")),
            Map.entry("PUT " + D, change("{\"name\":\"payroll\",\"description\":\"\"}")),
            Map.entry("DELETE " + D, change(null)),
            Map.entry("GET " + D + "/preview", read()),
            Map.entry("GET " + D + "/profiles", read()),
            Map.entry("POST " + D + "/preview-wrapper", read("{\"wrapper\":\"SELECT * FROM ${SNAPSHOT}\"}")),
            Map.entry("GET " + R + "/datasets/refresh-policies", read()),
            Map.entry("GET " + D + "/refresh-policy", read()),
            Map.entry("PUT " + D + "/refresh-policy", change("{\"policy\":\"MANUAL\"}")),
            Map.entry("POST " + D + "/refresh", change(null)),
            Map.entry("POST " + D + "/versions" + MULTIPART, change(null)),
            Map.entry("GET " + D + "/versions/pending", read()),
            Map.entry("POST " + D + "/versions/pending/apply", change(null)),
            Map.entry("DELETE " + D + "/versions/pending", change(null)),
            // A GET, so a read, although a breaking report marks the dataset drifted.
            Map.entry("GET " + D + "/drift", read()),
            Map.entry("GET " + D + "/drift/history", read()),
            Map.entry("POST " + D + "/drift/repair", change("{}")),

            Map.entry("GET " + P + "/model", read()),
            Map.entry("POST " + P + "/model/sources", change("{\"datasetId\":\"$D\"}")),
            Map.entry("DELETE " + P + "/model/sources/{datasetId}", change(null)),
            Map.entry("PUT " + P + "/model/sources/{datasetId}/wrappers", change(WRAPPER)),
            Map.entry("POST " + P + "/model/sources/{datasetId}/wrappers/check", read(WRAPPER)),
            Map.entry("POST " + P + "/model/mappings",
                    change("{\"kind\":\"class\",\"sourceIri\":\"urn:a\",\"targetIri\":\"urn:b\"}")),
            Map.entry("PATCH " + P + "/model/mappings/{mappingId}", change("{\"status\":\"REJECTED\"}")),
            Map.entry("DELETE " + P + "/model/mappings/{mappingId}", change(null)),
            // Persists what it suggests.
            Map.entry("POST " + P + "/model/suggest", change("{\"leftDatasetId\":\"$D\",\"rightDatasetId\":\"$D\"}")),
            Map.entry("POST " + P + "/model/suggestions/joins", change("{\"candidates\":[]}")),
            Map.entry("POST " + P + "/model/validate", read("{}")),
            Map.entry("POST " + P + "/model/constraints", change("{\"classIri\":\"urn:x\",\"expression\":\"a > 1\"}")),
            Map.entry("PATCH " + P + "/model/constraints/{constraintId}", change("{\"enforced\":false}")),
            Map.entry("DELETE " + P + "/model/constraints/{constraintId}", change(null)),
            Map.entry("POST " + P + "/model/constraints/discover", change("{\"datasetId\":\"$D\",\"classIri\":\"urn:x\"}")),
            Map.entry("POST " + P + "/model/compile", change(null)),
            Map.entry("POST " + P + "/model/incremental-integrate", change("{\"datasetId\":\"$D\"}")),
            Map.entry("POST " + P + "/model/runs/{runId}/promote", change(null)),

            Map.entry("GET " + P + "/products", read()),
            Map.entry("POST " + P + "/products", change("{\"name\":\"p\",\"oql\":\"SELECT X.a FROM X\"}")),
            Map.entry("GET " + P + "/products/{productId}", read()),
            Map.entry("GET " + P + "/products/{productId}/sources", read()),
            Map.entry("GET " + P + "/products/{productId}/usage", read()),
            Map.entry("GET " + P + "/products/{productId}/preview", read()),
            Map.entry("POST " + P + "/products/{productId}/materialize", change(null)),
            Map.entry("DELETE " + P + "/products/{productId}", change(null)),

            Map.entry("GET " + P + "/cubes", read()),
            Map.entry("GET " + P + "/cubes/evidence", read()),
            Map.entry("POST " + P + "/cubes", change("{}")),
            Map.entry("GET " + P + "/cubes/{cubeId}", read()),
            Map.entry("GET " + P + "/cubes/{cubeId}/yaml", read()),
            Map.entry("DELETE " + P + "/cubes/{cubeId}", change(null)),

            Map.entry("GET " + P + "/worksheets", read()),
            Map.entry("POST " + P + "/worksheets", read(WORKSHEET)),
            Map.entry("GET " + P + "/worksheets/{worksheetId}", read()),
            Map.entry("PUT " + P + "/worksheets/{worksheetId}", read(WORKSHEET)),
            Map.entry("DELETE " + P + "/worksheets/{worksheetId}", read()));

    /** No project's data passes through it. */
    private static final String NO_PROJECT_DATA = "carries no project's data";
    /** The organisation's own administration: an owner reads every project by design. */
    private static final String OWNER_ONLY = "organisation owners only; an owner reads every project";

    /**
     * Every route without a project in its path, each with what it returns of a project and how it
     * keeps to the projects the caller reads. A new route fails {@link #everyRouteWithoutAProjectIsReviewed}
     * until someone adds it here with its reason, the way the persistence adapter keeps its list of
     * queries that do not bind a tenant.
     */
    private static final Map<String, String> OTHER_ROUTES = Map.ofEntries(
            Map.entry("ANY /error", "the servlet container's error page; it renders the failure it was given"),
            Map.entry("GET /v3/api-docs", "the API description; " + NO_PROJECT_DATA),
            Map.entry("GET /v3/api-docs.yaml", "the API description; " + NO_PROJECT_DATA),
            Map.entry("GET /api/health", NO_PROJECT_DATA),
            Map.entry("GET /api/auth/policy", "the sign-in policy; " + NO_PROJECT_DATA),
            Map.entry("GET /api/me", "the caller and their organisation; " + NO_PROJECT_DATA),
            Map.entry("GET /api/relational-engines", "the engines a repository may use; " + NO_PROJECT_DATA),
            Map.entry("GET /api/repository-types", "the published kind schema; " + NO_PROJECT_DATA),
            Map.entry("GET /api/singer-taps", "the deployment's tap catalogue; " + NO_PROJECT_DATA),
            Map.entry("GET /api/operators", "the operators' manifests; " + NO_PROJECT_DATA),
            Map.entry("GET /api/tokens", "the caller's own tokens; " + NO_PROJECT_DATA),
            Map.entry("POST /api/tokens", "creates one of the caller's tokens; " + NO_PROJECT_DATA),
            Map.entry("DELETE /api/tokens/{tokenId}", "revokes one of the caller's tokens; " + NO_PROJECT_DATA),
            Map.entry("GET /api/tenants/{tenantId}/license",
                    "the licence summary; its counts are organisation-wide, its byte aggregates owner-only"),
            Map.entry("POST /api/tenants/{tenantId}/members", "joins an organisation; " + NO_PROJECT_DATA),
            Map.entry("DELETE /api/tenants/{tenantId}/membership/me", "leaves the organisation; " + NO_PROJECT_DATA),
            Map.entry("POST /api/admin/tenants", "platform administration; " + NO_PROJECT_DATA),
            Map.entry("POST /api/admin/tenants/{tenantId}/members", "platform administration; " + NO_PROJECT_DATA),
            Map.entry("GET /api/tenant/members", "the organisation's members; " + NO_PROJECT_DATA),
            Map.entry("POST /api/tenant/members", OWNER_ONLY),
            Map.entry("PUT /api/tenant/members/{userId}/role", OWNER_ONLY),
            Map.entry("POST /api/tenant/members/{userId}/password", OWNER_ONLY),
            Map.entry("DELETE /api/tenant/members/{userId}", OWNER_ONLY + "; names the projects handed over"),
            Map.entry("GET /api/tenant/admin/overview", OWNER_ONLY),
            Map.entry("GET /api/tenant/admin/tokens", OWNER_ONLY),
            Map.entry("DELETE /api/tenant/admin/tokens/{tokenId}", OWNER_ONLY),
            Map.entry("GET /api/tenant/admin/storage", OWNER_ONLY),
            Map.entry("GET /api/tenant/admin/activity", OWNER_ONLY),
            Map.entry("GET /api/tenant/admin/deployment", OWNER_ONLY),
            Map.entry("GET /api/tenant/admin/system", OWNER_ONLY),

            Map.entry("GET /api/projects", "lists only the projects the caller reads"),
            Map.entry("POST /api/projects", "creates a project, its creator its admin"),
            Map.entry("GET /api/repositories", "every repository of the projects the caller reads, filtered in the query"),
            Map.entry("GET /api/datasets", "every dataset of those repositories, filtered in the query"),
            Map.entry("GET /api/products/references", "products of the projects the caller reads, each resolved in its own project"),
            Map.entry("GET /api/dashboard/summary", "counted over the projects the caller reads, one by one"),
            Map.entry("GET /api/activity", "an owner reads every project; a member, the readable projects' events, filtered in the query"),
            Map.entry("GET /api/activity/export", OWNER_ONLY),
            Map.entry("GET /api/jobs", "the readable projects' jobs, filtered in the query; projectId narrows to one"),
            Map.entry("GET /api/jobs/{jobId}", "not found unless the caller reads the job's project"),
            Map.entry("GET /api/jobs/{jobId}/events", "not found unless the caller reads the job's project"),
            Map.entry("POST /api/operators/{operatorId}/invoke",
                    "every dataset and project it names must be one readable project; CHANGE operations need an editor"),
            Map.entry("POST /api/operators/{operatorId}/submit",
                    "as invoke, and the job is filed under that project; no project is a 400"),
            Map.entry("POST /api/query/export", "projectId in the body must be readable, else not found"),
            Map.entry("GET /api/schema/versions", "projectId in the query must be readable, else not found"),
            Map.entry("GET /api/schema/versions/{a}/diff/{b}", "both versions readable and of one project, else not found"),
            Map.entry("GET /api/schema/versions/{id}/promote-impact", "the version's project readable, else not found"),
            Map.entry("POST /api/schema/versions/{id}/rollback",
                    "the version's project readable, else not found; an owner, editor or admin restores"),
            Map.entry("POST /api/graph/promote/{draftVersionId}",
                    "the draft's project readable, else not found; an editor or admin promotes"),
            Map.entry("GET /api/graph/schema/{versionId}", "not found unless the caller reads the version's project"),
            Map.entry("GET /api/graph/source/{datasetId}", "not found unless the caller reads the dataset's project"),
            Map.entry("POST /api/jdbc", "one catalog per project; a catalog the caller cannot read does not exist"),
            Map.entry("GET /api/iceberg/v1/config", "the warehouse is a project handle the caller reads, else not found; with none, the caller's only project"),
            Map.entry("GET /api/iceberg/v1/{prefix}/namespaces", "the prefix is a readable project's warehouse, else not found"),
            Map.entry("GET /api/iceberg/v1/{prefix}/namespaces/{namespace}", "as namespaces"),
            Map.entry("GET /api/iceberg/v1/{prefix}/namespaces/{namespace}/tables", "as namespaces"),
            Map.entry("GET /api/iceberg/v1/{prefix}/namespaces/{namespace}/tables/{table}", "as namespaces"),
            Map.entry("HEAD /api/iceberg/v1/{prefix}/namespaces/{namespace}/tables/{table}", "as namespaces"),
            Map.entry("GET /api/iceberg/files/{productId}/{snapshotId}/metadata/{file:.+}",
                    "not found unless the caller reads the product's project"),
            Map.entry("GET /api/iceberg/files/{productId}/{snapshotId}/data/data.parquet",
                    "not found unless the caller reads the product's project"));

    @Autowired MockMvc mockMvc;
    @Autowired @Qualifier("requestMappingHandlerMapping") RequestMappingHandlerMapping mappings;
    @Autowired TenantRepository tenants;
    @Autowired UserRepository users;
    @Autowired LicenseAdminPort licenseAdmin;
    @Autowired DataRepositoryRepository repositories;
    @Autowired DatasetRepository datasets;

    private UUID tenantId;
    private String vicSubject;
    private String nelSubject;
    private UUID project;
    private DataRepository repo;
    private Dataset dataset;

    @BeforeEach
    void setUp() throws Exception {
        TenantSeeder seeder = new TenantSeeder(tenants, users, licenseAdmin);
        TenantSeeder.Seeded seeded = seeder.tenant("routes", "Routes", LicensePlan.PRO);
        tenantId = seeded.tenantId();
        String adaSubject = "ada-" + seeded.suffix();
        vicSubject = "vic-" + seeded.suffix();
        nelSubject = "nel-" + seeded.suffix();
        seeder.member(tenantId, adaSubject, "Ada Admin", TenantRole.MEMBER);
        UUID viewerId = seeder.member(tenantId, vicSubject, "Vic Viewer", TenantRole.MEMBER).user().id();
        seeder.member(tenantId, nelSubject, "Nel Outsider", TenantRole.MEMBER);

        String body = mockMvc.perform(post("/api/projects").with(as(adaSubject))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"routes-" + UUID.randomUUID() + "\",\"description\":\"\"}"))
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
    }

    private RequestPostProcessor as(String subject) {
        return JwtTestHelper.subject(subject, tenantId);
    }

    private static final Pattern VARIABLE = Pattern.compile("\\{([^}/]+)}");

    /** Every handled route whose path starts with a project, keyed as {@link #ROUTES} is. */
    private Map<String, RequestMappingInfo> projectRoutes() {
        Map<String, RequestMappingInfo> routes = new TreeMap<>();
        for (RequestMappingInfo info : mappings.getHandlerMethods().keySet()) {
            boolean multipart = info.getConsumesCondition().getConsumableMediaTypes().stream()
                    .anyMatch(MediaType.MULTIPART_FORM_DATA::includes);
            for (String pattern : info.getPatternValues()) {
                if (!pattern.startsWith("/api/projects/{")) {
                    continue;
                }
                Set<RequestMethod> methods = info.getMethodsCondition().getMethods();
                // A mapping with no method answers every method; it must be classified as such.
                for (RequestMethod method : methods.isEmpty() ? Set.of(RequestMethod.values()) : methods) {
                    routes.put(method + " " + pattern + (multipart ? MULTIPART : ""), info);
                }
            }
        }
        return routes;
    }

    private MockHttpServletResponse call(String key, String subject) throws Exception {
        Route route = ROUTES.get(key);
        String method = key.substring(0, key.indexOf(' '));
        boolean multipart = key.endsWith(MULTIPART);
        String pattern = key.substring(key.indexOf(' ') + 1, multipart ? key.length() - MULTIPART.length() : key.length());
        Matcher m = VARIABLE.matcher(pattern);
        StringBuilder path = new StringBuilder();
        boolean first = true;
        while (m.find()) {
            String value;
            if (first) {
                value = project.toString();
                first = false;
            } else if (m.group(1).equals("repositoryId")) {
                value = repo.id().toString();
            } else if (m.group(1).equals("datasetId")) {
                value = dataset.id().toString();
            } else {
                value = UUID.randomUUID().toString();
            }
            m.appendReplacement(path, value);
        }
        m.appendTail(path);
        if (route.query() != null) {
            path.append('?').append(route.query());
        }

        AbstractMockHttpServletRequestBuilder<?> request;
        if (multipart) {
            request = MockMvcRequestBuilders.multipart(HttpMethod.valueOf(method), path.toString())
                    .file(new MockMultipartFile("file", "a.csv", "text/csv", "a\n1\n".getBytes()))
                    .file(new MockMultipartFile("dataset", "", MediaType.APPLICATION_JSON_VALUE,
                            "{\"name\":\"d\",\"description\":\"\"}".getBytes()));
        } else {
            MockHttpServletRequestBuilder plain =
                    MockMvcRequestBuilders.request(HttpMethod.valueOf(method), path.toString());
            if (route.body() != null) {
                plain.contentType(MediaType.APPLICATION_JSON)
                        .content(route.body().replace("$D", dataset.id().toString()));
            }
            request = plain;
        }
        return mockMvc.perform(request.with(as(subject))).andReturn().getResponse();
    }

    @Test
    @DisplayName("every route with a project in its path is classified, and every classified route exists")
    void everyRouteIsClassified() {
        Set<String> found = projectRoutes().keySet();
        TreeSet<String> unclassified = new TreeSet<>(found);
        unclassified.removeAll(ROUTES.keySet());
        TreeSet<String> gone = new TreeSet<>(ROUTES.keySet());
        gone.removeAll(found);
        assertThat(unclassified).as("routes found but not classified here").isEmpty();
        assertThat(gone).as("classified routes that no longer exist").isEmpty();
    }

    @Test
    @DisplayName("every route without a project in its path is reviewed: what it returns, and how it keeps to the caller's projects")
    void everyRouteWithoutAProjectIsReviewed() {
        Set<String> found = new TreeSet<>();
        for (RequestMappingInfo info : mappings.getHandlerMethods().keySet()) {
            for (String pattern : info.getPatternValues()) {
                if (pattern.startsWith("/api/projects/{")) {
                    continue;
                }
                Set<RequestMethod> methods = info.getMethodsCondition().getMethods();
                if (methods.isEmpty()) {
                    found.add("ANY " + pattern);
                }
                for (RequestMethod method : methods) {
                    found.add(method + " " + pattern);
                }
            }
        }
        TreeSet<String> unreviewed = new TreeSet<>(found);
        unreviewed.removeAll(OTHER_ROUTES.keySet());
        TreeSet<String> gone = new TreeSet<>(OTHER_ROUTES.keySet());
        gone.removeAll(found);
        assertThat(unreviewed).as("routes without a project in the path that nobody has reviewed").isEmpty();
        assertThat(gone).as("reviewed routes that no longer exist").isEmpty();
    }

    @Test
    @DisplayName("a tenant member outside the project gets the 404 of a missing project from every route")
    void outsiderGetsNotFoundEverywhere() throws Exception {
        List<String> wrong = new ArrayList<>();
        for (String key : new TreeSet<>(projectRoutes().keySet())) {
            if (!ROUTES.containsKey(key)) {
                continue; // everyRouteIsClassified reports it
            }
            MockHttpServletResponse response = call(key, nelSubject);
            if (response.getStatus() != 404
                    || !response.getContentAsString().contains("project not found: " + project)) {
                wrong.add(key + " -> " + response.getStatus() + " " + response.getContentAsString());
            }
        }
        assertThat(wrong).as("routes that did not answer an outsider as a missing project").isEmpty();
    }

    @Test
    @DisplayName("a viewer is refused every change with 403 PROJECT_ROLE_REQUIRED, and no read")
    void viewerIsRefusedChangesOnly() throws Exception {
        List<String> wrong = new ArrayList<>();
        for (String key : new TreeSet<>(projectRoutes().keySet())) {
            Route route = ROUTES.get(key);
            if (route == null) {
                continue;
            }
            MockHttpServletResponse response = call(key, vicSubject);
            String body = response.getContentAsString();
            boolean roleRefusal = response.getStatus() == 403 && body.contains("\"PROJECT_ROLE_REQUIRED\"");
            boolean projectHidden = response.getStatus() == 404 && body.contains("project not found");
            if (route.access() == Access.READ ? roleRefusal || projectHidden : !roleRefusal) {
                wrong.add(route.access() + " " + key + " -> " + response.getStatus() + " " + body);
            }
        }
        assertThat(wrong).as("routes whose answer to a viewer disagrees with their classification").isEmpty();
    }
}
