package edu.upc.dtak.aran.app.web;

import edu.upc.dtak.aran.app.BaseIntegrationTest;
import edu.upc.dtak.aran.app.JwtTestHelper;
import edu.upc.dtak.aran.core.domain.ConnectionCause;
import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.domain.DriverDownloader;
import edu.upc.dtak.aran.core.domain.Membership;
import edu.upc.dtak.aran.core.domain.Project;
import edu.upc.dtak.aran.core.domain.ProjectMember;
import edu.upc.dtak.aran.core.domain.ProjectRole;
import edu.upc.dtak.aran.core.domain.ProjectRepository;
import edu.upc.dtak.aran.core.domain.RelationalDatabaseRepository;
import edu.upc.dtak.aran.core.domain.TenantRepository;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.domain.User;
import edu.upc.dtak.aran.core.domain.UserRepository;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.service.DataRepositoryService;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import jakarta.persistence.EntityManager;
import java.net.URI;
import java.sql.Driver;
import java.sql.DriverManager;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;
import org.testcontainers.containers.PostgreSQLContainer;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.notNullValue;
import static org.hamcrest.Matchers.nullValue;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * UI audit J2-F1, against a real password-protected PostgreSQL: a stored
 * repository tests green through the route the repositories list now uses, while the GET body
 * posted back to the body-only route — the list's old path — is refused instead of dialing the
 * {@code ********} mask. J2-F19: the list reads the recorded check and dials nothing.
 *
 * <p>The source is a PostgreSQL server of its own with a real password, which is all the finding
 * is about.
 * {@link ClasspathDriverConfig} hands back the driver already on the test classpath instead of the
 * pinned Maven Central download, as {@code SchemaQualifiedJdbcPreviewIT} does.
 */
@Import(RepositoryConnectionCheckIT.ClasspathDriverConfig.class)
@Transactional
@DisplayName("Stored-repository connection tests (J2-F1, J2-F19)")
class RepositoryConnectionCheckIT extends BaseIntegrationTest {

    private static final UUID TENANT_ID = UUID.fromString("00000000-0000-0000-0000-000000000001");
    private static final UUID PROJECT_ID = UUID.fromString("00000000-0000-0000-0000-000000000002");

    @TestConfiguration
    static class ClasspathDriverConfig {
        @Bean
        @Primary
        DriverDownloader classpathDriverDownloader(@Value("${spring.datasource.url}") String url) {
            return new DriverDownloader() {
                @Override public Driver loadDriver(String engine) throws Exception {
                    return DriverManager.getDriver(url);
                }
            };
        }
    }

    @Autowired MockMvc mockMvc;
    @Autowired UserRepository userRepository;
    @Autowired TenantRepository tenantRepository;
    @Autowired ProjectRepository projectRepository;
    @Autowired DataRepositoryRepository repositoryStore;
    @Autowired JdbcTemplate jdbc;
    @Autowired EntityManager entityManager;
    @Autowired DataRepositoryService repositoryService;

    /**
     * A source server of its own: the suite's own database is one of Aran's own services, which
     * the outbound guard refuses as a data source ({@code OwnServiceRepositoryTargetIT}).
     */
    private static final PostgreSQLContainer<?> SOURCE = new PostgreSQLContainer<>("postgres:17")
            .withDatabaseName("srcdb")
            .withUsername("src")
            .withPassword("src-pw");

    @BeforeAll
    static void startSource() throws Exception {
        SOURCE.start();
        // One table, so a passing test has something to count.
        try (var conn = DriverManager.getConnection(SOURCE.getJdbcUrl(), SOURCE.getUsername(), SOURCE.getPassword());
             var statement = conn.createStatement()) {
            statement.execute("CREATE TABLE public.events (id INT)");
        }
    }

    @AfterAll
    static void stopSource() {
        SOURCE.stop();
    }

    private final String datasourceUser = SOURCE.getUsername();
    private final String datasourcePassword = SOURCE.getPassword();

    private UUID repoId;
    private URI source;
    private AuthenticatedUser caller;

    @BeforeEach
    void setUp() {
        User alice = userRepository.findBySubject(JwtTestHelper.ALICE_SUBJECT)
                .orElseGet(() -> userRepository.save(new User(UUID.randomUUID(),
                        JwtTestHelper.ALICE_SUBJECT, JwtTestHelper.ALICE_EMAIL,
                        JwtTestHelper.ALICE_NAME, Instant.now())));
        if (tenantRepository.findMembership(alice.id(), TENANT_ID).isEmpty()) {
            tenantRepository.saveMembership(new Membership(
                    UUID.randomUUID(), alice.id(), TENANT_ID, TenantRole.OWNER, Instant.now()));
        }
        TenantContext tenant = new TenantContext(TENANT_ID.toString());
        if (projectRepository.findById(tenant, PROJECT_ID).isEmpty()) {
            projectRepository.save(tenant, new Project(PROJECT_ID, TENANT_ID,
                    "Connection check project", "", alice.id(), Instant.now()));
            projectRepository.addMember(tenant,
                    new ProjectMember(UUID.randomUUID(), PROJECT_ID, alice.id(), Instant.now(), ProjectRole.ADMIN));
        }

        caller = new AuthenticatedUser(alice.id(), JwtTestHelper.ALICE_SUBJECT, TENANT_ID, TenantRole.OWNER);
        // jdbc:postgresql://host:port/db?… — the part after "jdbc:" parses as a URI.
        source = URI.create(SOURCE.getJdbcUrl().substring("jdbc:".length()));
        repoId = UUID.randomUUID();
        repositoryStore.save(tenant, new RelationalDatabaseRepository(repoId, PROJECT_ID, TENANT_ID,
                "password-protected-pg", "", "POSTGRESQL", source.getHost(), source.getPort(),
                source.getPath().substring(1), datasourceUser, datasourcePassword, "public", false));
        entityManager.flush();
    }

    private String relationalBody(String host, String password) {
        return """
                {"type":"RELATIONAL_DB","name":"password-protected-pg","description":"",
                 "engine":"POSTGRESQL","host":"%s","port":%d,"database":"%s",
                 "username":"%s","password":"%s","schema":"public","federated":false}
                """.formatted(host, source.getPort(), source.getPath().substring(1), datasourceUser, password);
    }

    @Test
    @DisplayName("the stored repository tests green, and the list then shows that check without dialing")
    void storedRepositoryTestsGreenAndIsRecorded() throws Exception {
        mockMvc.perform(get("/api/projects/{p}/repositories", PROJECT_ID).with(JwtTestHelper.alice(TENANT_ID)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[?(@.id=='%s')].password".formatted(repoId)).value("********"))
                .andExpect(jsonPath("$[?(@.id=='%s')].lastConnectionCheck".formatted(repoId))
                        .value(org.hamcrest.Matchers.contains(nullValue())));

        mockMvc.perform(post("/api/projects/{p}/repositories/{r}/test-connection", PROJECT_ID, repoId)
                        .with(JwtTestHelper.alice(TENANT_ID)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.message").value(containsString("Connected")))
                .andExpect(jsonPath("$.testedAt").value(notNullValue()))
                .andExpect(jsonPath("$.cause").value(nullValue()))
                .andExpect(jsonPath("$.fields").isEmpty());

        mockMvc.perform(get("/api/projects/{p}/repositories", PROJECT_ID).with(JwtTestHelper.alice(TENANT_ID)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[?(@.id=='%s')].lastConnectionCheck.success".formatted(repoId))
                        .value(org.hamcrest.Matchers.contains(true)));
    }

    @Test
    @DisplayName("the GET body posted back to the body-only route is refused, not dialed with the mask")
    void maskedBodyIsRefused() throws Exception {
        mockMvc.perform(post("/api/projects/{p}/repositories/test-connection", PROJECT_ID)
                        .with(JwtTestHelper.alice(TENANT_ID))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(relationalBody(source.getHost(), "********")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(false))
                .andExpect(jsonPath("$.message").value("Password not provided"))
                .andExpect(jsonPath("$.cause").value("SETTINGS_REFUSED"))
                .andExpect(jsonPath("$.fields[0]").value("password"));
    }

    @Test
    @DisplayName("a failed test answers 200 with its cause and the fields it concerns")
    void failedTestCarriesCauseAndFields() throws Exception {
        mockMvc.perform(post("/api/projects/{p}/repositories/test-connection", PROJECT_ID)
                        .with(JwtTestHelper.alice(TENANT_ID))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(relationalBody(source.getHost(), "wrong-pw-7")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(false))
                .andExpect(jsonPath("$.cause").value("AUTHENTICATION"))
                .andExpect(jsonPath("$.fields[0]").value("username"))
                .andExpect(jsonPath("$.fields[1]").value("password"))
                .andExpect(jsonPath("$.message").value("The server did not accept this Username and Password. Check both."));
    }

    @Test
    @DisplayName("the edit dialog's settings are tested with the stored password behind the mask")
    void editsKeepTheStoredPassword() throws Exception {
        mockMvc.perform(post("/api/projects/{p}/repositories/{r}/test-connection", PROJECT_ID, repoId)
                        .with(JwtTestHelper.alice(TENANT_ID))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(relationalBody(source.getHost(), "********")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true));
    }

    @Test
    @DisplayName("a masked password aimed at a new host is a 400, not a probe (F-CRED-5)")
    void maskedPasswordCannotBeRedirected() throws Exception {
        mockMvc.perform(post("/api/projects/{p}/repositories/{r}/test-connection", PROJECT_ID, repoId)
                        .with(JwtTestHelper.alice(TENANT_ID))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(relationalBody("attacker.invalid", "********")))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail").value(containsString("Re-enter the credential")));
    }

    @Test
    @DisplayName("a save forgets the last check, and deleting the repository deletes it (V46 cascade)")
    void saveForgetsAndDeleteCascades() throws Exception {
        mockMvc.perform(post("/api/projects/{p}/repositories/{r}/test-connection", PROJECT_ID, repoId)
                        .with(JwtTestHelper.alice(TENANT_ID)))
                .andExpect(status().isOk());
        entityManager.flush();
        assertEquals(1, checkRows());

        mockMvc.perform(put("/api/projects/{p}/repositories/{r}", PROJECT_ID, repoId)
                        .with(JwtTestHelper.alice(TENANT_ID))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(relationalBody(source.getHost(), "********")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.lastConnectionCheck").value(nullValue()));
        entityManager.flush();
        assertEquals(0, checkRows());

        mockMvc.perform(post("/api/projects/{p}/repositories/{r}/test-connection", PROJECT_ID, repoId)
                        .with(JwtTestHelper.alice(TENANT_ID)))
                .andExpect(status().isOk());
        entityManager.flush();
        mockMvc.perform(delete("/api/projects/{p}/repositories/{r}", PROJECT_ID, repoId)
                        .with(JwtTestHelper.alice(TENANT_ID)))
                .andExpect(status().isNoContent());
        entityManager.flush();
        assertEquals(0, checkRows());
    }

    @Test
    @DisplayName("a check that began before the repository's last save is not shown — a test racing a save")
    void aCheckOlderThanTheLastSaveIsNotShown() throws Exception {
        mockMvc.perform(post("/api/projects/{p}/repositories/{r}/test-connection", PROJECT_ID, repoId)
                        .with(JwtTestHelper.alice(TENANT_ID)))
                .andExpect(status().isOk());
        entityManager.flush();

        // A save that lands after the test read its configuration — here straight through the
        // port, so the service's own delete of the check does not hide what the query does.
        TenantContext tenant = new TenantContext(TENANT_ID.toString());
        repositoryStore.save(tenant, new RelationalDatabaseRepository(repoId, PROJECT_ID, TENANT_ID,
                "password-protected-pg", "", "POSTGRESQL", "moved.invalid", source.getPort(),
                source.getPath().substring(1), datasourceUser, datasourcePassword, "public", false));
        entityManager.flush();
        assertEquals(1, checkRows());

        mockMvc.perform(get("/api/projects/{p}/repositories", PROJECT_ID).with(JwtTestHelper.alice(TENANT_ID)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[?(@.id=='%s')].lastConnectionCheck".formatted(repoId))
                        .value(org.hamcrest.Matchers.contains(nullValue())));
    }

    @Test
    @DisplayName("a tenant member outside the project cannot dial its stored credentials: 404")
    void nonMemberCannotTestAStoredRepository() throws Exception {
        String bobSubject = "bob-" + UUID.randomUUID();
        User bob = userRepository.save(new User(UUID.randomUUID(), bobSubject, bobSubject + "@example.com",
                "Bob Member", Instant.now()));
        tenantRepository.saveMembership(new Membership(
                UUID.randomUUID(), bob.id(), TENANT_ID, TenantRole.MEMBER, Instant.now()));

        mockMvc.perform(post("/api/projects/{p}/repositories/{r}/test-connection", PROJECT_ID, repoId)
                        .with(JwtTestHelper.subject(bobSubject, TENANT_ID)))
                .andExpect(status().isNotFound());
        entityManager.flush();
        assertEquals(0, checkRows());
    }

    @Test
    @DisplayName("another project's repository cannot be tested through this project's route")
    void anotherProjectsRepositoryIsNotTestable() throws Exception {
        TenantContext tenant = new TenantContext(TENANT_ID.toString());
        UUID otherProject = UUID.randomUUID();
        User alice = userRepository.findBySubject(JwtTestHelper.ALICE_SUBJECT).orElseThrow();
        projectRepository.save(tenant, new Project(otherProject, TENANT_ID, "Other project " + otherProject,
                "", alice.id(), Instant.now()));
        projectRepository.addMember(tenant,
                new ProjectMember(UUID.randomUUID(), otherProject, alice.id(), Instant.now(), ProjectRole.ADMIN));
        UUID otherRepo = UUID.randomUUID();
        repositoryStore.save(tenant, new RelationalDatabaseRepository(otherRepo, otherProject, TENANT_ID,
                "other-pg", "", "POSTGRESQL", source.getHost(), source.getPort(),
                source.getPath().substring(1), datasourceUser, datasourcePassword, "public", false));
        entityManager.flush();

        mockMvc.perform(post("/api/projects/{p}/repositories/{r}/test-connection", PROJECT_ID, otherRepo)
                        .with(JwtTestHelper.alice(TENANT_ID)))
                .andExpect(status().isNotFound());
        entityManager.flush();
        Integer rows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM repository_connection_check WHERE repository_id = ?", Integer.class, otherRepo);
        assertEquals(0, rows == null ? 0 : rows);
    }

    private int checkRows() {
        Integer rows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM repository_connection_check WHERE repository_id = ?", Integer.class, repoId);
        return rows == null ? 0 : rows;
    }

    private RelationalDatabaseRepository variant(int port, String database, String password, String schema) {
        return new RelationalDatabaseRepository(UUID.randomUUID(), PROJECT_ID, TENANT_ID,
                "variant", "", "POSTGRESQL", source.getHost(), port, database, datasourceUser, password,
                schema, false);
    }

    private DataRepositoryService.ConnectionTestResult test(RelationalDatabaseRepository repository) {
        var result = repositoryService.testConnection(caller, PROJECT_ID, repository);
        // Whatever the cause, the answer never carries a password or the connection string.
        String shown = result.message() + " " + result.details();
        assertThat(shown).doesNotContain(datasourcePassword).doesNotContain("wrong-pw-7").doesNotContain("jdbc:");
        return result;
    }

    @Test
    @DisplayName("a real PostgreSQL: a passing test counts the tables of the schema it names")
    void passCountsTheSchemasTables() {
        var result = test(variant(source.getPort(), "srcdb", datasourcePassword, "public"));

        assertThat(result.success()).isTrue();
        assertThat(result.message()).startsWith("Connected to POSTGRESQL at ")
                .endsWith("Schema 'public' has 1 table or view Aran can list.");
    }

    @Test
    @DisplayName("a real PostgreSQL: a wrong password is AUTHENTICATION on the Username and Password")
    void wrongPassword() {
        var result = test(variant(source.getPort(), "srcdb", "wrong-pw-7", "public"));

        assertThat(result.cause()).isEqualTo(ConnectionCause.AUTHENTICATION);
        assertThat(result.fields()).containsExactly("username", "password");
        assertThat(result.details()).contains("28P01");
    }

    @Test
    @DisplayName("a real PostgreSQL: an unknown database is DATABASE_NOT_FOUND on the Database Name")
    void unknownDatabase() {
        var result = test(variant(source.getPort(), "nodb", datasourcePassword, "public"));

        assertThat(result.cause()).isEqualTo(ConnectionCause.DATABASE_NOT_FOUND);
        assertThat(result.fields()).containsExactly("database");
        assertThat(result.message()).isEqualTo("The server has no database named 'nodb'. Check the Database Name.");
    }

    @Test
    @DisplayName("a real PostgreSQL: a port nothing listens on is CONNECTION_REFUSED on the Port")
    void refusedPort() throws Exception {
        int closed;
        try (var socket = new java.net.ServerSocket(0)) {
            closed = socket.getLocalPort();
        }
        var result = test(variant(closed, "srcdb", datasourcePassword, "public"));

        assertThat(result.cause()).isEqualTo(ConnectionCause.CONNECTION_REFUSED);
        assertThat(result.fields()).containsExactly("port", "host");
    }

    @Test
    @DisplayName("a real PostgreSQL: a schema that does not exist fails on the Schema field instead of passing empty")
    void unknownSchema() {
        var result = test(variant(source.getPort(), "srcdb", datasourcePassword, "pubic"));

        assertThat(result.success()).isFalse();
        assertThat(result.cause()).isEqualTo(ConnectionCause.SCHEMA_NOT_FOUND);
        assertThat(result.fields()).containsExactly("schema");
    }
}

