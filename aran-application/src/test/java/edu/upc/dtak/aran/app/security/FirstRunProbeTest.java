package edu.upc.dtak.aran.app.security;

import static org.assertj.core.api.Assertions.assertThat;

import edu.upc.dtak.aran.core.domain.SignInHistory;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.mock.env.MockEnvironment;

/**
 * The anonymous first-run flag (UI audit J1-F20 = J7-F13). What it must do is narrow — and what it
 * must never do is the point: lie on a dev instance, outlive the first sign-in, or take the policy
 * endpoint down with the database.
 */
@DisplayName("FirstRunProbe — is this install still waiting for its first sign-in?")
class FirstRunProbeTest {

    private static MockEnvironment prod() {
        return new MockEnvironment();
    }

    private static MockEnvironment dev() {
        MockEnvironment env = new MockEnvironment();
        env.setActiveProfiles("dev");
        return env;
    }

    @Test
    @DisplayName("is pending on a non-dev install nobody has signed in to")
    void pendingUntilFirstSignIn() {
        assertThat(new FirstRunProbe(() -> false, prod()).pending()).isTrue();
    }

    @Test
    @DisplayName("is not pending once anyone has signed in")
    void notPendingAfterSignIn() {
        assertThat(new FirstRunProbe(() -> true, prod()).pending()).isFalse();
    }

    @Test
    @DisplayName("is never pending on a dev instance: its owner's password is published, nothing is printed")
    void neverOnDev() {
        AtomicInteger asked = new AtomicInteger();
        SignInHistory neverSignedIn = () -> {
            asked.incrementAndGet();
            return false;
        };

        assertThat(new FirstRunProbe(neverSignedIn, dev()).pending()).isFalse();
        // And it did not even ask: a dev instance's answer does not depend on the database.
        assertThat(asked).hasValue(0);
    }

    @Test
    @DisplayName("once someone has signed in it stays false and stops asking the database")
    void monotonic() {
        AtomicInteger asked = new AtomicInteger();
        boolean[] signedIn = {false};
        SignInHistory history = () -> {
            asked.incrementAndGet();
            return signedIn[0];
        };
        FirstRunProbe probe = new FirstRunProbe(history, prod());

        assertThat(probe.pending()).isTrue();
        assertThat(probe.pending()).isTrue();
        signedIn[0] = true;
        assertThat(probe.pending()).isFalse();
        int askedAtTheFlip = asked.get();

        // Even if the stamp were somehow lost, a card that has been withdrawn does not come back.
        signedIn[0] = false;
        assertThat(probe.pending()).isFalse();
        assertThat(asked).hasValue(askedAtTheFlip);
    }

    @Test
    @DisplayName("a database that cannot answer means \"not pending\", never an error out of the policy endpoint")
    void databaseDownIsNotPending() {
        SignInHistory broken = () -> {
            throw new IllegalStateException("connection refused");
        };
        FirstRunProbe probe = new FirstRunProbe(broken, prod());

        assertThat(probe.pending()).isFalse();

        // The policy endpoint's own answer survives: this is what a client reads to diagnose a
        // server whose database is down.
        var controller = new AuthPolicyController(AuthPolicy.permissive(), probe);
        assertThat(controller.policy().methods()).isNotEmpty();
        assertThat(controller.policy().firstRunPending()).isFalse();
    }

    @Test
    @DisplayName("a failed read does not latch: the next request asks again")
    void failureDoesNotLatch() {
        boolean[] failing = {true};
        SignInHistory flaky = () -> {
            if (failing[0]) {
                throw new IllegalStateException("blip");
            }
            return false;
        };
        FirstRunProbe probe = new FirstRunProbe(flaky, prod());

        assertThat(probe.pending()).isFalse();
        failing[0] = false;
        assertThat(probe.pending()).isTrue();
    }

    @Test
    @DisplayName("the wire shape is exactly three fields — no tenant, user, username or count can ride along")
    void wireShapeIsBare() {
        assertThat(AuthPolicyController.AuthPolicyDto.class.getRecordComponents())
                .extracting(c -> c.getName())
                .containsExactly("methods", "requireTls", "firstRunPending");
    }
}
