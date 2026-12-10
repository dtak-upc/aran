package edu.upc.dtak.aran.core.util;

import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

/** Ids read back from untyped text: job parameters, audit metadata, an engine's payload. */
@NullMarked
public final class Ids {

    private Ids() {
    }

    /**
     * {@code text} as a UUID, or null when it is null or not one. Never trimmed, so what counts
     * as an id is exactly what {@link UUID#fromString} accepts.
     */
    public static @Nullable UUID parseOrNull(@Nullable String text) {
        if (text == null) {
            return null;
        }
        try {
            return UUID.fromString(text);
        } catch (IllegalArgumentException notAnId) {
            return null;
        }
    }
}
