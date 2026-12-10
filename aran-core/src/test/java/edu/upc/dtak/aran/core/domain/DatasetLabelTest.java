package edu.upc.dtak.aran.core.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/** UI-OD8: the display label over the immutable identifier, and the one rule for which a screen shows. */
@DisplayName("Dataset — display label over the identifier (UI-OD8)")
class DatasetLabelTest {

    private static Dataset withLabel(String label) {
        return new Dataset(UUID.randomUUID(), UUID.randomUUID(), "acm", "", null, List.of(), null, null, label);
    }

    @Test
    @DisplayName("a dataset with no label shows its identifier")
    void noLabelShowsTheIdentifier() {
        assertThat(withLabel(null).shownName()).isEqualTo("acm");
    }

    @Test
    @DisplayName("a label is trimmed and shown instead of the identifier")
    void aLabelIsShown() {
        Dataset d = withLabel("  ACM papers  ");
        assertThat(d.displayLabel()).isEqualTo("ACM papers");
        assertThat(d.shownName()).isEqualTo("ACM papers");
        assertThat(d.name()).isEqualTo("acm");
    }

    @Test
    @DisplayName("a blank label is no label — it cannot hide the identifier behind spaces")
    void aBlankLabelIsNone() {
        assertThat(withLabel("   ").displayLabel()).isNull();
        assertThat(withLabel("   ").shownName()).isEqualTo("acm");
    }

    @Test
    @DisplayName("a label longer than the column (200) is refused, naming the limit")
    void anOverlongLabelIsRefused() {
        assertThatThrownBy(() -> withLabel("a".repeat(Dataset.MAX_DISPLAY_LABEL + 1)))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("200");
        assertThat(withLabel("a".repeat(Dataset.MAX_DISPLAY_LABEL)).displayLabel()).hasSize(200);
    }

    @Test
    @DisplayName("the eight-component copy constructor carries no label (save keeps the stored one)")
    void theCopyConstructorCarriesNoLabel() {
        Dataset copy = new Dataset(UUID.randomUUID(), UUID.randomUUID(), "acm", "", "snap", List.of(), null,
                DatasetStatus.READY);
        assertThat(copy.displayLabel()).isNull();
    }
}
