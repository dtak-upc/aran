package edu.upc.dtak.aran.core.util;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Path;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * The session pin: every DuckDB connection this platform opens runs in UTC.
 *
 * <p><b>What these assertions do and do not prove.</b> They prove the contract — a session from
 * {@link DuckDbSession#open()} reports {@code UTC} and renders zone-dependent expressions the UTC
 * way — and on a host whose zone is not UTC they fail without the pin (verified on macOS with the
 * system zone Europe/Madrid: an unpinned session reports {@code Europe/Madrid} and renders
 * {@code 2020-06-01 12:00:00+02}). On a host that is already UTC — most containers, and CI —
 * they pass whether or not anything pinned the session, which is exactly why
 * {@link DuckDbSessionArchitectureTest} exists: the structural guard, not this one, is what
 * catches a new connection site that forgot the pin.
 */
class DuckDbSessionTest {

    /** A cast whose result text depends entirely on the session's TimeZone setting. */
    private static final String ZONED_CAST =
            "SELECT CAST('2020-06-01 12:00:00+02:00' AS TIMESTAMPTZ)::VARCHAR,"
                    + " (TIMESTAMP '2020-06-01 12:00:00')::TIMESTAMPTZ::VARCHAR";

    private static String setting(Connection conn) throws Exception {
        try (Statement st = conn.createStatement();
             ResultSet rs = st.executeQuery("SELECT current_setting('TimeZone')")) {
            rs.next();
            return rs.getString(1);
        }
    }

    @Test
    @DisplayName("a session opened through the helper reports TimeZone=UTC")
    void opensInUtc() throws Exception {
        try (Connection conn = DuckDbSession.open()) {
            assertThat(setting(conn)).isEqualTo("UTC");
        }
    }

    @Test
    @DisplayName("zone-dependent casts render as UTC instants, not as the host's local time")
    void rendersUtcInstants() throws Exception {
        try (Connection conn = DuckDbSession.open();
             Statement st = conn.createStatement();
             ResultSet rs = st.executeQuery(ZONED_CAST)) {
            rs.next();
            // Same instant, printed in the session's zone: 12:00+02 is 10:00 UTC.
            assertThat(rs.getString(1)).isEqualTo("2020-06-01 10:00:00+00");
            // A naive TIMESTAMP promoted to TIMESTAMPTZ is *interpreted* in the session's zone,
            // so this one moves the instant rather than only the rendering.
            assertThat(rs.getString(2)).isEqualTo("2020-06-01 12:00:00+00");
        }
    }

    @Test
    @DisplayName("a predicate over a TIMESTAMPTZ value does not change truth value with the host")
    void zoneDoesNotDecidePredicates() throws Exception {
        // The damaging case, and the reason this is not a display concern: comparing a stored
        // TIMESTAMPTZ (what postgres_scan hands back for `timestamptz`, and what a parquet
        // isAdjustedToUTC column reads as) against a naive TIMESTAMP literal promotes the literal
        // in the session's zone. The same WHERE clause is false in Europe/Madrid and true in UTC,
        // so an unpinned session changes which rows a query returns — not how they are printed.
        try (Connection conn = DuckDbSession.open();
             Statement st = conn.createStatement();
             ResultSet rs = st.executeQuery(
                     "SELECT TIMESTAMPTZ '2020-06-01 10:00:00+00' = TIMESTAMP '2020-06-01 10:00:00'")) {
            rs.next();
            assertThat(rs.getBoolean(1)).isTrue();
        }
    }

    @Test
    @DisplayName("the probe above is sensitive to the setting — it is not vacuous on a UTC host")
    void probeIsZoneSensitive() throws Exception {
        try (Connection conn = DuckDbSession.open();
             Statement st = conn.createStatement()) {
            // Deliberately unpin, on this connection only: if the renderings and the predicate
            // above were constants rather than answers about the session, this control would still
            // see UTC and the tests above would prove nothing on a UTC-zoned CI host.
            st.execute("SET TimeZone='Europe/Madrid'");
            try (ResultSet rs = st.executeQuery(ZONED_CAST)) {
                rs.next();
                assertThat(rs.getString(1)).isEqualTo("2020-06-01 12:00:00+02");
                assertThat(rs.getString(2)).isEqualTo("2020-06-01 12:00:00+02");
            }
            try (ResultSet rs = st.executeQuery(
                    "SELECT TIMESTAMPTZ '2020-06-01 10:00:00+00' = TIMESTAMP '2020-06-01 10:00:00'")) {
                rs.next();
                assertThat(rs.getBoolean(1)).isFalse();
            }
        }
    }

    @Test
    @DisplayName("the pin survives the lockdown sequence, which locks configuration afterwards")
    void survivesLockdown() throws Exception {
        // Ordering contract: DuckDbExecutor.lockDownFilesystem ends with lock_configuration=true,
        // after which no SET is accepted. The pin therefore has to happen at open, and this is the
        // test that fails if someone moves it later in a connection's life.
        try (Connection conn = DuckDbSession.open()) {
            try (Statement st = conn.createStatement()) {
                st.execute("SET enable_external_access=false");
                st.execute("SET lock_configuration=true");
            }
            assertThat(setting(conn)).isEqualTo("UTC");
        }
    }

    // ── the private spill directory ─────────────────────────────────────────

    private static final Path JVM_TEMPORARY_DIRECTORY = Path.of(System.getProperty("java.io.tmpdir"));

    private static final int SORTED_ROWS = 1_500_000;

    /** The directory itself is created only at the first spill, so only its parent can be resolved. */
    private static Path throughRealParent(Path dir) throws Exception {
        return dir.getParent().toRealPath().resolve(dir.getFileName());
    }

    private static Path spillDirectory(Connection conn) throws Exception {
        try (Statement st = conn.createStatement();
             ResultSet rs = st.executeQuery("SELECT current_setting('temp_directory')")) {
            rs.next();
            return Path.of(rs.getString(1));
        }
    }

    /** A sort of about 90 MB under a 40 MB limit: it cannot finish without temporary files. */
    private static long[] sortLargerThanMemory(Connection conn, int seed) throws Exception {
        try (Statement st = conn.createStatement()) {
            st.execute("SET memory_limit='40MB'");
            st.execute("SET threads=1");
            try (ResultSet rs = st.executeQuery("SELECT count(*), sum(i) FROM (SELECT i, repeat('x', 40) AS pad"
                    + " FROM range(" + SORTED_ROWS + ") t(i) ORDER BY hash(i + " + seed + ")) q")) {
                rs.next();
                return new long[] {rs.getLong(1), rs.getLong(2)};
            }
        }
    }

    @Test
    @DisplayName("each session has a temporary directory of its own, under the JVM's")
    void temporaryDirectoryIsPrivate() throws Exception {
        try (Connection first = DuckDbSession.open(); Connection second = DuckDbSession.open()) {
            assertThat(spillDirectory(first)).isNotEqualTo(spillDirectory(second));
            assertThat(List.of(spillDirectory(first), spillDirectory(second)))
                    .allSatisfy(dir -> {
                        assertThat(dir.getParent()).isEqualTo(JVM_TEMPORARY_DIRECTORY);
                        assertThat(dir.getFileName().toString()).startsWith("aran-duckdb-spill-");
                    });
        }
    }

    @Test
    @DisplayName("sessions that sort more than their memory at the same time all finish with their own rows")
    void concurrentSpillsDoNotCollide() throws Exception {
        // DuckDB's default temporary directory is .tmp under the working directory, and its files
        // are named by a counter that starts at 0 in every in-memory database. Three sessions
        // spilling at once wrote the same files: each failed with "Could not read enough bytes
        // from file .tmp/duckdb_temp_storage_…" or "Cannot open file", every time this was run.
        int sessions = 3;
        ExecutorService pool = Executors.newFixedThreadPool(sessions);
        try {
            CyclicBarrier together = new CyclicBarrier(sessions);
            List<Future<long[]>> results = new ArrayList<>();
            for (int i = 0; i < sessions; i++) {
                int seed = i;
                results.add(pool.submit(() -> {
                    try (Connection conn = DuckDbSession.open()) {
                        together.await();
                        return sortLargerThanMemory(conn, seed);
                    }
                }));
            }
            for (Future<long[]> result : results) {
                assertThat(result.get()).containsExactly(SORTED_ROWS, (long) SORTED_ROWS * (SORTED_ROWS - 1) / 2);
            }
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    @DisplayName("a session's temporary directory exists only while the session that spilled is open")
    void temporaryDirectoryGoesWithTheSession() throws Exception {
        Path dir;
        try (Connection conn = DuckDbSession.open()) {
            dir = spillDirectory(conn);
            // Created by DuckDB at the first spill, so a session that never spills leaves nothing.
            assertThat(dir).doesNotExist();
            sortLargerThanMemory(conn, 0);
            assertThat(dir).isDirectory();
        }
        assertThat(dir).doesNotExist();
    }

    @Test
    @DisplayName("after the lockdown, the one directory DuckDB leaves readable is the session's own temporary directory")
    void lockdownLeavesOnlyThePrivateDirectoryReadable() throws Exception {
        // enable_external_access=false adds the temporary directory to allowed_directories. With
        // the shared default, a locked-down session could read whatever another session spilled.
        try (Connection conn = DuckDbSession.open(); Statement st = conn.createStatement()) {
            st.execute("SET enable_external_access=false");
            st.execute("SET lock_configuration=true");
            try (ResultSet rs = st.executeQuery("SELECT len(current_setting('allowed_directories')),"
                    + " current_setting('allowed_directories')[1]")) {
                rs.next();
                assertThat(rs.getInt(1)).isEqualTo(1);
                // Compared through the parent's real path: on macOS the temporary folder is under
                // /var, a link to /private/var, and DuckDB lists the resolved form.
                assertThat(throughRealParent(Path.of(rs.getString(2))))
                        .isEqualTo(throughRealParent(spillDirectory(conn)));
            }
        }
    }
}
