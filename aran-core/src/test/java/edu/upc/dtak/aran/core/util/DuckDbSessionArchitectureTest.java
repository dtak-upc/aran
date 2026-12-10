package edu.upc.dtak.aran.core.util;

import static org.assertj.core.api.Assertions.assertThat;

import edu.upc.dtak.aran.core.arch.MainSources;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * The structural half of the UTC session pin: {@link DuckDbSession} is the only main-source file
 * in the repository that names the DuckDB JDBC URL.
 *
 * <p>{@link DuckDbSessionTest} asserts what a pinned session does, but it cannot notice a
 * <em>new</em> connection site that never reached the helper — and on a UTC-zoned CI host an
 * unpinned session gives the right answer anyway, so no value assertion anywhere would catch it.
 * This test is what does: it reads the source trees the way the grep in {@code DuckDbSession}'s
 * javadoc does, and fails with the offending paths.
 *
 * <p>Scope is {@code src/main/java} only. Test sources open their own connections freely (the
 * perf harness deliberately does, on its own connection, and says so); a test that depends on the
 * session zone should say so itself rather than be policed from here.
 */
class DuckDbSessionArchitectureTest {

    private static final String URL_TOKEN = "jdbc:duckdb";

    /** The one file allowed to name it. */
    private static final String HELPER = "DuckDbSession.java";

    @Test
    @DisplayName("DuckDbSession is the only main-source file that opens a jdbc:duckdb connection")
    void noOtherMainSourceFileNamesTheDuckDbUrl() throws IOException {
        List<String> offenders = new ArrayList<>();
        for (MainSources.Source source : MainSources.scan(HELPER)) {
            if (source.text().contains(URL_TOKEN)) {
                offenders.add(source.path().toString());
            }
        }

        assertThat(offenders)
                .as("main-source files opening a DuckDB connection outside "
                        + "edu.upc.dtak.aran.core.util.DuckDbSession — every DuckDB session must be "
                        + "pinned to UTC, so route these through DuckDbSession.open()")
                .isEmpty();
    }
}
