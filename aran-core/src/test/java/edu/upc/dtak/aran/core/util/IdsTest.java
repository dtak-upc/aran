package edu.upc.dtak.aran.core.util;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("Ids.parseOrNull — a UUID, or null for anything that is not one")
class IdsTest {

    private static final UUID ID = UUID.fromString("123e4567-e89b-12d3-a456-426614174000");

    @Test
    @DisplayName("a UUID's text parses to that UUID")
    void parses() {
        assertThat(Ids.parseOrNull(ID.toString())).isEqualTo(ID);
    }

    @Test
    @DisplayName("null, blank and garbage name nothing")
    void notAnId() {
        assertThat(Ids.parseOrNull(null)).isNull();
        assertThat(Ids.parseOrNull("")).isNull();
        assertThat(Ids.parseOrNull("   ")).isNull();
        assertThat(Ids.parseOrNull("not-a-uuid")).isNull();
    }

    @Test
    @DisplayName("whitespace around an id is not trimmed away: that text is not an id")
    void notTrimmed() {
        assertThat(Ids.parseOrNull(" " + ID + " ")).isNull();
    }
}
