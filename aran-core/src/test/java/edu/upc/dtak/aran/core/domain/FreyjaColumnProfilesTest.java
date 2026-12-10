package edu.upc.dtak.aran.core.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

@DisplayName("FreyjaColumnProfiles — the column-profile JSON shared with freyja")
class FreyjaColumnProfilesTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final UUID DATASET = UUID.fromString("3fa85f64-5717-4562-b3fc-2c963f66afa6");

    /** Every component set to a value its default would not produce. */
    private static ColumnProfile populated() {
        return new ColumnProfile(UUID.randomUUID(), DATASET, "author_id", 3, "INTEGER",
                42L, 1.5, 0.75, 0.125,
                2.5, 1L, 9L, 0.5, 1.25,
                0.1, 0.9, 0.2, 0.3,
                12, 2, 6.5,
                40L, 4, 1, 2.5, 0.75,
                "alpha", "omega",
                true, false,
                List.of("1", "10"), List.of("A000"),
                ColumnProfile.SUBJECT_SNAPSHOT, null,
                List.of("00411460f7c92d21"));
    }

    @Test
    @DisplayName("the keys on the wire are exactly the ones freyja's models name")
    @SuppressWarnings("unchecked")
    void keySet() {
        Map<String, Object> wire = FreyjaColumnProfiles.toWire(populated());

        assertThat(wire).containsOnlyKeys("column_name", "column_index", "source_type", "metrics");
        assertThat((Map<String, Object>) wire.get("metrics")).containsOnlyKeys(
                "cardinality", "entropy", "uniqueness", "incompleteness",
                "frequency_avg", "frequency_min", "frequency_max", "frequency_sd", "frequency_iqr",
                "val_pct_min", "val_pct_max", "val_pct_std", "constancy",
                "len_max_word", "len_min_word", "len_avg_word",
                "number_words", "words_cnt_max", "words_cnt_min", "words_cnt_avg", "words_cnt_sd",
                "first_word", "last_word", "is_empty", "is_binary",
                "freq_word_containment", "freq_word_soundex_containment", "value_hash_sample");
    }

    @Test
    @DisplayName("what toWire writes, fromWire reads back unchanged, booleans as 1/0 included")
    void roundTrip() {
        Map<String, Object> wire = FreyjaColumnProfiles.toWire(populated());

        ColumnProfile read = FreyjaColumnProfiles.fromWire(MAPPER.valueToTree(wire), DATASET,
                "WRAPPER_OUTPUT", "urn:class");

        assertThat(read).isNotNull();
        assertThat(FreyjaColumnProfiles.toWire(read)).isEqualTo(wire);
        assertThat(read.datasetId()).isEqualTo(DATASET);
        assertThat(read.subject()).isEqualTo("WRAPPER_OUTPUT");
        assertThat(read.classIri()).isEqualTo("urn:class");
    }

    @Test
    @DisplayName("a column without metrics is no profile")
    void noMetrics() throws Exception {
        JsonNode column = MAPPER.readTree("""
                {"column_name":"a","column_index":0,"source_type":"VARCHAR"}""");

        assertThat(FreyjaColumnProfiles.fromWire(column, DATASET, ColumnProfile.SUBJECT_SNAPSHOT, null))
                .isNull();
    }

    @Test
    @DisplayName("a metric freyja left out reads as 0; entropy and the words read as absent")
    void absentMetrics() throws Exception {
        JsonNode column = MAPPER.readTree("""
                {"column_name":"a","column_index":0,"source_type":"VARCHAR","metrics":{}}""");

        ColumnProfile read = FreyjaColumnProfiles.fromWire(column, DATASET,
                ColumnProfile.SUBJECT_SNAPSHOT, null);

        assertThat(read).isNotNull();
        assertThat(read.cardinality()).isZero();
        assertThat(read.uniqueness()).isZero();
        assertThat(read.entropy()).isNull();
        assertThat(read.firstWord()).isNull();
        assertThat(read.lastWord()).isNull();
        assertThat(read.isEmpty()).isFalse();
        assertThat(read.commonValues()).isEmpty();
        assertThat(read.valueHashSample()).isEmpty();
    }
}
