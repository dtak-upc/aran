package edu.upc.dtak.aran.core.domain;

import edu.upc.dtak.aran.core.util.DuckDbSession;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * What the engine itself does with the text {@link WrapperSqlValidator}'s tokenizer refuses. The
 * screen is only as good as its agreement with DuckDB's lexer, so each assumption it makes is
 * asserted against a real connection here: when an upgrade changes one, this fails rather than
 * the screen silently reading a string where the engine reads code. No extension is needed.
 */
class DuckDbLexingTest {

    /** The output column names of {@code sql}, as the engine labels them. */
    private static List<String> columns(String sql) throws SQLException {
        try (Connection c = DuckDbSession.open();
             Statement st = c.createStatement();
             ResultSet rs = st.executeQuery(sql)) {
            ResultSetMetaData md = rs.getMetaData();
            List<String> out = new ArrayList<>();
            for (int i = 1; i <= md.getColumnCount(); i++) {
                out.add(md.getColumnName(i));
            }
            return out;
        }
    }

    @Test
    @DisplayName("a '$' after a name's first character is part of the name: c$x$ is one identifier")
    void dollarContinuesAName() throws SQLException {
        assertThat(columns("SELECT 1 AS c$x$")).containsExactly("c$x$");
        assertThat(WrapperSqlValidator.findForbiddenConstruct("SELECT 1 AS c$x$")).isNotNull();
    }

    @Test
    @DisplayName("a carriage return ends a -- comment, so the text after it executes")
    void carriageReturnEndsALineComment() throws SQLException {
        assertThat(columns("SELECT 1 --\r, 2")).hasSize(2);
        // The screen must therefore see the second column too: here, a reader it refuses.
        assertThat(WrapperSqlValidator.findForbiddenConstruct(
                "SELECT 1 --\r, x FROM read_text('/etc/hostname')"))
                .contains("read_text");
    }

    @Test
    @DisplayName("a number ends where a letter starts: 1FROM is 1 FROM, 0x1F is 0 AS x1F")
    void aNumberEndsAtALetter() throws SQLException {
        assertThat(columns("SELECT 1FROM range(1)")).containsExactly("1");
        assertThat(columns("SELECT 0x1F")).containsExactly("x1F");
        assertThat(WrapperSqlValidator.findForbiddenConstruct("SELECT 1FROM range(1)"))
                .contains("number runs into a name");
    }

    @Test
    @DisplayName("a Unicode line separator is part of a name, so c<LS>e'…' is not an E-string")
    void lineSeparatorIsPartOfAName() throws SQLException {
        assertThat(columns("SELECT 1 AS c\u2028")).containsExactly("c\u2028");
        assertThatThrownBy(() -> columns("SELECT 1 AS c\u2028e'\\' , 2 --'"))
                .hasMessageContaining("syntax error");
        assertThat(WrapperSqlValidator.findForbiddenConstruct("SELECT 1 AS c\u2028")).isNotNull();
    }

    @Test
    @DisplayName("a no-break space is a space, though Java does not call it whitespace")
    void noBreakSpaceIsASpace() throws SQLException {
        assertThat(columns("SELECT 1 AS\u00a0x")).containsExactly("x");
        assertThat(WrapperSqlValidator.findForbiddenConstruct("SELECT 1 AS\u00a0x")).isNotNull();
    }

    @Test
    @DisplayName("'' does not escape a quote inside a bit-string literal")
    void bitStringEndsAtItsFirstQuote() {
        assertThatThrownBy(() -> columns("SELECT x'ab''cd'"))
                .hasMessageContaining("'cd'");
    }

    @Test
    @DisplayName("a newline continues a string literal, and a continued E-string keeps its escapes")
    void aNewlineContinuesAString() throws SQLException {
        // The screen would read e'a' and '\' as two literals and " AS y, 7 AS z --" as a string.
        assertThat(columns("SELECT e'a'\n'\\' AS x, ' AS y, 7 AS z --'")).containsExactly("y", "z");
        assertThat(WrapperSqlValidator.findForbiddenConstruct("SELECT e'a'\n'\\' AS x, ' AS y, 7 AS z --'"))
                .isNotNull();
    }

    @Test
    @DisplayName("the engine stops reading a statement at a NUL")
    void aNulEndsTheStatement() throws SQLException {
        assertThat(columns("SELECT 1 AS a\u0000, 2 AS b")).containsExactly("a");
        assertThat(WrapperSqlValidator.findForbiddenConstruct("SELECT 1 AS a\u0000, 2 AS b")).isNotNull();
    }

    @Test
    @DisplayName("// is integer division to the engine, not a comment")
    void doubleSlashIsDivision() throws SQLException {
        assertThat(columns("SELECT 7 // 2 AS q, 1 AS r")).containsExactly("q", "r");
    }
}
