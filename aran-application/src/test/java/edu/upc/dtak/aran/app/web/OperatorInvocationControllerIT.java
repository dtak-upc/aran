package edu.upc.dtak.aran.app.web;

import edu.upc.dtak.aran.app.BaseIntegrationTest;
import edu.upc.dtak.aran.app.JwtTestHelper;
import edu.upc.dtak.aran.core.domain.User;
import edu.upc.dtak.aran.core.domain.UserRepository;
import edu.upc.dtak.aran.core.domain.Membership;
import edu.upc.dtak.aran.core.domain.TenantRepository;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.operator.Operator;
import edu.upc.dtak.aran.core.operator.OperatorOrchestrator;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.hasItem;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.springframework.transaction.annotation.Transactional;

@DisplayName("OperatorInvocationController")
@Transactional
class OperatorInvocationControllerIT extends BaseIntegrationTest {

    @Autowired
    MockMvc mockMvc;

    @Autowired
    UserRepository userRepository;

    @Autowired
    TenantRepository tenantRepository;

    @Autowired
    OperatorOrchestrator orchestrator;

    private static final UUID TENANT_ID = UUID.fromString("00000000-0000-0000-0000-000000000001");

    private User alice;

    @BeforeEach
    void setUp() {
        alice = userRepository.findBySubject(JwtTestHelper.ALICE_SUBJECT)
                .orElseGet(() -> userRepository.save(new User(
                        UUID.randomUUID(),
                        JwtTestHelper.ALICE_SUBJECT,
                        JwtTestHelper.ALICE_EMAIL,
                        JwtTestHelper.ALICE_NAME,
                        Instant.now()
                )));

        if (tenantRepository.findMembership(alice.id(), TENANT_ID).isEmpty()) {
            tenantRepository.saveMembership(new Membership(
                    UUID.randomUUID(),
                    alice.id(),
                    TENANT_ID,
                    TenantRole.OWNER,
                    Instant.now()
            ));
        }
    }

    @Nested
    @DisplayName("GET /api/operators")
    class ListOperators {

        @Test
        @DisplayName("returns list of active operators when authorized")
        void returns_operators_list() throws Exception {
            mockMvc.perform(get("/api/operators")
                            .with(JwtTestHelper.alice(TENANT_ID)))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$").isArray())
                    .andExpect(jsonPath("$[*].operatorId", hasItem("bootstrapping")))
                    .andExpect(jsonPath("$[*].operatorId", hasItem("join-discovery")))
                    .andExpect(jsonPath("$[*].operatorId", hasItem("schema-integration")))
                    .andExpect(jsonPath("$[?(@.operatorId=='bootstrapping')].displayName").value("Bootstrapping"))
                    .andExpect(jsonPath("$[?(@.operatorId=='bootstrapping')].operations[*].name", hasItem("bootstrap")))
                    // Only what a client may call is listed: the internal operations are not.
                    .andExpect(jsonPath("$[?(@.operatorId=='bootstrapping')].operations[*].name",
                            org.hamcrest.Matchers.not(hasItem("drift-check"))))
                    .andExpect(jsonPath("$[?(@.operatorId=='schema-integration')].operations[*]").isEmpty());
        }

        @Test
        @DisplayName("the guard over published operations sees every operator the running service has")
        void the_publication_guard_covers_every_operator() {
            // OperatorPublicOperationsTest builds its operators by hand; a new operator bean it
            // does not list would escape its classification and id-parameter checks.
            assertThat(orchestrator.activeOperators().stream()
                            .map(Operator::getOperatorId))
                    .containsExactlyInAnyOrderElementsOf(OperatorPublicOperationsTest.operators().stream()
                            .map(Operator::getOperatorId).toList());
        }

        @Test
        @DisplayName("fails with 401 when unauthenticated")
        void fails_unauthenticated() throws Exception {
            mockMvc.perform(get("/api/operators"))
                    .andExpect(status().isUnauthorized());
        }
    }

    @Nested
    @DisplayName("POST /api/operators/{operatorId}/invoke")
    class InvokeOperator {

        @Test
        @DisplayName("refuses an operation its operator does not publish, with 403, even for an owner")
        void refuses_internal_operations() throws Exception {
            for (String[] call : new String[][] {
                    {"bootstrapping", "ping"}, {"join-discovery", "ping"}, {"schema-integration", "ping"},
                    {"schema-integration", "compile"}, {"query-engine", "materialize-oql"},
                    {"query-engine", "verify-wrapper"}}) {
                mockMvc.perform(post("/api/operators/{operatorId}/invoke", call[0])
                                .with(JwtTestHelper.alice(TENANT_ID))
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"operation\": \"" + call[1] + "\", \"parameters\": {}}"))
                        .andExpect(status().isForbidden())
                        .andExpect(jsonPath("$.detail", org.hamcrest.Matchers.containsString("internal to Aran")));
            }
            // A mistyped name is refused the same way, without being called internal.
            mockMvc.perform(post("/api/operators/{operatorId}/invoke", "bootstrapping")
                            .with(JwtTestHelper.alice(TENANT_ID))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"operation\": \"bootstrapp\", \"parameters\": {}}"))
                    .andExpect(status().isForbidden())
                    .andExpect(jsonPath("$.detail", org.hamcrest.Matchers.containsString("is not an operation")));
        }

        @Test
        @DisplayName("returns 404 for unknown operator, as submit does")
        void returns_404_unknown_operator() throws Exception {
            mockMvc.perform(post("/api/operators/{operatorId}/invoke", "unknown-operator")
                            .with(JwtTestHelper.alice(TENANT_ID))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("""
                                    {
                                      "operation": "ping",
                                      "parameters": {}
                                    }
                                    """))
                    .andExpect(status().isNotFound())
                    .andExpect(jsonPath("$.detail").value("No active operator with id 'unknown-operator'"));
        }

        @Test
        @DisplayName("returns 400 when a required manifest parameter is missing")
        void returns_400_missing_required_parameter() throws Exception {
            mockMvc.perform(post("/api/operators/{operatorId}/invoke", "query-engine")
                            .with(JwtTestHelper.alice(TENANT_ID))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("""
                                    {
                                      "operation": "run-oql",
                                      "parameters": {"projectId": "00000000-0000-0000-0000-0000000000aa"}
                                    }
                                    """))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.detail", org.hamcrest.Matchers.containsString("oql")));
        }
    }
}
