package edu.upc.dtak.aran.core.licensing;

import edu.upc.dtak.aran.core.domain.LicenseStatus;
import java.time.Instant;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

/**
 * Thrown when a mutating operation is attempted on a tenant whose license is
 * expired or suspended. Reads continue to work — this is the read-only mode
 * triggered by {@code LicenseEntitlements.allowsMutations() == false}.
 *
 * <p>Maps to HTTP 402, with {@link #standing()} and {@link #expiresAt()} as structured fields so a
 * client can say "expired on 30 September" or "suspended" without parsing the message (UI audit
 * J7-F12).
 */
@NullMarked
public class LicenseExpiredException extends LicenseException {
    @java.io.Serial
    private static final long serialVersionUID = 1L;

    private final @Nullable LicenseStatus status;
    private final @Nullable Instant expiresAt;

    public LicenseExpiredException(String message, @Nullable LicenseStatus status, @Nullable Instant expiresAt) {
        super(message);
        this.status = status;
        this.expiresAt = expiresAt;
    }

    /**
     * {@code SUSPENDED} when the licence was suspended, {@code EXPIRED} when an active licence's
     * expiry has passed — the two reasons {@code allowsMutations()} is false; null when the thrower
     * did not say.
     */
    public @Nullable String standing() {
        if (status == null) {
            return null;
        }
        return status == LicenseStatus.ACTIVE ? "EXPIRED" : status.name();
    }

    /** When the licence lapsed, if it has an expiry. */
    public @Nullable Instant expiresAt() {
        return expiresAt;
    }
}
