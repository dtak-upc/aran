package edu.upc.dtak.aran.app.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.app.BaseIntegrationTest;
import edu.upc.dtak.aran.core.domain.SignInHistory;
import edu.upc.dtak.aran.core.domain.User;
import edu.upc.dtak.aran.core.domain.UserRepository;
import jakarta.persistence.EntityManager;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;

/**
 * The first-run flag on the unauthenticated policy route, over real HTTP routing and real
 * Postgres (UI audit J1-F20 = J7-F13). The suite runs under the {@code dev} profile, where the
 * flag is false by design, so the two halves are proved separately: the route's shape and
 * anonymity here, and the real {@code last_seen_at} query — both its answers — through a probe
 * built as a production (non-dev) deployment builds it.
 */
@DisplayName("GET /api/auth/policy — the first-run flag, anonymous and bare")
class AuthPolicyFirstRunIT extends BaseIntegrationTest {

    @Autowired MockMvc mockMvc;
    @Autowired ObjectMapper mapper;
    @Autowired UserRepository users;
    @Autowired SignInHistory history;
    @Autowired JdbcTemplate jdbc;
    @Autowired EntityManager entityManager;

    @Test
    @DisplayName("answers a caller with no credential, with three fields and nothing of any tenant or user")
    void anonymousAndBare() throws Exception {
        String body = mockMvc.perform(get("/api/auth/policy"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.methods").isArray())
                .andExpect(jsonPath("$.requireTls").isBoolean())
                .andExpect(jsonPath("$.firstRunPending").isBoolean())
                .andReturn().getResponse().getContentAsString();

        JsonNode json = mapper.readTree(body);
        List<String> fields = new ArrayList<>();
        json.fieldNames().forEachRemaining(fields::add);
        assertThat(fields).containsExactlyInAnyOrder("methods", "requireTls", "firstRunPending");
    }

    @Test
    @DisplayName("is false on a dev instance, whatever the users table says")
    void falseOnDev() throws Exception {
        mockMvc.perform(get("/api/auth/policy"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.firstRunPending").value(false));
    }

    /**
     * Both answers of the real query, on a database that is shared with every other IT. The
     * earlier form compared with whatever the shared table already held, so the "false" the card
     * hangs on was never observed: a derived query over the wrong column, or one that answered
     * true for every table, would have left it green (C6 review). The transaction NULLs every
     * {@code last_seen_at} first, so "nobody has signed in" is a fact of this test, and rolls it
     * all back at the end — no other class sees the cleared table.
     *
     * <p>C6 round 2: the stamp that counts is a MEMBER's. The identity provider stamps any account
     * on its first request, and the standalone realm imports an enabled {@code demo} user, so a
     * stranger trying it landed on "No organization yet" and withdrew the card from the owner it
     * is for. A stamped account with no membership is therefore asserted to leave the answer
     * where it was, and the member's stamp to flip it.
     */
    @Test
    @Transactional
    @DisplayName("a production-profile probe over the real users table is pending on an unstamped table and on a stamped account with no membership, and turns false at a member's first sign-in")
    void realQueryAnswersBothWays() {
        String suffix = UUID.randomUUID().toString().substring(0, 8);
        User stranger = users.save(new User(UUID.randomUUID(), "first-run-stranger-" + suffix,
                "first-run-stranger-" + suffix + "@example.com", "Stranger", Instant.now()));
        User owner = users.save(new User(UUID.randomUUID(), "first-run-owner-" + suffix,
                "first-run-owner-" + suffix + "@example.com", "Owner", Instant.now()));
        // The two inserts are still in the persistence context; the raw SQL below must see them.
        entityManager.flush();
        jdbc.update("UPDATE app_user SET last_seen_at = NULL");
        UUID tenant = jdbc.queryForObject("SELECT id FROM tenant LIMIT 1", UUID.class);
        // The owner is a member before anyone signs in, as AdminBootstrap leaves it.
        jdbc.update("INSERT INTO membership (id, user_id, tenant_id, role) VALUES (?, ?, ?, 'OWNER')",
                UUID.randomUUID(), owner.id(), tenant);

        // A row that has never made a request is not a sign-in, however it came to exist (the
        // bootstrap owner is created before anyone arrives).
        assertThat(history.aMemberHasSignedIn()).isFalse();
        FirstRunProbe probe = new FirstRunProbe(history, new MockEnvironment());
        assertThat(probe.pending()).isTrue();

        // An account that belongs to no organization signs in — a published password tried, a
        // second identity-provider user — and the card is still for the operator.
        users.touchLastSeen(stranger.id(), Instant.now());
        assertThat(history.aMemberHasSignedIn()).isFalse();
        assertThat(probe.pending()).isTrue();

        users.touchLastSeen(owner.id(), Instant.now());
        assertThat(history.aMemberHasSignedIn()).isTrue();
        assertThat(probe.pending()).isFalse();
    }
}
