package edu.upc.dtak.aran.app.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import edu.upc.dtak.aran.app.BaseIntegrationTest;
import edu.upc.dtak.aran.app.JwtTestHelper;
import edu.upc.dtak.aran.app.testsupport.TenantSeeder;
import edu.upc.dtak.aran.core.domain.ApiTokenScope;
import edu.upc.dtak.aran.core.domain.DataProduct;
import edu.upc.dtak.aran.core.domain.DataProductRepository;
import edu.upc.dtak.aran.core.domain.LicensePlan;
import edu.upc.dtak.aran.core.domain.ProductColumn;
import edu.upc.dtak.aran.core.domain.TenantRepository;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.domain.UserRepository;
import edu.upc.dtak.aran.core.licensing.LicenseAdminPort;
import edu.upc.dtak.aran.core.service.ApiTokenService;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.hamcrest.Matchers;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.http.MediaType;
import org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.JwtRequestPostProcessor;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;

/**
 * A lake that refuses connections, through the real client, service and dispatcher: the route
 * answers 503 naming the component, not the generic 500, and the body carries no address.
 */
@DisplayName("A neighbour that is down answers 503 through the dispatcher")
// Its lake URL gives it a context of its own, which nothing else reuses: closed after the class
// so the suite's cached contexts do not outgrow the test heap.
@org.springframework.test.annotation.DirtiesContext
class DependencyUnavailableIT extends BaseIntegrationTest {

    private static final UUID TENANT_ID = UUID.fromString("00000000-0000-0000-0000-000000000001");
    private static final int CLOSED_PORT = closedPort();

    @Autowired
    private MockMvc mockMvc;
    @Autowired TenantRepository tenants;
    @Autowired UserRepository users;
    @Autowired LicenseAdminPort licenseAdmin;
    @Autowired DataProductRepository products;
    @Autowired ApiTokenService apiTokens;
    @org.springframework.boot.test.web.server.LocalServerPort
    private int port;

    @DynamicPropertySource
    static void unreachableLake(DynamicPropertyRegistry registry) {
        registry.add("aran.lake.url", () -> "http://127.0.0.1:" + CLOSED_PORT);
    }

    private static int closedPort() {
        try (ServerSocket socket = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            return socket.getLocalPort();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    @Test
    @DisplayName("the storage read with the lake down answers 503, component LAKE, with no address")
    void lakeDownIs503() throws Exception {
        mockMvc.perform(get("/api/tenant/admin/storage").with(JwtTestHelper.alice(TENANT_ID)))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.status").value(503))
                .andExpect(jsonPath("$.errorCode").value("DEPENDENCY_UNAVAILABLE"))
                .andExpect(jsonPath("$.component").value("LAKE"))
                .andExpect(jsonPath("$.detail").value(
                        Matchers.startsWith("The lake storage service is not reachable right now.")))
                .andExpect(jsonPath("$.detail").value(
                        Matchers.not(Matchers.containsString(String.valueOf(CLOSED_PORT)))));
    }

    /** A project with one built product whose snapshot lives in the (unreachable) lake. */
    private record Built(JwtRequestPostProcessor owner, UUID ownerId, TenantSeeder.Seeded tenant,
                         UUID project, DataProduct product) {}

    private Built builtProduct(String name) throws Exception {
        TenantSeeder seeder = new TenantSeeder(tenants, users, licenseAdmin);
        TenantSeeder.Seeded seeded = seeder.tenant("dun", "Lake down", LicensePlan.PRO);
        TenantSeeder.Member member = seeder.member(seeded.tenantId(), "dun-owner-" + seeded.suffix(),
                "Owner", TenantRole.OWNER);
        JwtRequestPostProcessor owner = member.as();
        String body = mockMvc.perform(post("/api/projects").with(owner)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"dun-" + UUID.randomUUID() + "\",\"description\":\"\"}"))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString();
        UUID project = UUID.fromString(com.jayway.jsonpath.JsonPath.read(body, "$.id"));
        String columns = ProductColumn.toJson(List.of(new ProductColumn("title", "VARCHAR", java.sql.Types.VARCHAR)));
        DataProduct product = products.save(seeded.context(), DataProduct.draft(UUID.randomUUID(),
                seeded.tenantId(), project, name, "", "SELECT Paper.title FROM Paper",
                UUID.randomUUID(), null, Instant.now())
                .materialized("snap-" + UUID.randomUUID(), 3L, columns, Instant.now()));
        return new Built(owner, member.user().id(), seeded, project, product);
    }

    @Test
    @DisplayName("a product preview with the lake down answers 503 LAKE, not a failed query carrying the engine's text")
    void productPreviewWithTheLakeDownIs503() throws Exception {
        Built built = builtProduct("preview_lake_down");

        mockMvc.perform(get("/api/projects/{p}/products/{id}/preview", built.project(), built.product().id())
                        .with(built.owner()))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.errorCode").value("DEPENDENCY_UNAVAILABLE"))
                .andExpect(jsonPath("$.component").value("LAKE"))
                .andExpect(jsonPath("$.detail").value(
                        Matchers.startsWith("The lake storage service is not reachable right now.")));
    }

    @Test
    @DisplayName("an Iceberg client reading a product's data file with the lake down gets 503 in the Iceberg error body, with no address")
    void icebergDataFileWithTheLakeDownIs503() throws Exception {
        Built built = builtProduct("iceberg_lake_down");

        String body = mockMvc.perform(get("/api/iceberg/files/{p}/{s}/data/data.parquet",
                                built.product().id(), built.product().snapshotId())
                        .with(built.owner()))
                .andExpect(status().isServiceUnavailable())
                // The Iceberg REST specification's error body, which an Iceberg client reads.
                .andExpect(jsonPath("$.error.type").value("ServiceUnavailableException"))
                .andExpect(jsonPath("$.error.code").value(503))
                // Aran's own members ride along for Aran's own download page.
                .andExpect(jsonPath("$.error.errorCode").value("DEPENDENCY_UNAVAILABLE"))
                .andExpect(jsonPath("$.error.component").value("LAKE"))
                .andExpect(jsonPath("$.error.stack").doesNotExist())
                .andExpect(jsonPath("$.error.message").value(
                        Matchers.startsWith("The lake storage service is not reachable right now.")))
                .andReturn().getResponse().getContentAsString();
        assertThat(body).doesNotContain(String.valueOf(CLOSED_PORT));
    }

    @Test
    @DisplayName("a JDBC statement over a product with the lake down fails with the outage sentence and no address")
    void jdbcStatementWithTheLakeDownCarriesTheSentence() throws Exception {
        Built built = builtProduct("jdbc_lake_down");
        // A JDBC client presents an API token inside HTTP Basic; the route takes no session.
        String secret = apiTokens.create(built.tenant().context(), built.ownerId(), "jdbc-down",
                ApiTokenScope.READ, null).secret();
        String basic = "Basic " + java.util.Base64.getEncoder().encodeToString(
                ("aran:" + secret).getBytes(java.nio.charset.StandardCharsets.UTF_8));
        String connection = "c-" + UUID.randomUUID();
        avatica(basic, "{\"request\":\"openConnection\",\"connectionId\":\"" + connection
                + "\",\"info\":{}}");
        String created = avatica(basic, "{\"request\":\"createStatement\",\"connectionId\":\""
                + connection + "\"}");
        int statement = com.jayway.jsonpath.JsonPath.read(created, "$.statementId");

        String error = avatica(basic, "{\"request\":\"prepareAndExecute\",\"connectionId\":\""
                + connection + "\",\"statementId\":" + statement
                + ",\"sql\":\"SELECT * FROM products.jdbc_lake_down\",\"maxRowsTotal\":-1,"
                + "\"maxRowsInFirstFrame\":-1}");

        assertThat((String) com.jayway.jsonpath.JsonPath.read(error, "$.response")).isEqualTo("error");
        assertThat((String) com.jayway.jsonpath.JsonPath.read(error, "$.errorMessage"))
                .contains("The lake storage service is not reachable right now.");
        assertThat(error).doesNotContain(String.valueOf(CLOSED_PORT)).doesNotContain("127.0.0.1");
        assertThat((List<?>) com.jayway.jsonpath.JsonPath.read(error, "$.exceptions"))
                .as("the error frame carries no server stack trace").isEmpty();
    }

    @Test
    @DisplayName("the real JDBC driver shows the outage sentence, with no server trace and no class of ours")
    void realDriverShowsTheOutageSentenceWithoutATrace() throws Exception {
        Built built = builtProduct("jdbc_driver_lake_down");
        String secret = apiTokens.create(built.tenant().context(), built.ownerId(), "jdbc-driver-down",
                ApiTokenScope.READ, null).secret();
        Class.forName("org.apache.calcite.avatica.remote.Driver");
        String url = "jdbc:avatica:remote:url=http://localhost:" + port + "/api/jdbc"
                + ";serialization=json;authentication=BASIC;avatica_user=aran;avatica_password=" + secret;
        try (java.sql.Connection conn = java.sql.DriverManager.getConnection(url)) {
            java.sql.SQLException outage = edu.upc.dtak.aran.app.testsupport.JdbcClientErrors
                    .assertCleanServerError(conn, "SELECT * FROM products.jdbc_driver_lake_down",
                            "The lake storage service is not reachable right now.");
            assertThat(outage.getSQLState()).as("a neighbour that is down is class 08").isEqualTo("08006");
            assertThat(outage.getMessage()).contains("[DEPENDENCY_UNAVAILABLE] ");
        }
    }

    private String avatica(String authorization, String request) throws Exception {
        var response = mockMvc.perform(post("/api/jdbc").header("Authorization", authorization)
                        .contentType(MediaType.APPLICATION_JSON).content(request))
                .andReturn().getResponse();
        String body = response.getContentAsString();
        assertThat(body).as("status %d for %s", response.getStatus(), request).isNotEmpty();
        return body;
    }
}
