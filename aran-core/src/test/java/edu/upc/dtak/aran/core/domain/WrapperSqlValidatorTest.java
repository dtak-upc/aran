package edu.upc.dtak.aran.core.domain;

import org.apache.calcite.sql.JoinType;
import org.apache.calcite.sql.SqlJoin;
import org.apache.calcite.sql.SqlNode;
import org.apache.calcite.sql.SqlSelect;
import org.apache.calcite.sql.parser.SqlParser;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * The wrapper SQL a user stores is concatenated verbatim into a {@code CREATE VIEW}
 * and executed by DuckDB, so this validator is a security boundary rather than a
 * convenience check. These tests pin that boundary.
 */
class WrapperSqlValidatorTest {

    // ── Legitimate wrappers must keep working ────────────────────────────────

    @Test
    @DisplayName("the default wrapper the product itself generates is accepted")
    void acceptsTheDefaultWrapper() {
        assertThatCode(() -> WrapperSqlValidator.validate("SELECT * FROM ${SNAPSHOT}"))
                .doesNotThrowAnyException();
    }

    @ParameterizedTest
    @DisplayName("ordinary projections, casts and predicates are accepted")
    @ValueSource(strings = {
            "SELECT name, h_index FROM ${SNAPSHOT}",
            "SELECT CAST(h_index AS INTEGER) AS h FROM ${SNAPSHOT}",
            "SELECT UPPER(name) AS name FROM ${SNAPSHOT} WHERE h_index > 0",
            "SELECT COALESCE(name, 'unknown') AS name FROM ${SNAPSHOT}",
            "SELECT SUBSTRING(name, 1, 10) AS short_name FROM ${SNAPSHOT}",
    })
    void acceptsOrdinaryProjections(String sql) {
        assertThatCode(() -> WrapperSqlValidator.validate(sql)).doesNotThrowAnyException();
    }

    // ── The attack this validator exists to stop ─────────────────────────────

    @ParameterizedTest
    @DisplayName("DuckDB filesystem and network readers are rejected")
    @ValueSource(strings = {
            "SELECT * FROM read_csv_auto('/etc/passwd')",
            "SELECT * FROM read_csv('/etc/passwd')",
            "SELECT * FROM read_json('/etc/passwd')",
            "SELECT * FROM read_json_auto('/etc/passwd')",
            "SELECT * FROM read_parquet('/etc/shadow')",
            "SELECT * FROM read_text('/etc/passwd')",
            "SELECT * FROM read_blob('/etc/passwd')",
            "SELECT * FROM read_ndjson('/etc/passwd')",
    })
    void rejectsFileReaders(String sql) {
        assertThatThrownBy(() -> WrapperSqlValidator.validate(sql))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    @DisplayName("SSRF to the cloud metadata endpoint is rejected")
    void rejectsCloudMetadataSsrf() {
        assertThatThrownBy(() -> WrapperSqlValidator.validate(
                "SELECT * FROM read_csv_auto('http://169.254.169.254/latest/meta-data/iam/security-credentials/')"))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @ParameterizedTest
    @DisplayName("cross-database scanners are rejected — postgres_scan reads every tenant's rows")
    @ValueSource(strings = {
            "SELECT * FROM postgres_scan('host=postgres user=aran password=aran dbname=aran','public','tenant')",
            "SELECT * FROM mysql_scan('host=mysql','db','t')",
            "SELECT * FROM sqlite_scan('/tmp/x.db','t')",
            "SELECT * FROM iceberg_scan('/tmp/x')",
            "SELECT * FROM delta_scan('/tmp/x')",
            "SELECT * FROM parquet_scan('/tmp/x.parquet')",
    })
    void rejectsCrossDatabaseScanners(String sql) {
        assertThatThrownBy(() -> WrapperSqlValidator.validate(sql))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    @DisplayName("a forbidden reader hidden inside a nested subquery is still caught")
    void rejectsReaderNestedInSubquery() {
        assertThatThrownBy(() -> WrapperSqlValidator.validate(
                "SELECT * FROM ${SNAPSHOT} WHERE name IN (SELECT x FROM read_csv_auto('/etc/passwd'))"))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    @DisplayName("a forbidden reader in the projection list is still caught")
    void rejectsReaderInProjection() {
        assertThatThrownBy(() -> WrapperSqlValidator.validate(
                "SELECT (SELECT x FROM read_text('/etc/passwd')) AS leaked FROM ${SNAPSHOT}"))
                .isInstanceOf(IllegalArgumentException.class);
    }

    // ── Reader indirection through query()/query_table() (sec-audit F-QUERY-5 / F-MALSRC-10) ──
    //
    // query('…') and query_table('…') are DuckDB table functions that execute a SQL string or scan
    // a table named by a string. They are pure indirection: the actual reader (read_text, …) lives
    // INSIDE the string argument, so neither the token scan (it sees no read_text token) nor the
    // AST walk (Calcite parses the argument as a string literal, not a call) catches it, and a
    // top-level FROM ${SNAPSHOT} keeps the FROM check happy while the read hides in a scalar
    // subquery. Blocking the indirection functions themselves is what closes the hole.

    @ParameterizedTest
    @DisplayName("query()/query_table()/json_execute_serialized_sql() reader indirection is rejected")
    @ValueSource(strings = {
            "SELECT (SELECT content FROM query('SELECT content FROM read_text(''/etc/passwd'')')) AS leak FROM ${SNAPSHOT}",
            "SELECT * FROM query('SELECT * FROM read_text(''/etc/passwd'')')",
            "SELECT * FROM query_table('some_other_table')",
            "SELECT (SELECT name FROM query('SELECT * FROM duckdb_secrets()')) AS s FROM ${SNAPSHOT}",
            // json_execute_serialized_sql runs the SQL encoded in a JSON string — a third indirection
            // reader, found by the sec-hardening review, reproduced against DuckDB 1.5.5.
            "SELECT (SELECT content FROM json_execute_serialized_sql('{}')) AS leak FROM ${SNAPSHOT}",
            // parquet metadata table functions probe arbitrary server paths.
            "SELECT (SELECT count(*) FROM parquet_file_metadata('/tmp/x.parquet')) c FROM ${SNAPSHOT}",
    })
    void rejectsQueryIndirection(String sql) {
        assertThatThrownBy(() -> WrapperSqlValidator.validate(sql))
                .isInstanceOf(IllegalArgumentException.class);
    }

    // json_serialize_plan('<sql>') BINDS the SQL in its string argument, as a scalar function, so
    // the structural screen (no function in table position) does not see it. A reader inside the
    // string sniffs its file at bind time, and the binder's error hands a line of the file back
    // as "candidate" column names.
    @ParameterizedTest
    @DisplayName("a scalar function that binds SQL from a string is refused by every screen")
    @ValueSource(strings = {
            "SELECT json_serialize_plan('SELECT nope FROM read_csv(''/etc/passwd'', header=true)') AS p FROM ${SNAPSHOT}",
            "SELECT JSON_SERIALIZE_PLAN('SELECT 1') AS p FROM ${SNAPSHOT}",
    })
    void rejectsScalarIndirection(String sql) {
        assertThatThrownBy(() -> WrapperSqlValidator.validate(sql))
                .isInstanceOf(IllegalArgumentException.class);
        assertThat(WrapperSqlValidator.findForbiddenConstruct(sql.replace("${SNAPSHOT}", "int_C")))
                .isNotNull();
    }

    @Test
    @DisplayName("ANY function call in table position is refused, even one not on the name list (structural backstop)")
    void rejectsUnknownTableFunctionByStructure() {
        // The name blocklist is a losing race against DuckDB's function surface, so the screen also
        // refuses a table-valued function in FROM position structurally. A future/unknown reader
        // used as a table source is caught without being enumerated.
        assertThatThrownBy(() -> WrapperSqlValidator.validate(
                "SELECT (SELECT x FROM some_future_reader('/etc/passwd')) AS leak FROM ${SNAPSHOT}"))
                .isInstanceOf(IllegalArgumentException.class);
        assertThat(WrapperSqlValidator.findForbiddenConstruct(
                "SELECT * FROM totally_unknown_tvf('x')")).isNotNull();
    }

    @Test
    @DisplayName("benign table functions (unnest, generate_series) still pass the structural screen")
    void allowsBenignTableFunctions() {
        assertThat(WrapperSqlValidator.findForbiddenConstruct(
                "SELECT * FROM unnest(['a', 'b'])")).isNull();
        assertThat(WrapperSqlValidator.findForbiddenConstruct(
                "SELECT * FROM ${SNAPSHOT} WHERE n IN (SELECT g FROM generate_series(1, 10) AS t(g))"))
                .isNull();
    }

    @Test
    @DisplayName("the query() indirection call is caught by the token screen directly")
    void screenRejectsQueryIndirection() {
        assertThat(WrapperSqlValidator.findForbiddenConstruct(
                "SELECT * FROM query('SELECT * FROM read_text(''/etc/passwd'')')"))
                .isNotNull()
                .contains("function call");
    }

    // ── Structural constraints ───────────────────────────────────────────────

    @Test
    @DisplayName("joining away from the snapshot is rejected")
    void rejectsJoin() {
        assertThatThrownBy(() -> WrapperSqlValidator.validate(
                "SELECT * FROM ${SNAPSHOT} JOIN other_table ON 1 = 1"))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("join");
    }

    @Test
    @DisplayName("a FROM that does not reference the snapshot is rejected")
    void rejectsForeignFromClause() {
        assertThatThrownBy(() -> WrapperSqlValidator.validate("SELECT * FROM some_other_table"))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("FROM clause");
    }

    // ── The comma-lateral shape (S4-3) ───────────────────────────────────────
    //
    // Every UNNEST wrapper WrapperSqlBuilder emits for a nested-JSON class is a comma lateral,
    // and Calcite gives a comma-separated FROM the same node type as an explicit JOIN. This
    // section pins the parser fact the fix rests on, then the behaviour it buys.

    @Test
    @DisplayName("PARSE FACT: Calcite represents a comma lateral as a SqlJoin with JoinType.COMMA")
    void commaLateralParsesAsCommaJoin() throws Exception {
        // Not a test of this class — a test of the assumption the fix below is built on. Without
        // it, "unwrap the COMMA join" is a guess about Calcite's grammar rather than a fact.
        SqlNode node = SqlParser.create(
                "SELECT _r1 FROM dummy_snapshot_table s, UNNEST(s.\"tags\") AS u1(_r1)").parseQuery();
        SqlNode from = ((SqlSelect) node).getFrom();

        assertThat(from).isInstanceOf(SqlJoin.class);
        SqlJoin join = (SqlJoin) from;
        assertThat(join.getJoinType()).isEqualTo(JoinType.COMMA);
        assertThat(join.getCondition()).isNull();
        assertThat(join.getLeft().toString().toUpperCase(java.util.Locale.ROOT))
                .contains("DUMMY_SNAPSHOT_TABLE");
        // The right operand is `UNNEST(...) AS u1(_r1)` — an AS call wrapping the UNNEST call,
        // which is why the allowance has to look through AS to find the function name.
        assertThat(join.getRight().toString().toUpperCase(java.util.Locale.ROOT)).contains("UNNEST");
    }

    @ParameterizedTest
    @DisplayName("every shape WrapperSqlBuilder emits for nested JSON is accepted")
    @ValueSource(strings = {
            // single unnest — "$.artworks[*]"
            "SELECT _r1.\"title\" AS \"t\" FROM ${SNAPSHOT} s, UNNEST(s.\"artworks\") AS u1(_r1)",
            // chained unnest — "$.artworks[*].creators[*]"
            "SELECT _r2.\"name\" AS \"n\" FROM ${SNAPSHOT} s, "
                    + "UNNEST(s.\"artworks\") AS u1(_r1), UNNEST(_r1.\"creators\") AS u2(_r2)",
            // array-of-primitives property unnested off the row expression
            "SELECT _r1 AS \"tag\" FROM ${SNAPSHOT} s, UNNEST(s.\"tags\") AS u1(_r1)",
            // the other benign table functions the structural screen already allows
            "SELECT g FROM ${SNAPSHOT} s, generate_series(1, 10) AS t(g)",
    })
    void acceptsBenignCommaLaterals(String sql) {
        assertThatCode(() -> WrapperSqlValidator.validate(sql)).doesNotThrowAnyException();
    }

    @ParameterizedTest
    @DisplayName("a comma lateral is not a hole: a second table, a real join and a non-benign "
            + "table function are all still refused")
    @ValueSource(strings = {
            // a second snapshot reference is still a second table
            "SELECT * FROM ${SNAPSHOT} s, ${SNAPSHOT} t",
            "SELECT * FROM ${SNAPSHOT} s, other_table t",
            "SELECT * FROM ${SNAPSHOT} s CROSS JOIN other_table t",
            "SELECT * FROM ${SNAPSHOT} s, UNNEST(s.\"tags\") AS u1(_r1), other_table t",
            // a reader comma-joined in place of the lateral
            "SELECT * FROM ${SNAPSHOT} s, read_csv('/etc/passwd')",
            "SELECT * FROM ${SNAPSHOT} s, http_get('http://169.254.169.254/')",
            // the snapshot on the right of a lateral is not "the snapshot alone" either
            "SELECT * FROM UNNEST([1, 2]) AS u1(_r1), ${SNAPSHOT} s",
    })
    void rejectsNonBenignCommaLaterals(String sql) {
        assertThatThrownBy(() -> WrapperSqlValidator.validate(sql))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    @DisplayName("a non-SELECT statement is rejected")
    void rejectsNonSelect() {
        assertThatThrownBy(() -> WrapperSqlValidator.validate("INSERT INTO ${SNAPSHOT} VALUES (1)"))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    @DisplayName("empty and blank wrappers are rejected")
    void rejectsBlank() {
        assertThatThrownBy(() -> WrapperSqlValidator.validate("   "))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> WrapperSqlValidator.validate(null))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    @DisplayName("unparseable SQL is rejected rather than passed through")
    void rejectsGarbage() {
        assertThatThrownBy(() -> WrapperSqlValidator.validate("SELECT FROM WHERE ("))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    @DisplayName("forbidden-name matching is case-insensitive")
    void rejectionIsCaseInsensitive() {
        assertThatThrownBy(() -> WrapperSqlValidator.validate("SELECT * FROM ReAd_CsV_AuTo('/etc/passwd')"))
                .isInstanceOf(IllegalArgumentException.class);
    }

    // ── The token screen ─────────────────────────────────────────────────────
    //
    // findForbiddenConstruct is shared with the query engine's `run` and constraint paths, so
    // it is exercised here directly rather than only through validate(). Each case below was
    // accepted by the regex that preceded the tokenizer, and DuckDB executed it — on 1.3.1
    // when this was written, and still on the pinned 1.5.5.

    @ParameterizedTest
    @DisplayName("a string literal in table position is a file read, whatever it is quoted with")
    @ValueSource(strings = {
            "SELECT * FROM '/etc/passwd.csv'",
            "SELECT * FROM E'/etc/passwd.csv'",
            "SELECT * FROM (SELECT * FROM '/etc/passwd.csv')",
    })
    void screenRejectsReplacementScans(String sql) {
        assertThat(WrapperSqlValidator.findForbiddenConstruct(sql))
                .as(sql)
                .isNotNull()
                .contains("table reference");
    }

    @ParameterizedTest
    @DisplayName("a dollar-quoted string is refused wherever it stands, before its position matters")
    @ValueSource(strings = {
            "SELECT * FROM $$/etc/passwd.csv$$",
            "SELECT * FROM $tag$/etc/passwd.csv$tag$",
            "SELECT $$a$$ FROM ${SNAPSHOT}",
    })
    void screenRejectsDollarQuotes(String sql) {
        assertThat(WrapperSqlValidator.findForbiddenConstruct(sql))
                .as(sql)
                .isNotNull()
                .contains("'$' may appear only in the ${SNAPSHOT} placeholder");
    }

    // ── Lexing the way DuckDB lexes ──────────────────────────────────────────
    //
    // Each string below was accepted by the screen before it failed closed, while DuckDB reads a
    // live reader or a closing bracket in it (DuckDbLexingTest pins the engine's side).

    @ParameterizedTest
    @DisplayName("text the screen could read differently from DuckDB is refused")
    @ValueSource(strings = {
            // c$x$ is one name to DuckDB; the screen used to read $x$ … $x$ as a string
            "SELECT content AS c$x$ FROM read_text('/etc/hostname') WHERE 'a' <> '$x$'",
            "SELECT * FROM int_x WHERE a = $1",
            // a carriage return ends a -- comment for DuckDB
            "SELECT 1 --\r, content FROM read_text('/etc/hostname')",
            "SELECT 1 --\r, x FROM '/etc/passwd.csv'",
            // 1FROM is 1 FROM to DuckDB, so the string is in table position
            "SELECT 1FROM '/etc/passwd.csv'",
            "SELECT 0x1F",
            "SELECT 1.5e FROM int_x",
            "SELECT 1_000_ FROM int_x",
            // a Unicode line separator is part of a name, so e'…' after it is a plain string
            "SELECT 1 AS c\u2028e'\\' , content FROM read_text('/etc/hostname') --'",
            "SELECT 1 AS\u00a0x FROM int_x",
            // unterminated quotes and comments used to swallow the rest of the text
            "SELECT * FROM int_x WHERE a = 'x",
            "SELECT * FROM int_x WHERE a = E'x\\'",
            "SELECT * FROM \"int_x",
            "SELECT * FROM int_x /* a /* b */",
            // the placeholder is substituted as text, inside a literal too
            "SELECT '${SNAPSHOT}' FROM ${SNAPSHOT}",
            "SELECT \"${SNAPSHOT}\" FROM ${SNAPSHOT}",
            "SELECT a FROM ${SNAPSHOT} -- ${SNAPSHOT}",
            "SELECT a FROM ${SNAPSHOT} /* ${SNAPSHOT} */",
            // brackets must balance: a stray ')' closes a bracket the server opened
            "SELECT * FROM v) TO '/tmp/x' (FORMAT CSV) --",
            "SELECT * FROM int_x WHERE (a = 1",
            "SELECT [1, 2) FROM int_x",
            // a newline continues a string, and an E-string keeps its escapes when continued
            "SELECT e'a'\n'\\' AS x, ' AS y, content FROM read_text($$/etc/hostname$$) WHERE e'\\'' <> 'zz'",
            "SELECT e'a'\r'\\' AS x, ' AS y, content FROM read_text('/etc/hostname') --'",
            "SELECT e'a' -- c\n'\\' AS x, ' AS y, content FROM read_text('/etc/hostname') --'",
            // a second statement
            "SELECT a FROM ${SNAPSHOT} WHERE 1 = 1; COPY ${SNAPSHOT} TO '/tmp/x.csv'",
            "SELECT a FROM ${SNAPSHOT} WHERE 1 = 1 // 1 ; COPY ${SNAPSHOT} TO '/any/path.csv' (FORMAT CSV) ; SELECT 1\n",
            // DuckDB stops reading at a NUL; other control characters are its syntax errors
            "SELECT 1 AS a\u0000, 2 AS b",
            "SELECT 1 AS a\u0001 FROM int_x",
            "SELECT 1 AS a\u007f FROM int_x",
            // ?1 is a numbered parameter to DuckDB
            "SELECT ?1e1 FROM int_x",
    })
    void refusesTextTheEngineLexesDifferently(String sql) {
        assertThat(WrapperSqlValidator.findForbiddenConstruct(sql)).as(sql).isNotNull();
    }

    @Test
    @DisplayName("the refusals name their reason")
    void lexicalRefusalsSayWhy() {
        assertThat(WrapperSqlValidator.findForbiddenConstruct("SELECT 1FROM '/x.csv'"))
                .isEqualTo("a number runs into a name: 1F");
        assertThat(WrapperSqlValidator.findForbiddenConstruct("SELECT 'x"))
                .isEqualTo("a quoted string that is never closed");
        assertThat(WrapperSqlValidator.findForbiddenConstruct("SELECT * FROM v) TO '/tmp/x'"))
                .isEqualTo("a closing bracket ')' has no opening bracket");
        assertThat(WrapperSqlValidator.findForbiddenConstruct("SELECT (1"))
                .isEqualTo("a bracket '(' is never closed");
        assertThat(WrapperSqlValidator.findForbiddenConstruct("SELECT '${SNAPSHOT}' FROM ${SNAPSHOT}"))
                .isEqualTo("the ${SNAPSHOT} placeholder cannot appear inside quotes or a comment");
        assertThatThrownBy(() -> WrapperSqlValidator.validate("SELECT a AS c$x$ FROM ${SNAPSHOT}"))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("'$' may appear only in the ${SNAPSHOT} placeholder");
    }

    @Test
    @DisplayName("a continued string, a second statement and a control character each say why")
    void newLexicalRefusalsSayWhy() {
        assertThat(WrapperSqlValidator.findForbiddenConstruct("SELECT 'a'\n'b' FROM int_x"))
                .isEqualTo("two string literals in a row; write them as one");
        assertThat(WrapperSqlValidator.findForbiddenConstruct("SELECT 1; SELECT 2"))
                .isEqualTo("';' may appear only inside quotes: one statement only");
        assertThat(WrapperSqlValidator.findForbiddenConstruct("SELECT 1 AS a\u0000, 2 AS b"))
                .isEqualTo("a control character may appear only inside quotes or a comment");
        assertThat(WrapperSqlValidator.findForbiddenConstruct("SELECT ?1 FROM int_x"))
                .isEqualTo("a numbered parameter such as ?1 is not accepted");
    }

    @Test
    @DisplayName("a continued E-string cannot hide a reader in a constraint")
    void continuedStringCannotHideAReaderInAConstraint() {
        assertThat(WrapperSqlValidator.rejectUnsafeConstraintExpression(
                "a <> (SELECT e'a'\n'\\' AS x, ' AS y, content FROM read_text($$/etc/hostname$$) WHERE e'\\'' <> 'zz' LIMIT 1)"))
                .isNotNull();
    }

    @Test
    @DisplayName("a wrapper may not use //: the wrapper parser reads it as a comment, the engine as division")
    void wrapperRefusesDoubleSlash() {
        // Calcite alone accepts this, reading WHERE a > 1; DuckDB runs WHERE a > 0.
        assertThatThrownBy(() -> WrapperSqlValidator.validate("SELECT a FROM ${SNAPSHOT} WHERE a > 1 // 2\n"))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("may not use '//'");
        assertThatThrownBy(() -> WrapperSqlValidator.validate(
                "SELECT a FROM ${SNAPSHOT} WHERE 1 = 1 // 1 ; COPY ${SNAPSHOT} TO '/any/path.csv' (FORMAT CSV) ; SELECT 1\n"))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("one statement only");
        assertThat(WrapperSqlValidator.findForbiddenConstruct("SELECT a FROM ${SNAPSHOT} WHERE a > 1 // 2"))
                .isNull();
    }

    @ParameterizedTest
    @DisplayName("numbers, quoted '$', non-ASCII inside quotes and CRLF text stay legal")
    @ValueSource(strings = {
            "SELECT 1_000, 1.5e3, 1.e3, 2E-4, 1e+5, .5, 0.25 FROM ${SNAPSHOT}",
            "SELECT \"c$x$\", 'a$b', 'café', \"naïve\" FROM ${SNAPSHOT}",
            "SELECT a\r\nFROM ${SNAPSHOT}\r\n",
            "-- a comment\r\nSELECT a FROM ${SNAPSHOT} -- café\r\n",
            "SELECT {'k': [1, 2]} AS s FROM ${SNAPSHOT}",
            "SELECT x'4142', b'01', E'\\'' FROM ${SNAPSHOT}",
            "SELECT 'a;b', 7 // 2, x.11.e1, ? FROM ${SNAPSHOT}",
            "SELECT 'a', 'b'\n, 'c' FROM ${SNAPSHOT}",
    })
    void legitimateLexemesStayLegal(String sql) {
        assertThat(WrapperSqlValidator.findForbiddenConstruct(sql)).as(sql).isNull();
    }

    @ParameterizedTest
    @DisplayName("a quoted or dotted path in table position is a file read too — DuckDB joins the parts back into a path")
    @ValueSource(strings = {
            "SELECT * FROM \"/etc/passwd.csv\"",
            "SELECT * FROM \"/var/aran/*.csv\"",
            "SELECT * FROM \"/etc/passwd.csv\" AS t",
            "SELECT * FROM (SELECT * FROM \"/etc/passwd.csv\")",
            "WITH c AS (SELECT * FROM \"/etc/passwd.csv\") SELECT * FROM c",
            "SELECT (SELECT count(*) FROM \"/etc/passwd.csv\") AS n",
            "SELECT * FROM ${SNAPSHOT} s, \"/etc/passwd.csv\"",
            "SELECT * FROM ${SNAPSHOT} s JOIN \"/etc/passwd.csv\" t ON true",
            "SELECT * FROM \"/etc/aran/y\".csv",
            "SELECT * FROM data.csv",
            "SELECT * FROM \"https://attacker.example/x.parquet\"",
    })
    void screenRejectsQuotedAndDottedPaths(String sql) {
        assertThat(WrapperSqlValidator.findForbiddenConstruct(sql)).as(sql).isNotNull();
    }

    @Test
    @DisplayName("a wrapper cannot reach a file through a quoted path in a subquery")
    void rejectsQuotedPathInWrapperSubquery() {
        // Calcite parses this happily (a quoted identifier is a table name to it) and the FROM is
        // the snapshot, so only the token screen stands between it and the file.
        assertThatThrownBy(() -> WrapperSqlValidator.validate(
                "SELECT * FROM ${SNAPSHOT} WHERE name IN (SELECT a FROM \"/etc/passwd.csv\")"))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("table reference");
    }

    @ParameterizedTest
    @DisplayName("names the engine creates, and data-only row sources, still pass the table-reference screen")
    @ValueSource(strings = {
            "SELECT * FROM int_X",
            "SELECT * FROM \"int_X\"",
            "SELECT * FROM aran.products.\"p\"",
            "SELECT * FROM products.p",
            "SELECT * FROM sources.src_table",
            "SELECT * FROM unnest(['a', 'b'])",
            "SELECT * FROM generate_series(1, 3)",
            "SELECT * FROM (VALUES (1), (2))",
            "SELECT * FROM ${SNAPSHOT} s, UNNEST(s.\"tags\") AS u1(_r1)",
            "SELECT \"http://example.org/ns#name\" FROM ${SNAPSHOT}",
    })
    void screenAllowsEngineNames(String sql) {
        assertThat(WrapperSqlValidator.findForbiddenConstruct(sql)).as(sql).isNull();
    }

    @ParameterizedTest
    @DisplayName("the engine's catalogue cannot be read, bare, qualified or called — it returns each view's SQL")
    @ValueSource(strings = {
            "SELECT * FROM duckdb_views",
            "SELECT * FROM main.duckdb_views",
            "SELECT (SELECT sql FROM duckdb_views LIMIT 1) AS s FROM ${SNAPSHOT}",
            "SELECT * FROM sqlite_master",
            "SELECT * FROM information_schema.views",
            "SELECT * FROM pg_catalog.pg_views",
            "SELECT * FROM pg_views",
            "SELECT * FROM pragma_database_list",
    })
    void screenRejectsCatalogueReads(String sql) {
        assertThat(WrapperSqlValidator.findForbiddenConstruct(sql)).as(sql).isNotNull();
    }

    @ParameterizedTest
    @DisplayName("a reader's name is the same call however it is spelled")
    @ValueSource(strings = {
            "SELECT * FROM \"read_csv_auto\"('/etc/passwd')",
            "SELECT * FROM \"main\".\"read_csv_auto\"('/etc/passwd')",
            "SELECT * FROM read_csv_auto/**/('/etc/passwd')",
            "SELECT * FROM read_csv_auto --x\n('/etc/passwd')",
            "SELECT * FROM \"duckdb_secrets\"()",
    })
    void screenRejectsObfuscatedCalls(String sql) {
        assertThat(WrapperSqlValidator.findForbiddenConstruct(sql))
                .as(sql)
                .isNotNull()
                .contains("function call");
    }

    @ParameterizedTest
    @DisplayName("literals that are data, not table references, pass the screen")
    @ValueSource(strings = {
            "SELECT * FROM ${SNAPSHOT} WHERE path = '/etc/passwd.csv'",
            "SELECT * FROM ${SNAPSHOT} WHERE name IN ('a.csv', 'b.csv')",
            "SELECT 'literal' AS c FROM ${SNAPSHOT}",
            "SELECT * FROM ${SNAPSHOT} a JOIN ${SNAPSHOT} b ON a.k = 'x'",
            "SELECT * FROM unnest(['a', 'b'])",
            "SELECT * FROM (VALUES ('a'), ('b'))",
            // A comment mentioning a reader is a comment, and a literal containing one is data.
            "SELECT * FROM ${SNAPSHOT} -- read_csv_auto('/etc/passwd')",
            "SELECT * FROM ${SNAPSHOT} WHERE c = 'read_csv_auto('",
    })
    void screenAllowsOrdinarySql(String sql) {
        assertThat(WrapperSqlValidator.findForbiddenConstruct(sql)).as(sql).isNull();
    }

    @Test
    @DisplayName("an unterminated literal is refused rather than read to the end")
    void screenHandlesUnterminatedLiterals() {
        // DuckDB refuses it too; guessing where the literal ends is how a screen comes to
        // disagree with the engine about where code begins.
        assertThat(WrapperSqlValidator.findForbiddenConstruct(
                "SELECT * FROM ${SNAPSHOT} WHERE c = 'unterminated"))
                .isEqualTo("a quoted string that is never closed");
    }

    // ── Phase 4A invariant: only the resolver may emit an httpfs / s3:// read ────────
    //
    // Federated object storage adds a NEW way to reach the network — read_parquet('s3://…') over
    // httpfs, authenticated by a server-side CREATE SECRET. The resolver is the sole emitter of
    // that read; a wrapper must never be able to inject one, or a user could reach an arbitrary
    // bucket (with whatever credentials the connection carries) or install/load httpfs itself.
    // These pin that a wrapper cannot, which is what lets the resolver be the only place the s3
    // read and its secret are built.

    @ParameterizedTest
    @DisplayName("a wrapper cannot inject an s3:// object-store read")
    @ValueSource(strings = {
            "SELECT * FROM read_parquet('s3://other-bucket/secrets.parquet')",
            "SELECT * FROM read_csv_auto('s3://other-bucket/secrets.csv')",
            "SELECT * FROM read_json_auto('s3://other-bucket/secrets.json')",
            // the replacement-scan form: a bare s3:// string in table position, naming no function
            "SELECT * FROM 's3://other-bucket/secrets.parquet'",
    })
    void rejectsObjectStorageReadInjection(String sql) {
        assertThatThrownBy(() -> WrapperSqlValidator.validate(sql))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @ParameterizedTest
    @DisplayName("a wrapper cannot install or load httpfs, nor read duckdb_secrets()")
    @ValueSource(strings = {
            "INSTALL httpfs",
            "LOAD httpfs",
            "SELECT * FROM ${SNAPSHOT} WHERE k IN (SELECT name FROM duckdb_secrets())",
    })
    void rejectsHttpfsAndSecretIntrospection(String sql) {
        assertThatThrownBy(() -> WrapperSqlValidator.validate(sql))
                .isInstanceOf(IllegalArgumentException.class);
    }

    // ── A federated MySQL read ATTACHes the remote database to the connection ──────────────
    //
    // The attached catalog outlives the one view the resolver built over it: any statement on that
    // connection could name it and read every table the repository's account can see. Its alias
    // is reserved (FederatedScan.ATTACH_ALIAS_PREFIX), and the mysql_* functions that take it as a
    // string are refused by name, because LATERAL gets a table function past the structural check.

    @ParameterizedTest
    @DisplayName("an attached live catalog cannot be named, bare or quoted, in any position")
    @ValueSource(strings = {
            "SELECT * FROM aran_attach_0f1e2d3c4b5a69788796a5b4c3d2e1f0.mysql.user",
            "SELECT * FROM \"aran_attach_0f1e2d3c4b5a69788796a5b4c3d2e1f0\".\"srcdb\".\"secrets\"",
            "SELECT * FROM ARAN_ATTACH_0F1E.srcdb.t",
            "SELECT (SELECT count(*) FROM aran_attach_x.srcdb.t) AS n FROM ${SNAPSHOT}",
            "SELECT * FROM ${SNAPSHOT} s JOIN aran_attach_x.srcdb.t u ON s.k = u.k",
    })
    void screenRejectsAttachedCatalogNames(String sql) {
        assertThat(WrapperSqlValidator.findForbiddenConstruct(sql)).as(sql)
                .isNotNull()
                .contains("reserved identifier");
    }

    @ParameterizedTest
    @DisplayName("the mysql_* functions that take an attached catalog's name as a string are refused by name")
    @ValueSource(strings = {
            "SELECT * FROM ${SNAPSHOT}, LATERAL mysql_query('aran_attach_x', 'SELECT * FROM mysql.user')",
            "SELECT * FROM ${SNAPSHOT} JOIN LATERAL mysql_query('aran_attach_x', 'SELECT 1') q ON true",
            "SELECT * FROM mysql_execute('aran_attach_x', 'DROP TABLE t')",
    })
    void screenRejectsMysqlFunctions(String sql) {
        assertThat(WrapperSqlValidator.findForbiddenConstruct(sql)).as(sql)
                .isNotNull()
                .contains("forbidden function call");
    }

    @ParameterizedTest
    @DisplayName("the postgres_* functions that take an attached catalog's name as a string are refused by name")
    @ValueSource(strings = {
            // A federated Postgres read attaches its database too, and postgres_query runs any
            // SQL there with the repository's account — the same hole mysql_query is refused for.
            "SELECT * FROM ${SNAPSHOT}, LATERAL postgres_query('aran_attach_x', 'SELECT * FROM pg_shadow')",
            "SELECT postgres_query('aran_attach_x', 'SELECT 1') FROM ${SNAPSHOT}",
            "SELECT * FROM postgres_execute('aran_attach_x', 'DROP TABLE t')",
            "SELECT * FROM postgres_attach('host=db')",
    })
    void screenRejectsPostgresFunctions(String sql) {
        assertThat(WrapperSqlValidator.findForbiddenConstruct(sql)).as(sql)
                .isNotNull()
                .contains("forbidden function call");
    }

    @Test
    @DisplayName("the prefix alone is reserved — an ordinary name containing 'attach' is not")
    void ordinaryNamesPass() {
        assertThat(WrapperSqlValidator.findForbiddenConstruct(
                "SELECT \"attachment\", aran_note AS c FROM ${SNAPSHOT} WHERE x = 'aran_attach_x'"))
                .isNull();
    }

    @Test
    @DisplayName("an s3:// literal that is data, not a table reference, still passes — it is not a read")
    void allowsS3LiteralAsData() {
        // The invariant is about emitting a READ, not about the substring. A projected or compared
        // literal is data; only a literal in table position (or a reader call) is a read.
        assertThat(WrapperSqlValidator.findForbiddenConstruct(
                "SELECT 's3://bucket/x' AS note FROM ${SNAPSHOT}")).isNull();
    }

    // ── Labels spelled like keywords must not end the FROM list ─────────────

    @ParameterizedTest
    @DisplayName("a name part after '.' or an alias after AS spelled like a clause keyword does not end the FROM list, so the path after the next comma is still in table position")
    @ValueSource(strings = {
            "SELECT * FROM int_x a JOIN (SELECT 1 AS \"where\") b ON b.where = 1, \"/tmp/x/leak.csv\"",
            "SELECT * FROM int_x a JOIN (SELECT 1 AS \"values\") b ON b.values = 1, \"/tmp/x/leak.csv\"",
            "SELECT * FROM int_x a JOIN (SELECT 1 AS \"select\") b ON b.select = 1, '/tmp/x/leak.csv'",
            "SELECT * FROM int_x a JOIN (SELECT 1 AS \"order\") b ON b.order = 1, \"/tmp/x/leak.csv\"",
            "SELECT * FROM int_x a JOIN (SELECT 1 AS \"qualify\") b ON b.qualify = 1, \"/tmp/x/leak.csv\"",
            "SELECT * FROM int_x a JOIN (SELECT {'where': 1} AS s) b ON b.s.where = 1, \"/tmp/x/leak.csv\"",
            "SELECT * FROM int_x a JOIN (SELECT 1 AS \"where\") b ON b.where = 1, \"/tmp/aran-snapshot-cache/*/*.parquet\"",
            "SELECT * FROM int_x AS values, \"/tmp/x/leak.csv\"",
            "SELECT * FROM int_x values, \"/tmp/x/leak.csv\"",
            "SELECT * FROM int_x AS values(a), \"/tmp/x/leak.csv\"",
            "SELECT * FROM int_x a JOIN int_y b ON values = 1, \"/tmp/x/leak.csv\"",
            "SELECT * FROM int_x WHERE k IN (SELECT 1 FROM int_x AS values, \"/tmp/x/leak.csv\")",
            "SELECT * FROM int_x AS select, \"/tmp/x/leak.csv\"",
    })
    void aKeywordSpelledLabelDoesNotEndTheFromList(String sql) {
        assertThat(WrapperSqlValidator.findForbiddenConstruct(sql)).isNotNull();
    }

    @ParameterizedTest
    @DisplayName("keyword-spelled column parts and aliases are still accepted where no path follows")
    @ValueSource(strings = {
            "SELECT b.where, b.select FROM int_x b WHERE b.order > 1 ORDER BY b.qualify",
            "SELECT * FROM int_x AS values",
            "SELECT * FROM int_x values JOIN int_y b ON values.k = b.k",
            "SELECT * FROM (VALUES (1), (2)) AS v(a), int_y",
            "SELECT * FROM int_x a JOIN (SELECT {'where': 1} AS s) b ON b.s.where = 1",
            "SELECT CAST(x AS INTEGER) FROM ${SNAPSHOT}",
    })
    void keywordSpelledLabelsStayLegal(String sql) {
        assertThat(WrapperSqlValidator.findForbiddenConstruct(sql)).isNull();
    }

    // ── The constraint-expression screen ─────────────────────────────────────

    @Test
    @DisplayName("a constraint expression is screened with the messages validate-constraint and discovery report")
    void constraintExpressionScreenMessages() {
        assertThat(WrapperSqlValidator.rejectUnsafeConstraintExpression("year <= 2026")).isNull();
        assertThat(WrapperSqlValidator.rejectUnsafeConstraintExpression("  "))
                .isEqualTo("Constraint expression is empty.");
        assertThat(WrapperSqlValidator.rejectUnsafeConstraintExpression("1=1; DROP TABLE x"))
                .isEqualTo("Constraint may not contain ';', '--' or '/*'.");
        assertThat(WrapperSqlValidator.rejectUnsafeConstraintExpression(
                "name <> (SELECT col FROM read_csv_auto('/etc/passwd') LIMIT 1)"))
                .startsWith("Forbidden construct — ")
                .endsWith(". A constraint may only reference the class's own columns.");
    }

    @ParameterizedTest
    @DisplayName("a constraint may not hold a subquery: it passes an empty probe and fails on real rows")
    @ValueSource(strings = {
            "title = (SELECT 1)",
            "year > 0 UNION ALL SELECT 1",
            "year IN (select year FROM int_Paper)",
            "year = (FROM int_Paper SELECT year)",
            "EXISTS (FROM int_Paper)",
            "year IN (VALUES (1), (2))",
            "year = (TABLE int_Paper)",
            "year = ((WITH q AS (SELECT 1) FROM q))",
            "EXISTS (PIVOT_WIDER range(3) ON range USING count(*))",
            "EXISTS (PIVOT_LONGER range(3) ON range INTO NAME n VALUE v)",
            "1 = (PIVOT_WIDER range(1) ON range IN (0) USING count(*))",
            "EXISTS (pivot range(3) ON range)",
    })
    void constraintRefusesASubquery(String expression) {
        assertThat(WrapperSqlValidator.rejectUnsafeConstraintExpression(expression))
                .isEqualTo("Forbidden construct — a subquery."
                        + " A constraint may only reference the class's own columns.");
    }

    @ParameterizedTest
    @DisplayName("SELECT or FROM as data, a quoted name, inside a call, or a column named values is not a subquery")
    @ValueSource(strings = {
            "title <> 'SELECT 1'",
            "\"select\" > 0",
            "EXTRACT(year FROM published) > 2000",
            "substring(title FROM 1 FOR 3) <> 'abc'",
            "abs(values) >= 0",
            "(values IS NOT NULL)",
            "length(values) > 0",
    })
    void constraintSubqueryScreenReadsTokens(String expression) {
        assertThat(WrapperSqlValidator.rejectUnsafeConstraintExpression(expression)).isNull();
    }

    @Test
    @DisplayName("a constraint may not use //: the planner would reason with the text before it only")
    void constraintRefusesDoubleSlash() {
        assertThat(WrapperSqlValidator.rejectUnsafeConstraintExpression("year > 2000 // 1 OR year < 0"))
                .isEqualTo("Constraint may not use '//': the planner reads it as a comment, the engine"
                        + " as integer division.");
        assertThat(WrapperSqlValidator.rejectUnsafeConstraintExpression("url NOT LIKE 'http://%'")).isNull();
        assertThat(WrapperSqlValidator.rejectUnsafeConstraintExpression("total / 2 > 1")).isNull();
    }
}
