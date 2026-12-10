package edu.upc.dtak.aran.app.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("WorksheetController — If-Match names one version, as the ETag gave it")
class WorksheetIfMatchTest {

    @Test
    @DisplayName("reads the ETag's own form, and the weak and bare forms a client may send for it")
    void readsTheVersion() {
        assertThat(WorksheetController.version("\"3\"")).isEqualTo(3);
        assertThat(WorksheetController.version("W/\"3\"")).isEqualTo(3);
        assertThat(WorksheetController.version(" 12 ")).isEqualTo(12);
        assertThat(WorksheetController.etag(7)).isEqualTo("\"7\"");
    }

    @Test
    @DisplayName("refuses * and anything that is not a version — a save must say which version it edited")
    void refusesTheRest() {
        for (String bad : new String[] {"*", "\"abc\"", "\"0\"", "-1", "\"\""}) {
            assertThatThrownBy(() -> WorksheetController.version(bad))
                    .as(bad).isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("If-Match must name the worksheet version");
        }
    }
}
