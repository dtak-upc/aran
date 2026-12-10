package edu.upc.dtak.aran.operators.queryengine;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** Failure reporting and the runaway-query ceiling. */
class DuckDbExecutorRobustnessTest {

    private static final String CLS = "http://example.com/C";
    private static final String NAME = "http://example.com/name";

    private static MappingCatalog catalog() {
        var cls = new MappingCatalog.IntegratedClass(CLS, List.of(
                new MappingCatalog.SourceView("ds", "SELECT * FROM ${SNAPSHOT}",
                        Map.of(NAME, "n"), 1)));
        return new MappingCatalog(Map.of(CLS, cls), List.of(), List.of(), "v1");
    }

    private static Path fixture() throws Exception {
        Path p = Files.createTempFile("aran-robust-", ".json");
        Files.writeString(p, "{\"n\":\"a\"}\n");
        return p;
    }

    @Test
    @DisplayName("a bad column name reaches the caller with DuckDB's own diagnostic")
    void queryErrorCarriesTheCause() throws Exception {
        // The wrapper's message is a constant, and QueryEngineOperator's catch-all reports
        // getMessage(), so this used to surface as "Query execution failed" and nothing else.
        Path data = fixture();
        try {
            DuckDbExecutor.SnapshotResolver resolver =
                    d -> "read_json_auto('" + data.toAbsolutePath() + "')";
            try (DuckDbExecutor exec = new DuckDbExecutor(catalog(), resolver)) {
                exec.prepare();
                assertThatThrownBy(() -> exec.run("SELECT titel FROM int_C"))
                        .hasMessageStartingWith("Query execution failed: ")
                        .hasMessageContaining("titel");
            }
        } finally {
            Files.deleteIfExists(data);
        }
    }

    @Test
    @DisplayName("an unknown table is reported as DuckDB's catalog error alone, without the driver's pending-result wrapper")
    void unknownTableSaysOnlyTheCatalogError() throws Exception {
        // The driver wraps a failed statement as "Invalid Input Error: Attempting to execute an
        // unsuccessful or closed pending query result Error: Catalog Error: …", which buried the one
        // useful sentence under words about the driver's own state.
        Path data = fixture();
        try {
            DuckDbExecutor.SnapshotResolver resolver =
                    d -> "read_json_auto('" + data.toAbsolutePath() + "')";
            try (DuckDbExecutor exec = new DuckDbExecutor(catalog(), resolver)) {
                exec.prepare();
                RuntimeException failure = org.junit.jupiter.api.Assertions.assertThrows(
                        RuntimeException.class, () -> exec.run("SELECT * FROM acmm"));
                // What the operator's catch-all hands the caller, said once.
                String said = EngineErrors.rootMessage(failure);
                assertThat(said)
                        .startsWith("Query execution failed: Catalog Error: Table with name acmm does not exist")
                        .doesNotContain("pending query result")
                        .doesNotContain("pg_namespace");
                assertThat(said.split("Catalog Error", -1)).as("the error said once").hasSize(2);
            }
        } finally {
            Files.deleteIfExists(data);
        }
    }

    @Test
    @DisplayName("an error that only names the engine's interrupt word is reported as itself, not as a stopped query")
    void interruptWordInAnErrorIsNotATimeout() throws Exception {
        Path data = fixture();
        try {
            DuckDbExecutor.SnapshotResolver resolver =
                    d -> "read_json_auto('" + data.toAbsolutePath() + "')";
            try (DuckDbExecutor exec = new DuckDbExecutor(catalog(), resolver)) {
                exec.prepare();
                RuntimeException failure = org.junit.jupiter.api.Assertions.assertThrows(
                        RuntimeException.class,
                        () -> exec.run("SELECT \"INTERRUPT Error: Interrupted!\" FROM int_C"));
                assertThat(EngineErrors.rootMessage(failure))
                        .startsWith("Query execution failed: Binder Error")
                        .doesNotContain("took longer than");
                RuntimeException cast = org.junit.jupiter.api.Assertions.assertThrows(
                        RuntimeException.class,
                        () -> exec.run("SELECT CAST('INTERRUPT Error: Interrupted!' AS INTEGER)"));
                assertThat(EngineErrors.rootMessage(cast))
                        .startsWith("Query execution failed: Conversion Error")
                        .doesNotContain("took longer than");
            }
        } finally {
            Files.deleteIfExists(data);
        }
    }

    @Test
    @DisplayName("a failing prepare says which statement broke, not just that prepare failed")
    void prepareErrorCarriesTheCause() {
        // A wrapper referencing a column its source does not have is the realistic case: the
        // failure happens in DDL, long before any user query runs.
        var cls = new MappingCatalog.IntegratedClass(CLS, List.of(
                new MappingCatalog.SourceView("ds", "SELECT missing_column FROM ${SNAPSHOT}",
                        Map.of(NAME, "n"), 1)));
        var cat = new MappingCatalog(Map.of(CLS, cls), List.of(), List.of(), "v1");

        try (DuckDbExecutor exec = new DuckDbExecutor(cat, d -> "(SELECT 'a' AS n)")) {
            assertThatThrownBy(exec::prepare)
                    .hasMessageContaining("Failed to prepare DuckDB executor")
                    .hasMessageContaining("missing_column");
        } catch (Exception e) {
            throw new AssertionError(e);
        }
    }

    @Test
    @DisplayName("an unbounded query is stopped at its limit and the caller is told so, in words")
    void runawayQueryIsInterrupted() throws Exception {
        // Without a ceiling, a cross join over two federated scans pins the request thread and
        // its connection until the client gives up — and the server never learns to stop.
        // Verified as behaviour, because setQueryTimeout silently doing nothing would be the
        // failure mode worth catching.
        Path data = fixture();
        try {
            DuckDbExecutor.SnapshotResolver resolver =
                    d -> "read_json_auto('" + data.toAbsolutePath() + "')";
            try (DuckDbExecutor exec = new DuckDbExecutor(catalog(), resolver)) {
                exec.prepare();
                assertThat(exec.queryTimeoutSeconds())
                        .as("run() must carry a finite ceiling")
                        .isGreaterThan(0);

                // Ceiling lowered so the test does not have to wait the production two minutes.
                exec.setQueryTimeoutSeconds(1);
                long started = System.currentTimeMillis();
                RuntimeException failure = org.junit.jupiter.api.Assertions.assertThrows(
                        RuntimeException.class,
                        () -> exec.run("SELECT count(*) FROM range(200000000000)"));
                // What the operator's catch-all hands the caller.
                assertThat(EngineErrors.rootMessage(failure)).isEqualTo("The query took longer than"
                        + " 1 second, the limit for a query that returns a page of rows, and was stopped.");
                assertThat(System.currentTimeMillis() - started)
                        .as("the timeout must actually fire")
                        .isLessThan(30_000L);
            }
        } finally {
            Files.deleteIfExists(data);
        }
    }

    @Test
    @DisplayName("a whole-result COPY is stopped at its ceiling, and the error says which limit it hit")
    void runawayCopyIsStopped() throws Exception {
        // An export or a JDBC read COPYs on the request thread; a statement that never ends would
        // pin that thread and this connection long after its client had gone.
        Path target = Files.createTempFile("aran-copy-timeout-", ".parquet");
        Files.delete(target);
        try (EmptyExecutor holder = new EmptyExecutor()) {
            long started = System.currentTimeMillis();
            assertThatThrownBy(() -> holder.exec.execute("COPY (SELECT count(*) AS n FROM generate_series(1, 2000000000) a,"
                    + " generate_series(1, 2000000000) b) TO '"
                    + target.toAbsolutePath() + "' (FORMAT PARQUET)", java.time.Duration.ofSeconds(1)))
                    .isInstanceOf(QueryTimeoutException.class)
                    .hasMessage("The query took longer than 1 second, the limit for an export or a"
                            + " JDBC read, and was stopped.");
            assertThat(System.currentTimeMillis() - started)
                    .as("the ceiling must actually fire")
                    .isLessThan(30_000L);
        } finally {
            Files.deleteIfExists(target);
        }
    }

    @Test
    @Timeout(value = 60, threadMode = Timeout.ThreadMode.SEPARATE_THREAD) // a hang fails, not blocks
    @DisplayName("binding the sources is stopped at the ceiling, and the error names that phase")
    void slowPrepareIsStopped() throws Exception {
        // A wrapper-output cache fill runs the whole wrapper inside prepare(), before the query's
        // own timeout starts; so does a slow attachment. Without the prepare ceiling this fill
        // would run for as long as the cross join takes.
        Path cacheDir = Files.createTempDirectory("aran-prepare-timeout-");
        try {
            WrapperOutputCache cache = new WrapperOutputCache(cacheDir.toString(), 1L << 30);
            String key = WrapperOutputCache.key(java.util.UUID.randomUUID(), "snap",
                    "SELECT * FROM ${SNAPSHOT}", List.of());
            DuckDbExecutor.SnapshotResolver endless = d -> "(SELECT count(*) AS n"
                    + " FROM generate_series(1, 2000000000) a, generate_series(1, 2000000000) b)";
            try (DuckDbExecutor exec = new DuckDbExecutor(catalog(), endless)) {
                exec.withPrepareCeiling(java.time.Duration.ofSeconds(1))
                        .withWrapperOutputCache(cache, Map.of(ViewNames.wrapperView("ds", CLS),
                                new WrapperOutputCache.Spec("ds", key, List.of())));
                long started = System.currentTimeMillis();
                assertThatThrownBy(exec::prepare)
                        .isInstanceOf(QueryTimeoutException.class)
                        .hasMessage("Preparing the sources took longer than 1 second and was stopped.");
                assertThat(System.currentTimeMillis() - started)
                        .as("the ceiling must actually fire")
                        .isLessThan(30_000L);
            }
            assertThat(cache.stats().get("refusedKeys"))
                    .as("a fill stopped by the ceiling is remembered, or every later query would"
                            + " start it again and be stopped the same way")
                    .isEqualTo(1L);
            try (DuckDbExecutor retry = new DuckDbExecutor(catalog(), endless)) {
                retry.withPrepareCeiling(java.time.Duration.ofSeconds(1))
                        .withWrapperOutputCache(cache, Map.of(ViewNames.wrapperView("ds", CLS),
                                new WrapperOutputCache.Spec("ds", key, List.of())));
                retry.prepare();   // binds the logical wrapper view, at no cost
            }
        } finally {
            try (var files = Files.walk(cacheDir)) {
                files.sorted(java.util.Comparator.reverseOrder()).forEach(p -> p.toFile().delete());
            }
        }
    }

    @Test
    @DisplayName("a binder or conversion error that spells 'interrupt' is not reported as a timeout")
    void anErrorNamingInterruptIsNotATimeout() throws Exception {
        Path target = Files.createTempFile("aran-copy-error-", ".parquet");
        Files.delete(target);
        try (EmptyExecutor holder = new EmptyExecutor()) {
            for (String select : List.of("SELECT interrupt_x FROM range(1)",
                    "SELECT * FROM interrupts", "SELECT CAST('interrupted' AS INTEGER)")) {
                assertThatThrownBy(() -> holder.exec.execute("COPY (" + select + ") TO '"
                        + target.toAbsolutePath() + "' (FORMAT PARQUET)", java.time.Duration.ofMinutes(15)))
                        .as(select)
                        .isNotInstanceOf(QueryTimeoutException.class)
                        .hasMessageContaining("interrupt");
            }
        } finally {
            Files.deleteIfExists(target);
        }
    }

    /** An executor over an empty catalog: the statement under test names no view. */
    private static final class EmptyExecutor implements AutoCloseable {
        final DuckDbExecutor exec = new DuckDbExecutor(
                new MappingCatalog(Map.of(), List.of(), List.of(), "v1"), d -> "(SELECT 1)");

        @Override
        public void close() throws java.sql.SQLException {
            exec.close();
        }
    }
}
