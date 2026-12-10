package edu.upc.dtak.aran.core.domain;

import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import org.jspecify.annotations.NullMarked;

/**
 * The collision rule {@link ProductCatalog} and {@link SourceCatalog} share. Each catalog's names
 * are read by two modules — the JDBC tree lists them and the query engine creates a view under
 * each — so two copies of this loop drifting apart would surface as a name nothing can execute.
 * Each catalog keeps its own normaliser; only the suffixing is common.
 */
@NullMarked
final class CatalogNames {

    /** How much of the id disambiguates a collision. Enough to be unique, short enough to type. */
    private static final int SUFFIX_LENGTH = 8;

    private CatalogNames() {}

    /**
     * {@code base} when no claimed name equals it ignoring case; otherwise {@code base_<prefix>}
     * with the shortest prefix of {@code idHex}, {@code SUFFIX_LENGTH} characters or longer, that
     * is unclaimed; empty when even the whole id collides.
     *
     * @param claimedLower the names already taken, lower-cased under {@link Locale#ROOT}
     */
    static Optional<String> firstFree(String base, String idHex, Set<String> claimedLower) {
        if (!claimedLower.contains(base.toLowerCase(Locale.ROOT))) {
            return Optional.of(base);
        }
        for (int length = SUFFIX_LENGTH; length <= idHex.length(); length++) {
            String candidate = base + "_" + idHex.substring(0, length);
            if (!claimedLower.contains(candidate.toLowerCase(Locale.ROOT))) {
                return Optional.of(candidate);
            }
        }
        return Optional.empty();
    }
}
