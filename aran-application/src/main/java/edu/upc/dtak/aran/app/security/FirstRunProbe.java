package edu.upc.dtak.aran.app.security;

import edu.upc.dtak.aran.core.domain.SignInHistory;
import java.util.concurrent.atomic.AtomicBoolean;
import org.jspecify.annotations.NullMarked;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.core.env.Environment;
import org.springframework.core.env.Profiles;
import org.springframework.stereotype.Component;

/**
 * Whether this deployment is still waiting for its first sign-in — the one fact the login page
 * needs from an anonymous visitor's point of view to decide whether to show a first-run card
 * (UI audit J1-F20 = J7-F13).
 *
 * <p>A fresh non-dev install has one owner whose one-time password was printed once to the
 * operator's log ({@code AdminBootstrap}); the person standing at the login page has no way to
 * learn that, and the card tells them. After the first sign-in the card is a lie, so it must go
 * away by itself rather than by an operator editing a setting.
 *
 * <h2>Why it is safe to publish</h2>
 *
 * <p>The answer is one boolean. It carries no tenant, user, username or count — {@code
 * AdminBootstrap}'s username is configurable, and an anonymous endpoint that named it would hand a
 * guesser half of a credential. It says only "no member has signed in yet", which a stranger
 * learns nothing usable from: the password it refers to is either a random one shown only to
 * whoever reads the server's log or one the operator chose, and Keycloak forces a change at the
 * first login either way. It is monotonic — once anyone has signed
 * in it is false for good — so the window in which it is true is exactly the window in which
 * the card is useful.
 *
 * <h2>Where it is never true</h2>
 *
 * <p>In the {@code dev} profile: the owner is the realm import's published {@code alice}/{@code
 * aran}, nothing is printed, and a card pointing at a log line that does not exist would be false.
 * The dev login page has its own hint.
 *
 * <p>If the database cannot answer, the answer is "not pending". The policy endpoint exists so
 * a client can say what this server accepts when something is wrong; it must keep answering its
 * original question when the database is the thing that is wrong, and a missing card costs far
 * less than a missing policy.
 */
@Component
@NullMarked
public class FirstRunProbe {

    private static final Logger log = LoggerFactory.getLogger(FirstRunProbe.class);

    private final SignInHistory history;
    private final boolean dev;
    /** Set the first time anyone is seen; the answer is false for good, so nothing is asked again. */
    private final AtomicBoolean someoneSignedIn = new AtomicBoolean(false);

    public FirstRunProbe(SignInHistory history, Environment environment) {
        this.history = history;
        this.dev = environment.acceptsProfiles(Profiles.of("dev"));
    }

    /** Whether no member has signed in to this deployment yet, and it is not a dev instance. */
    public boolean pending() {
        if (dev || someoneSignedIn.get()) {
            return false;
        }
        try {
            if (history.aMemberHasSignedIn()) {
                someoneSignedIn.set(true);
                return false;
            }
            return true;
        } catch (RuntimeException e) {
            log.debug("could not read the sign-in history; reporting the first-run card as not pending", e);
            return false;
        }
    }
}
