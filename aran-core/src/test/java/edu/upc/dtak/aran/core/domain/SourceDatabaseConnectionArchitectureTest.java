package edu.upc.dtak.aran.core.domain;

import static org.assertj.core.api.Assertions.assertThat;

import edu.upc.dtak.aran.core.arch.MainSources;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * The structural half of "every source-database connection comes from {@link DriverDownloader}".
 *
 * <p>{@code JdbcBootstrap} opened its own through {@code DriverManager} for months while three
 * sibling sites each carried a javadoc explaining why they must not — and the copy was invisible
 * to every behavioural test, because on a machine with the Postgres driver on the classpath (which
 * is every machine that runs this build) {@code DriverManager} answers correctly. Only a
 * federated MySQL or MariaDB repository, which nothing tests live, saw "No suitable driver"
 * (S4-4/S3-3). A grep is what notices the next copy; a comment is not.
 *
 * <p>Written as a source scan rather than with ArchUnit: aran-core's tests have no ArchUnit
 * dependency (the one ArchUnit suite, aran-application's {@code ArchitectureTest}, freezes the
 * remaining {@code DriverManager} uses), and the thing being pinned is exactly the grep those
 * javadocs already tell a reader to run.
 *
 * <p>Scope is {@code src/main/java} only. Test sources open their own connections freely — the
 * DuckDB stand-ins that play a source database do precisely that.
 */
class SourceDatabaseConnectionArchitectureTest {

    /**
     * Opening a connection, and the JVM-global login timeout. The second is not merely a weaker
     * bound but shared mutable state: {@code DriverManager.setLoginTimeout} is read by Hikari and
     * by every other JDBC user in the process.
     */
    private static final List<String> FORBIDDEN_TOKENS =
            List.of("DriverManager.getConnection", "DriverManager.setLoginTimeout");

    /**
     * The one file allowed to open a connection this way — and it opens an in-process DuckDB, not
     * a source database, so no driver control applies to it. Its own architecture test pins that.
     */
    private static final String DUCKDB_HELPER = "DuckDbSession.java";

    @Test
    @DisplayName("no main-source file opens a source-database connection through DriverManager")
    void everySourceDatabaseConnectionComesFromTheDownloader() throws IOException {
        List<String> offenders = new ArrayList<>();
        for (MainSources.Source source : MainSources.scan(DUCKDB_HELPER)) {
            for (String token : FORBIDDEN_TOKENS) {
                if (containsCall(source.text(), token)) {
                    offenders.add(source.path() + " — " + token);
                }
            }
        }

        assertThat(offenders)
                .as("a driver loaded by DriverDownloader lives in a child URLClassLoader that "
                        + "DriverManager cannot see, so these connections work only for the vendor "
                        + "driver that happens to be on the application classpath — obtain the "
                        + "driver from DriverDownloader and call driver.connect(url, props)")
                .isEmpty();
    }

    /**
     * Whether the token appears as a call rather than only inside prose. Javadoc is where these
     * files explain why they do <em>not</em> use {@code DriverManager}, so a scan that counted
     * that would forbid documenting the rule — the token is only an offence when a {@code (}
     * follows it.
     */
    private static boolean containsCall(String text, String token) {
        int from = 0;
        while (true) {
            int at = text.indexOf(token, from);
            if (at < 0) {
                return false;
            }
            int after = at + token.length();
            if (after < text.length() && text.charAt(after) == '(') {
                return true;
            }
            from = after;
        }
    }
}
