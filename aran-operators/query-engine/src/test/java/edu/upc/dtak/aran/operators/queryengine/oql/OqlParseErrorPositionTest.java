package edu.upc.dtak.aran.operators.queryengine.oql;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowableOfType;

/**
 * W-B2: every parse error a person can locate carries the character offset it points at, as a
 * field — so a client moves the caret there instead of scraping "at position n" out of the text.
 *
 * <p>The messages are pinned byte-for-byte alongside: the docs' error table and the v34 e2e spec
 * quote them, so the structured detail is an addition next to the text, never a rewrite of it.
 */
class OqlParseErrorPositionTest {

    private static OqlParser.OqlParseException parseError(String oql) {
        return catchThrowableOfType(OqlParser.OqlParseException.class, () -> OqlParser.parse(oql));
    }

    @ParameterizedTest(name = "{0}")
    @DisplayName("W-B2: a parse error carries the offset its message names, and the message is unchanged")
    @CsvSource(delimiter = '|', quoteCharacter = '"', textBlock = """
            # oql                                                 | position | message
            "SELECT IPaper.title FROM"                           | 24       | "Expected a class name at position 24, got the end of the query"
            "SELECT IPaper.title WHERE IPaper.year = "           | 40       | "Expected literal at position 40, got ''"
            "SELECT IPaper.title WHERE IPaper.year = NULL"       | 38       | "'= NULL' at position 38 is never true — a comparison with NULL is unknown for every row; write IS NULL instead."
            "SELECT IPaper.title WHERE IPaper.venue = 'VLDB"     | 41       | "Unterminated string at position 41"
            "SELECT IPaper.title # x"                            | 20       | "Unexpected character '#' at position 20"
            "SELECT IPaper.title WHERE IPaper.year => 3"         | 38       | "Unknown operator '=>' at position 38"
            "SELECT IPaper.title WHERE IPaper.venue IS 3"        | 42       | "Expected NULL after IS at position 42"
            "SELCT IPaper.title"                                 | 0        | "Expected 'SELECT' at position 0, got 'SELCT'"
            "SELECT FROM IPaper"                                 | 7        | "Expected a projection at position 7, got 'FROM': the SELECT list is empty or ends in a comma"
            "SELECT IPaper.title LIMIT 10 10"                    | 29       | "Expected the end of the query at position 29, got '10'"
            """)
    void positionMatchesTheMessage(String oql, int position, String message) {
        OqlParser.OqlParseException e = parseError(oql);

        assertThat(e).isNotNull();
        assertThat(e.getMessage()).isEqualTo(message);
        assertThat(e.position()).isEqualTo(position);
    }

    @Test
    @DisplayName("W-B2: an error whose message names no position still locates the token it is about")
    void positionWithoutAPositionInTheMessage() {
        OqlParser.OqlParseException groupBy = parseError("SELECT IPaper.venue GROUP IPaper.venue");
        assertThat(groupBy.getMessage()).isEqualTo("Expected BY after GROUP");
        assertThat(groupBy.position()).isEqualTo(26);

        OqlParser.OqlParseException orderBy = parseError("SELECT IPaper.venue ORDER IPaper.venue");
        assertThat(orderBy.getMessage()).isEqualTo("Expected BY after ORDER");
        assertThat(orderBy.position()).isEqualTo(26);

        OqlParser.OqlParseException sumStar = parseError("SELECT SUM(*) FROM IPaper");
        assertThat(sumStar.getMessage()).isEqualTo("Only COUNT(*) is allowed; SUM(*) is not valid");
        assertThat(sumStar.position()).isEqualTo(7);

        OqlParser.OqlParseException havingSumStar = parseError(
                "SELECT IPaper.venue, COUNT(*) FROM IPaper GROUP BY IPaper.venue HAVING SUM(*) > 2");
        assertThat(havingSumStar.getMessage()).isEqualTo("Only COUNT(*) is allowed; SUM(*) is not valid");
        assertThat(havingSumStar.position()).isEqualTo(71);

        OqlParser.OqlParseException limit = parseError("SELECT IPaper.title LIMIT 1.5");
        assertThat(limit.getMessage()).isEqualTo("LIMIT must be an integer, got '1.5'");
        assertThat(limit.position()).isEqualTo(26);
    }

    @Test
    @DisplayName("W-B2: a quoted identifier left open or empty points at its opening quote")
    void quotedIdentifierErrorsPointAtTheOpeningQuote() {
        OqlParser.OqlParseException open = parseError("SELECT IPaper.\"title");
        assertThat(open.getMessage()).isEqualTo("Unterminated quoted identifier at position 14");
        assertThat(open.position()).isEqualTo(14);

        OqlParser.OqlParseException empty = parseError("SELECT IPaper.\"\"");
        assertThat(empty.getMessage()).isEqualTo("Empty quoted identifier at position 14");
        assertThat(empty.position()).isEqualTo(14);
    }

    @Test
    @DisplayName("W-B2: an empty query has nothing to point at — its position is absent, not zero")
    void emptyQueryHasNoPosition() {
        OqlParser.OqlParseException e = parseError("   ");

        assertThat(e.getMessage()).isEqualTo("OQL query is empty.");
        assertThat(e.position()).isNull();
    }

    @Test
    @DisplayName("A parse error carries what the grammar wanted, the token it got, the tokens around it and the clause")
    void refusalCarriesTheTokensAroundIt() {
        OqlParser.Refusal like = parseError("SELECT IPaper.title FROM IPaper WHERE IPaper.title LIKE 'a%'").refusal();

        assertThat(like).isNotNull();
        assertThat(like.expected()).isEqualTo(OqlParser.Expected.OPERATOR);
        assertThat(like.found()).isEqualTo(new OqlParser.Tok(OqlParser.TokenKind.WORD, "LIKE"));
        assertThat(like.previous()).isEqualTo(new OqlParser.Tok(OqlParser.TokenKind.WORD, "title"));
        assertThat(like.back(3)).isEqualTo(new OqlParser.Tok(OqlParser.TokenKind.WORD, "IPaper"));
        assertThat(like.ahead(1)).isEqualTo(new OqlParser.Tok(OqlParser.TokenKind.STRING, "'a%'"));
        assertThat(like.ahead(2).kind()).isEqualTo(OqlParser.TokenKind.END);
        assertThat(like.ahead(9).kind()).isEqualTo(OqlParser.TokenKind.END);
        assertThat(like.clause()).isEqualTo(OqlParser.Clause.WHERE);
        assertThat(like.before()).hasSize(10);

        OqlParser.Refusal end = parseError("SELECT IPaper.title FROM").refusal();
        assertThat(end.expected()).isEqualTo(OqlParser.Expected.CLASS_NAME);
        assertThat(end.found().kind()).isEqualTo(OqlParser.TokenKind.END);
        assertThat(end.after()).isEmpty();
        assertThat(end.clause()).isEqualTo(OqlParser.Clause.FROM);

        OqlParser.Refusal lexer = parseError("SELECT IPaper.year + 1").refusal();
        assertThat(lexer.expected()).isEqualTo(OqlParser.Expected.KNOWN_CHARACTER);
        assertThat(lexer.found()).isEqualTo(new OqlParser.Tok(OqlParser.TokenKind.CHARACTER, "+"));
        assertThat(lexer.previous()).isEqualTo(new OqlParser.Tok(OqlParser.TokenKind.WORD, "year"));
        assertThat(lexer.clause()).isNull();

        OqlParser.Refusal op = parseError("SELECT IPaper.title WHERE IPaper.year == 3").refusal();
        assertThat(op.expected()).isEqualTo(OqlParser.Expected.KNOWN_OPERATOR);
        assertThat(op.found()).isEqualTo(new OqlParser.Tok(OqlParser.TokenKind.OPERATOR, "=="));

        assertThat(parseError("   ").refusal()).isNull();
    }
}
