package edu.upc.dtak.aran.app.web;

import edu.upc.dtak.aran.app.BaseIntegrationTest;
import edu.upc.dtak.aran.app.JwtTestHelper;

import edu.upc.dtak.aran.core.domain.LicensePlan;
import edu.upc.dtak.aran.core.domain.Membership;
import edu.upc.dtak.aran.core.domain.Tenant;
import edu.upc.dtak.aran.core.domain.TenantRepository;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.domain.User;
import edu.upc.dtak.aran.core.domain.UserRepository;
import edu.upc.dtak.aran.core.licensing.LicenseAdminPort;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Integration tests for {@link ProjectController}.
 *
 * <p>Uses a real Postgres container (via {@link BaseIntegrationTest}) and {@link JwtTestHelper} to
 * build mock JWTs — no Keycloak required.
 *
 * <p><b>Every test gets its own tenant.</b> The container is shared across the whole class (and
 * the whole module) and nothing rolls back between tests, so a class-wide tenant makes each test's
 * result depend on which ones ran before it: {@code returns_empty_list} would see the project
 * {@code creates_project} left behind, and the license-limit test would consume the quota the
 * creation test needs. A fresh tenant per test removes the ordering dependency and is what lets
 * {@code returns_empty_list} assert <em>empty</em> rather than merely <em>is an array</em> — the
 * shape assertion it used to make could not fail.
 *
 * <p>The tenant role of a caller comes from its {@code membership} row, not from the token, so
 * each role under test is seeded as a real membership.
 */
@DisplayName("ProjectController")
class ProjectControllerIT extends BaseIntegrationTest {

    @Autowired
    MockMvc mockMvc;

    @Autowired
    UserRepository userRepository;

    @Autowired
    TenantRepository tenantRepository;

    @Autowired
    LicenseAdminPort licenseAdmin;

    @Autowired
    private org.springframework.jdbc.core.JdbcTemplate jdbcTemplate;

    /** The tenant for the current test. */
    UUID tenantId;

    /** Seeded MEMBER of {@link #tenantId} — the caller for tenant-role gate tests. */
    static final String BOB_SUBJECT_PREFIX = "bob-";
    String bobSubject;

    /** Seeded user with NO membership in {@link #tenantId} — the target for cross-tenant tests. */
    UUID carolId;

    /**
     * Nothing rolls back here, and the seeded tenant's FREE plan allows three projects: what this
     * class leaves behind is what the next class to create a project in that tenant runs into
     * (DatasetBootstrapIntegrationIT hit "maxProjects 3 / 3" once the Tier A merge changed the
     * class order). Leave the tenant as this class found it: without projects.
     */
    @org.junit.jupiter.api.AfterEach
    void tearDown() {
        jdbcTemplate.update("DELETE FROM project_member");
        jdbcTemplate.update("DELETE FROM project");
    }

    @BeforeEach
    void setUp() {
        tenantId = UUID.fromString("00000000-0000-0000-0000-000000000001");
        jdbcTemplate.update("DELETE FROM project_member");
        jdbcTemplate.update("DELETE FROM project");
        jdbcTemplate.update("DELETE FROM membership WHERE tenant_id = ? AND user_id != '00000000-0000-0000-0000-000000000002'", tenantId);

        var alice = findOrCreateUser(JwtTestHelper.ALICE_SUBJECT,
                JwtTestHelper.ALICE_EMAIL, JwtTestHelper.ALICE_NAME);
        if (tenantRepository.findMembership(alice.id(), tenantId).isEmpty()) {
            tenantRepository.saveMembership(new Membership(
                    UUID.randomUUID(), alice.id(), tenantId, TenantRole.OWNER, Instant.now()));
        }

        bobSubject = BOB_SUBJECT_PREFIX + UUID.randomUUID();
        var bob = findOrCreateUser(bobSubject, bobSubject + "@example.com", "Bob Member");
        tenantRepository.saveMembership(new Membership(
                UUID.randomUUID(), bob.id(), tenantId, TenantRole.MEMBER, Instant.now()));

        // Carol exists as a user but is deliberately given no membership in this tenant.
        String carolSubject = "carol-" + UUID.randomUUID();
        carolId = findOrCreateUser(carolSubject, carolSubject + "@example.com", "Carol Outsider").id();
    }

    private User findOrCreateUser(String subject, String email, String name) {
        return userRepository.findBySubject(subject)
                .orElseGet(() -> userRepository.save(new User(
                        UUID.randomUUID(), subject, email, name, Instant.now())));
    }

    /** Creates a project as alice and returns its id. */
    private UUID createProjectAsAlice(String name) throws Exception {
        String body = mockMvc.perform(post("/api/projects")
                        .with(JwtTestHelper.alice(tenantId))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"" + name + "\",\"description\":\"desc\"}"))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString();
        return UUID.fromString(com.jayway.jsonpath.JsonPath.read(body, "$.id"));
    }

    @Nested
    @DisplayName("GET /api/projects")
    class ListProjects {

        @Test
        @DisplayName("returns an empty list when the tenant has no projects")
        void returns_empty_list() throws Exception {
            mockMvc.perform(get("/api/projects")
                            .with(JwtTestHelper.alice(tenantId)))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$").isArray())
                    .andExpect(jsonPath("$.length()").value(0));
        }

        @Test
        @DisplayName("lists only the projects the caller can see")
        void lists_only_visible_projects() throws Exception {
            createProjectAsAlice("Alice Project");
            mockMvc.perform(get("/api/projects")
                            .with(JwtTestHelper.alice(tenantId)))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.length()").value(1))
                    .andExpect(jsonPath("$[0].name").value("Alice Project"));

            // Bob is in the tenant but is not a member of the project, so he sees nothing.
            // This is the assertion that distinguishes visibility filtering from tenant filtering.
            mockMvc.perform(get("/api/projects")
                            .with(JwtTestHelper.subject(bobSubject, tenantId)))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.length()").value(0));
        }

        @Test
        @DisplayName("each project carries its handle, the same one for a member of one project as for the owner")
        void carries_the_handle() throws Exception {
            UUID first = createProjectAsAlice("Research");
            UUID second = createProjectAsAlice("RESEARCH");
            UUID bobId = userRepository.findBySubject(bobSubject).orElseThrow().id();
            mockMvc.perform(post("/api/projects/{id}/members", second)
                            .with(JwtTestHelper.alice(tenantId))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"userId\":\"" + bobId + "\"}"))
                    .andExpect(status().isCreated());

            mockMvc.perform(get("/api/projects").with(JwtTestHelper.alice(tenantId)))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$[?(@.id == '" + first + "')].handle").value("research"))
                    .andExpect(jsonPath("$[?(@.id == '" + second + "')].handle").value("research_2"));
            // Bob reads only the second project; its handle does not become "research" for him.
            mockMvc.perform(get("/api/projects").with(JwtTestHelper.subject(bobSubject, tenantId)))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.length()").value(1))
                    .andExpect(jsonPath("$[0].handle").value("research_2"));
            mockMvc.perform(get("/api/projects/{id}", second)
                            .with(JwtTestHelper.subject(bobSubject, tenantId)))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.handle").value("research_2"));
        }

        @Test
        @DisplayName("returns 401 when no token provided")
        void returns_401_without_token() throws Exception {
            mockMvc.perform(get("/api/projects"))
                    .andExpect(status().isUnauthorized());
        }

        @Test
        @DisplayName("returns 403 when user has no tenant membership")
        void returns_403_when_no_membership() throws Exception {
            mockMvc.perform(get("/api/projects")
                            .with(JwtTestHelper.noTenantUser()))
                    .andExpect(status().isForbidden());
        }
    }

    @Nested
    @DisplayName("POST /api/projects")
    class CreateProject {

        @Test
        @DisplayName("creates a project and returns 201")
        void creates_project() throws Exception {
            mockMvc.perform(post("/api/projects")
                            .with(JwtTestHelper.alice(tenantId))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("""
                                    {"name": "Test Project", "description": "desc"}
                                    """))
                    .andExpect(status().isCreated())
                    .andExpect(jsonPath("$.name").value("Test Project"))
                    .andExpect(jsonPath("$.handle").value("test_project"))
                    .andExpect(jsonPath("$.tenantId").value(tenantId.toString()))
                    .andExpect(jsonPath("$.createdBy").isNotEmpty());
        }

        @Test
        @DisplayName("a name another project has is free to use: 201 for someone who cannot read that project, and the handles differ")
        void a_name_in_use_is_not_refused() throws Exception {
            createProjectAsAlice("Shared name");

            // Bob is a member of the organization and of no project of alice's. A refusal here
            // would tell him a project he cannot read is called "Shared name".
            mockMvc.perform(post("/api/projects")
                            .with(JwtTestHelper.subject(bobSubject, tenantId))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("""
                                    {"name": "Shared name", "description": ""}
                                    """))
                    .andExpect(status().isCreated())
                    .andExpect(jsonPath("$.name").value("Shared name"))
                    .andExpect(jsonPath("$.handle").value("shared_name_2"))
                    .andExpect(jsonPath("$.myRole").value("ADMIN"));

            mockMvc.perform(get("/api/projects").with(JwtTestHelper.subject(bobSubject, tenantId)))
                    .andExpect(jsonPath("$.length()").value(1));
            mockMvc.perform(get("/api/projects").with(JwtTestHelper.alice(tenantId)))
                    .andExpect(jsonPath("$[?(@.name == 'Shared name')].handle",
                            org.hamcrest.Matchers.containsInAnyOrder("shared_name", "shared_name_2")));
        }

        @Test
        @DisplayName("returns 400 when name is blank")
        void returns_400_for_blank_name() throws Exception {
            mockMvc.perform(post("/api/projects")
                            .with(JwtTestHelper.alice(tenantId))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("""
                                    {"name": "", "description": "desc"}
                                    """))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.title").value("Invalid request"));
        }

        @Test
        @DisplayName("returns 402 when the FREE plan's project limit is exceeded")
        void returns_402_when_project_limit_exceeded() throws Exception {
            // FREE allows 3. Created through the API rather than inserted, so the usage counter
            // the gate reads is the one these creations actually moved.
            createProjectAsAlice("P1");
            createProjectAsAlice("P2");
            createProjectAsAlice("P3");

            mockMvc.perform(post("/api/projects")
                            .with(JwtTestHelper.alice(tenantId))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("""
                                    {"name": "P4", "description": "one too many"}
                                    """))
                    .andExpect(status().isPaymentRequired())
                    .andExpect(jsonPath("$.title").value("License limit exceeded"))
                    .andExpect(jsonPath("$.limit").value("maxProjects"));
        }
    }

    @Nested
    @DisplayName("POST /api/projects/{id}/members")
    class AddMember {

        private UUID bobId() {
            return userRepository.findBySubject(bobSubject).orElseThrow().id();
        }

        @Test
        @DisplayName("a tenant member outside the project is told it does not exist")
        void returns_404_for_non_member() throws Exception {
            UUID projectId = createProjectAsAlice("Shared Project");

            mockMvc.perform(post("/api/projects/{id}/members", projectId)
                            .with(JwtTestHelper.subject(bobSubject, tenantId))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"userId\":\"" + carolId + "\"}"))
                    .andExpect(status().isNotFound());
        }

        @Test
        @DisplayName("an editor of the project is refused with 403 PROJECT_ROLE_REQUIRED naming the admin role")
        void returns_403_for_editor() throws Exception {
            UUID projectId = createProjectAsAlice("Shared Project");
            addAs(projectId, bobId(), "EDITOR").andExpect(status().isCreated());

            mockMvc.perform(post("/api/projects/{id}/members", projectId)
                            .with(JwtTestHelper.subject(bobSubject, tenantId))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"userId\":\"" + carolId + "\"}"))
                    .andExpect(status().isForbidden())
                    .andExpect(jsonPath("$.errorCode").value("PROJECT_ROLE_REQUIRED"))
                    .andExpect(jsonPath("$.detail").value(org.hamcrest.Matchers.containsString("admin role")));
        }

        @Test
        @DisplayName("returns 404 when target user has no tenant membership")
        void returns_404_when_target_not_tenant_member() throws Exception {
            UUID projectId = createProjectAsAlice("Owner Project");

            // Carol is a real user with no membership in this tenant. 404 rather than 403 is
            // deliberate: it stops the endpoint being used to probe which user ids exist.
            mockMvc.perform(post("/api/projects/{id}/members", projectId)
                            .with(JwtTestHelper.alice(tenantId))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"userId\":\"" + carolId + "\"}"))
                    .andExpect(status().isNotFound());
        }

        @Test
        @DisplayName("a member added without a role is a viewer, and sees the project")
        void added_member_defaults_to_viewer() throws Exception {
            UUID projectId = createProjectAsAlice("Owner Project");

            mockMvc.perform(post("/api/projects/{id}/members", projectId)
                            .with(JwtTestHelper.alice(tenantId))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"userId\":\"" + bobId() + "\"}"))
                    .andExpect(status().isCreated())
                    .andExpect(jsonPath("$.role").value("VIEWER"));

            mockMvc.perform(get("/api/projects")
                            .with(JwtTestHelper.subject(bobSubject, tenantId)))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.length()").value(1))
                    .andExpect(jsonPath("$[0].myRole").value("VIEWER"));
        }

        @Test
        @DisplayName("a member is added with the role asked for, and the list carries every role")
        void added_with_a_role() throws Exception {
            UUID projectId = createProjectAsAlice("Owner Project");
            addAs(projectId, bobId(), "EDITOR")
                    .andExpect(status().isCreated())
                    .andExpect(jsonPath("$.role").value("EDITOR"));

            // A viewer could read the list too; an editor certainly can.
            mockMvc.perform(get("/api/projects/{id}/members", projectId)
                            .with(JwtTestHelper.subject(bobSubject, tenantId)))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.length()").value(2))
                    .andExpect(jsonPath("$[?(@.userId == '" + bobId() + "')].role").value("EDITOR"));
        }
    }

    @Nested
    @DisplayName("PATCH /api/projects/{id}/members/{userId}")
    class SetRole {

        private UUID bobId() {
            return userRepository.findBySubject(bobSubject).orElseThrow().id();
        }

        private UUID aliceId() {
            return userRepository.findBySubject(JwtTestHelper.ALICE_SUBJECT).orElseThrow().id();
        }

        private org.springframework.test.web.servlet.ResultActions patchRole(
                UUID projectId, UUID userId, String role,
                org.springframework.test.web.servlet.request.RequestPostProcessor as) throws Exception {
            return mockMvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                    .patch("/api/projects/{id}/members/{userId}", projectId, userId)
                    .with(as)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content("{\"role\":\"" + role + "\"}"));
        }

        @Test
        @DisplayName("an admin changes a member's role, and the change is in the activity log")
        void admin_changes_a_role() throws Exception {
            UUID projectId = createProjectAsAlice("Roles");
            addAs(projectId, bobId(), "VIEWER").andExpect(status().isCreated());

            patchRole(projectId, bobId(), "EDITOR", JwtTestHelper.alice(tenantId))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.role").value("EDITOR"));

            mockMvc.perform(get("/api/projects/{id}", projectId)
                            .with(JwtTestHelper.subject(bobSubject, tenantId)))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.myRole").value("EDITOR"));
            Integer logged = jdbcTemplate.queryForObject(
                    "SELECT count(*) FROM audit_event WHERE action = 'project.member.role_changed' AND target_id = ?",
                    Integer.class, projectId);
            org.assertj.core.api.Assertions.assertThat(logged).isEqualTo(1);
        }

        @Test
        @DisplayName("demoting or removing the last admin is a 409 LAST_PROJECT_ADMIN, and nothing changes")
        void last_admin_is_kept() throws Exception {
            UUID projectId = createProjectAsAlice("Solo admin");

            patchRole(projectId, aliceId(), "EDITOR", JwtTestHelper.alice(tenantId))
                    .andExpect(status().isConflict())
                    .andExpect(jsonPath("$.errorCode").value("LAST_PROJECT_ADMIN"));
            mockMvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                            .delete("/api/projects/{id}/members/{userId}", projectId, aliceId())
                            .with(JwtTestHelper.alice(tenantId)))
                    .andExpect(status().isConflict())
                    .andExpect(jsonPath("$.errorCode").value("LAST_PROJECT_ADMIN"));

            mockMvc.perform(get("/api/projects/{id}/members", projectId).with(JwtTestHelper.alice(tenantId)))
                    .andExpect(jsonPath("$[0].role").value("ADMIN"));
        }

        @Test
        @DisplayName("a viewer cannot change a role: 403 PROJECT_ROLE_REQUIRED")
        void viewer_cannot_change_a_role() throws Exception {
            UUID projectId = createProjectAsAlice("Roles");
            addAs(projectId, bobId(), "VIEWER").andExpect(status().isCreated());

            patchRole(projectId, bobId(), "ADMIN", JwtTestHelper.subject(bobSubject, tenantId))
                    .andExpect(status().isForbidden())
                    .andExpect(jsonPath("$.errorCode").value("PROJECT_ROLE_REQUIRED"));
        }

        @Test
        @DisplayName("an owner outside the project manages its members, and is refused a change of its content with the owner sentence")
        void owner_outside_manages_members_but_does_not_edit() throws Exception {
            // Bob creates the project, so alice (the organization owner) is not a member of it.
            String body = mockMvc.perform(post("/api/projects")
                            .with(JwtTestHelper.subject(bobSubject, tenantId))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"name\":\"Bob's\",\"description\":\"\"}"))
                    .andExpect(status().isCreated())
                    .andExpect(jsonPath("$.myRole").value("ADMIN"))
                    .andReturn().getResponse().getContentAsString();
            UUID projectId = UUID.fromString(com.jayway.jsonpath.JsonPath.read(body, "$.id"));

            mockMvc.perform(get("/api/projects/{id}", projectId).with(JwtTestHelper.alice(tenantId)))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.myRole").value("OWNER_NOT_MEMBER"));
            mockMvc.perform(get("/api/projects").with(JwtTestHelper.alice(tenantId)))
                    .andExpect(jsonPath("$[?(@.id == '" + projectId + "')].myRole").value("OWNER_NOT_MEMBER"));

            // Members: allowed.
            patchRole(projectId, bobId(), "VIEWER", JwtTestHelper.alice(tenantId))
                    .andExpect(status().isConflict());
            addAs(projectId, aliceId(), "VIEWER").andExpect(status().isCreated());

            // Content: refused, and the sentence says how to get the right.
            mockMvc.perform(post("/api/projects/{p}/model/compile", projectId).with(JwtTestHelper.alice(tenantId)))
                    .andExpect(status().isForbidden())
                    .andExpect(jsonPath("$.errorCode").value("PROJECT_ROLE_REQUIRED"))
                    .andExpect(jsonPath("$.detail").value(org.hamcrest.Matchers.containsString("You are a viewer")));
            patchRole(projectId, aliceId(), "EDITOR", JwtTestHelper.alice(tenantId)).andExpect(status().isOk());
            org.assertj.core.api.Assertions.assertThat(jdbcTemplate.queryForObject(
                    "SELECT role FROM project_member WHERE project_id = ? AND user_id = ?",
                    String.class, projectId, aliceId())).isEqualTo("EDITOR");
        }

        @Test
        @DisplayName("an owner who is not a member is refused a change with the sentence that says to join as an editor")
        void owner_not_member_sentence() throws Exception {
            String body = mockMvc.perform(post("/api/projects")
                            .with(JwtTestHelper.subject(bobSubject, tenantId))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"name\":\"Bob's\",\"description\":\"\"}"))
                    .andExpect(status().isCreated())
                    .andReturn().getResponse().getContentAsString();
            UUID projectId = UUID.fromString(com.jayway.jsonpath.JsonPath.read(body, "$.id"));

            mockMvc.perform(post("/api/projects/{p}/model/compile", projectId).with(JwtTestHelper.alice(tenantId)))
                    .andExpect(status().isForbidden())
                    .andExpect(jsonPath("$.errorCode").value("PROJECT_ROLE_REQUIRED"))
                    .andExpect(jsonPath("$.detail").value(org.hamcrest.Matchers.containsString(
                            "As an organization owner you can read it and manage its members")));
        }
    }

    private org.springframework.test.web.servlet.ResultActions addAs(UUID projectId, UUID userId, String role)
            throws Exception {
        return mockMvc.perform(post("/api/projects/{id}/members", projectId)
                .with(JwtTestHelper.alice(tenantId))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"userId\":\"" + userId + "\",\"role\":\"" + role + "\"}"));
    }
}
