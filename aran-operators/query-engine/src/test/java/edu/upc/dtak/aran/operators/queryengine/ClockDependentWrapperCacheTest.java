package edu.upc.dtak.aran.operators.queryengine;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.FileWriter;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import edu.upc.dtak.aran.core.util.DuckDbSession;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * The wrapper-output cache is keyed by snapshot and wrapper text and never invalidated, which is
 * right only for a wrapper that is a function of its snapshot. A wrapper that reads the clock or a
 * random source ("the last 30 days") is served live every time instead; it is not refused.
 */
@DisplayName("A wrapper whose rows depend on the clock or on chance is not cached")
class ClockDependentWrapperCacheTest {

    private static final String NAME = "http://ex/prop/name";
    private static final String AUTHOR = "http://ex/prop/author_id";
    private static final String CLASS_IRI = "urn:IResearcher";
    private static final String W_VIEW = "w_researchers_IResearcher";
    private static final UUID TENANT = UUID.randomUUID();
    private static final Map<String, SourceResolver.Snapshot> SNAPSHOTS = Map.of(
            "researchers", new SourceResolver.Snapshot("snap-1", "JSON", "researchers.json"));

    @TempDir Path dataDir;
    @TempDir Path cacheDir;

    /** One class with a join key, so the identity rule does not decide; only the wrapper differs. */
    private static MappingCatalog catalog(String wrapper) {
        MappingCatalog.SourceView src = new MappingCatalog.SourceView(
                "researchers", wrapper, Map.of(NAME, "name", AUTHOR, "author_id"));
        return new MappingCatalog(Map.of(CLASS_IRI, new MappingCatalog.IntegratedClass(CLASS_IRI, List.of(src))),
                List.of(new MappingCatalog.JoinProperty("urn:collab", CLASS_IRI, CLASS_IRI, AUTHOR, AUTHOR)),
                List.of(), "v1");
    }

    private static boolean cached(String wrapper) {
        return SourceResolver.wrapperCacheSpecs(TENANT, catalog(wrapper), SNAPSHOTS).containsKey(W_VIEW);
    }

    @ParameterizedTest
    @DisplayName("a wrapper that calls a clock, random or sequence function is not cached")
    @ValueSource(strings = {
            "SELECT name, author_id FROM ${SNAPSHOT} WHERE due < current_date",
            "SELECT name, author_id FROM ${SNAPSHOT} WHERE due < CURRENT_TIMESTAMP - INTERVAL 30 DAY",
            "SELECT name, author_id FROM ${SNAPSHOT} WHERE due > now() - INTERVAL 30 DAY",
            "SELECT name, author_id FROM ${SNAPSHOT} WHERE due > \"today\"()",
            "SELECT name, author_id FROM ${SNAPSHOT} WHERE random() < 0.5",
            "SELECT name, author_id, uuid() AS id FROM ${SNAPSHOT}",
            "SELECT name, author_id FROM ${SNAPSHOT} WHERE age(due) < INTERVAL 1 YEAR",
            "SELECT name, author_id FROM ${SNAPSHOT} WHERE due > ago(INTERVAL 1 DAY)",
            // DuckDB reads a quoted bare clock word as the call when the snapshot has no such column.
            "SELECT name, author_id FROM ${SNAPSHOT} WHERE due < \"current_date\"",
            "SELECT name, author_id, \"LOCALTIMESTAMP\" AS seen FROM ${SNAPSHOT}",
    })
    void volatileWrapperIsNotCached(String wrapper) {
        assertThat(cached(wrapper)).isFalse();
    }

    @ParameterizedTest
    @DisplayName("a column named like a bracketed call, a string or a comment still is")
    @ValueSource(strings = {
            "SELECT name, author_id FROM ${SNAPSHOT} WHERE h_index >= 0",
            "SELECT name, author_id, now FROM ${SNAPSHOT}",
            "SELECT name, author_id, \"now\" FROM ${SNAPSHOT}",
            "SELECT name, author_id FROM ${SNAPSHOT} WHERE status <> 'now()'",
            "SELECT name, author_id FROM ${SNAPSHOT} -- filtered as of now()",
            "SELECT name AS \"http://ex/prop/now\", author_id FROM ${SNAPSHOT}",
    })
    void pureWrapperIsCached(String wrapper) {
        assertThat(cached(wrapper)).isTrue();
    }

    @Test
    @DisplayName("the executor binds a clock-dependent wrapper's logical view, and caches a pure one")
    void executorBindsTheLogicalView() throws Exception {
        Path source = dataDir.resolve("researchers.json");
        try (FileWriter fw = new FileWriter(source.toFile())) {
            fw.write("[{\"name\":\"ada\",\"author_id\":1,\"due\":\"2000-01-01\"},"
                    + "{\"name\":\"bob\",\"author_id\":2,\"due\":\"2999-01-01\"}]");
        }
        DuckDbExecutor.SnapshotResolver resolver = ds -> "read_json_auto('" + source + "')";
        WrapperOutputCache cache = new WrapperOutputCache(cacheDir.toString(), 64L * 1024 * 1024);

        assertThat(wrapperViewBody("SELECT name, author_id FROM ${SNAPSHOT} WHERE due < current_date",
                resolver, cache)).doesNotContain("read_parquet").contains("current_date");
        assertThat(wrapperViewBody("SELECT name, author_id FROM ${SNAPSHOT} WHERE due < DATE '2500-01-01'",
                resolver, cache)).contains("read_parquet");
    }

    private String wrapperViewBody(String wrapper, DuckDbExecutor.SnapshotResolver resolver,
                                   WrapperOutputCache cache) throws Exception {
        MappingCatalog cat = catalog(wrapper);
        try (DuckDbExecutor exec = new DuckDbExecutor(cat, resolver)) {
            exec.restrictFilesystemTo(List.of(dataDir, cacheDir))
                    .withWrapperOutputCache(cache, SourceResolver.wrapperCacheSpecs(TENANT, cat, SNAPSHOTS))
                    .prepare();
            List<List<Object>> rows = exec.run(
                    "SELECT sql FROM duckdb_views() WHERE view_name = '" + W_VIEW + "'").rows();
            return (String) rows.get(0).get(0);
        }
    }

    @Test
    @DisplayName("every function the list names exists in the DuckDB on the classpath")
    void everyListedFunctionExists() throws Exception {
        try (Connection c = DuckDbSession.open(); Statement st = c.createStatement();
             ResultSet rs = st.executeQuery("SELECT DISTINCT lower(function_name) FROM duckdb_functions()")) {
            java.util.Set<String> known = new java.util.HashSet<>();
            while (rs.next()) known.add(rs.getString(1));
            // The bracketless keywords are rewritten by the parser, not listed as functions.
            assertThat(SourceResolver.VOLATILE_FUNCTIONS).allSatisfy(f -> assertThat(
                    known.contains(f) || List.of("current_time", "current_timestamp", "localtime",
                            "localtimestamp").contains(f)).as(f).isTrue());
        }
    }
}
