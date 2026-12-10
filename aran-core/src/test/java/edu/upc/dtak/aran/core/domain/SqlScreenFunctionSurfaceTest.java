package edu.upc.dtak.aran.core.domain;

import edu.upc.dtak.aran.core.util.DuckDbSession;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.Set;
import java.util.TreeSet;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The screen's name list is a list of DuckDB functions that run SQL from a string or hand back
 * process state, and a DuckDB upgrade can add one. This asks the bundled DuckDB for every
 * function whose name suggests either, and fails on one that is neither refused nor reviewed.
 */
class SqlScreenFunctionSurfaceTest {

    /** Reviewed: none of these binds or runs its argument or reads a file. */
    private static final Set<String> REVIEWED_HARMLESS = Set.of(
            // parse only: text to a syntax tree and back
            "json_serialize_sql", "json_deserialize_sql",
            // the text and the id of the statement being run
            "current_query", "current_query_id",
            // pragmas, which the screen refuses as statements
            "verify_serializer", "disable_verify_serializer",
            // a variable of this session; setting one is a statement the screen refuses
            "getvariable",
            // Reads a session setting. Allowed: the lockdown tests ask the session itself whether
            // external access is off. Aran keeps credentials in DuckDB secrets, which no setting
            // shows; the one exposure is a backend started with AWS_* variables, which DuckDB
            // copies into its s3_* settings, and the deployment docs say not to.
            "current_setting");

    @Test
    @DisplayName("every DuckDB function named like SQL-in-a-string or process state is refused by the screen, or reviewed")
    void noUnreviewedIndirectionFunction() throws Exception {
        Set<String> unreviewed = new TreeSet<>();
        Set<String> seen = new TreeSet<>();
        try (Connection c = DuckDbSession.open(); Statement st = c.createStatement();
             ResultSet rs = st.executeQuery("SELECT DISTINCT lower(function_name) FROM duckdb_functions() "
                     + "WHERE regexp_matches(lower(function_name), "
                     + "'serialize|query|execute|setting|getenv|variable|secret')")) {
            while (rs.next()) {
                String name = rs.getString(1);
                seen.add(name);
                boolean refused = WrapperSqlValidator.findForbiddenConstruct(
                        "SELECT " + name + "('x') AS v FROM int_C") != null;
                if (!refused && !REVIEWED_HARMLESS.contains(name)) {
                    unreviewed.add(name);
                }
            }
        }
        // The listing must reach the JSON functions, or this test watches nothing.
        assertThat(seen).contains("json_serialize_plan", "json_execute_serialized_sql", "current_setting", "query");
        assertThat(unreviewed)
                .as("new DuckDB functions: refuse them in WrapperSqlValidator or review them here")
                .isEmpty();
    }
}
