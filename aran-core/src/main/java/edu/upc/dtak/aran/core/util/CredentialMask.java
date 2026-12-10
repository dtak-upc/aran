package edu.upc.dtak.aran.core.util;

import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

/**
 * How a stored secret goes out on the wire, and what it means coming back.
 *
 * <p>One constant for both directions because they are one protocol: a repository response shows a
 * secret as {@link #MASKED}, the edit form posts that value back untouched, and an update that
 * receives it keeps the stored secret. A copy on either side that drifted would turn every
 * unedited save into an overwrite with eight asterisks. The SPA holds the same value as
 * {@code MASKED_SECRET} in {@code aran-web/src/lib/singerTap.ts}.
 */
@NullMarked
public final class CredentialMask {

    public static final String MASKED = "********";

    private CredentialMask() {
    }

    /** {@code secret} as a response carries it: empty when there is none, otherwise {@link #MASKED}. */
    public static String mask(@Nullable String secret) {
        return secret == null || secret.isEmpty() ? "" : MASKED;
    }
}
