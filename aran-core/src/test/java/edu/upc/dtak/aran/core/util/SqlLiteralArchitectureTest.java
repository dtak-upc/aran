package edu.upc.dtak.aran.core.util;

import static org.assertj.core.api.Assertions.assertThat;

import edu.upc.dtak.aran.core.arch.MainSources;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * {@link Names#sqlLiteral} stays the only place a main-source file doubles a single quote.
 *
 * <p>Its javadoc already said so, and eight private copies grew back anyway (S18-2) — each one
 * correct, but a missed copy is an injection rather than a drift, so the rule is enforced here
 * rather than trusted to prose. Same scan as {@link DuckDbSessionArchitectureTest}, through
 * {@link MainSources}.
 */
class SqlLiteralArchitectureTest {

    private static final Pattern QUOTE_DOUBLING =
            Pattern.compile("\\.replace(All)?\\(\\s*\"'\"\\s*,\\s*\"''\"\\s*\\)");

    private static final String OWNER = "Names.java";

    @Test
    @DisplayName("Names is the only main-source file that escapes a SQL string literal by hand")
    void noPrivateSqlLiteralCopies() throws IOException {
        List<String> offenders = new ArrayList<>();
        for (MainSources.Source source : MainSources.scan(OWNER)) {
            if (QUOTE_DOUBLING.matcher(source.text()).find()) {
                offenders.add(source.path().toString());
            }
        }

        assertThat(offenders)
                .as("main-source files doubling single quotes outside Names.sqlLiteral")
                .isEmpty();
    }
}
