package edu.upc.dtak.aran.core.domain;

import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

@DisplayName("ApiToken.status — the string both token lists put on the wire")
class ApiTokenTest {

    private static final Instant NOW = Instant.parse("2026-10-08T12:00:00Z");

    private static ApiToken token(Instant expiresAt, Instant revokedAt) {
        return new ApiToken(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), "ci",
                "hash", "aran_pat_ci", ApiTokenScope.READ, expiresAt, null, revokedAt, Instant.EPOCH);
    }

    @Test
    @DisplayName("a token with no expiry, or one still ahead, is active")
    void active() {
        assertThat(token(null, null).status(NOW)).isEqualTo("active");
        assertThat(token(NOW.plusSeconds(1), null).status(NOW)).isEqualTo("active");
    }

    @Test
    @DisplayName("a token is expired from the instant its expiry is reached")
    void expired() {
        assertThat(token(NOW, null).status(NOW)).isEqualTo("expired");
    }

    @Test
    @DisplayName("revocation takes precedence over expiry")
    void revoked() {
        assertThat(token(NOW.minusSeconds(60), NOW).status(NOW)).isEqualTo("revoked");
    }

    @Test
    @DisplayName("active is exactly what isUsable allows")
    void agreesWithIsUsable() {
        for (ApiToken t : new ApiToken[] {token(null, null), token(NOW, null),
                token(NOW.plusSeconds(1), NOW), token(NOW.minusSeconds(1), null)}) {
            assertThat(t.status(NOW).equals("active")).isEqualTo(t.isUsable(NOW));
        }
    }
}
