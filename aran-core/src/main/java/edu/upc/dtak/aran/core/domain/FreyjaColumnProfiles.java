package edu.upc.dtak.aran.core.domain;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

/**
 * freyja's column-profile JSON, read and written in one place. Two endpoints speak it: the
 * profiling operator reads it from {@code /operators/profile}'s {@code columns}, and the
 * join-discovery operator writes it as {@code /operators/distance}'s {@code query} and
 * {@code candidates}. The two operators may not depend on each other, so the shape lives here
 * rather than in either. The other side of the contract is freyja's own models
 * ({@code freyja/models/schemas.py}, with the metric names from {@code freyja/profiling/metrics.py}):
 * a key renamed here alone breaks across the process boundary, not at compile time.
 */
@NullMarked
public final class FreyjaColumnProfiles {

    private FreyjaColumnProfiles() {}

    /** A profile as freyja's distance scorer reads one: booleans as 1/0, as freyja emits them. */
    public static Map<String, Object> toWire(ColumnProfile cp) {
        Map<String, Object> metrics = new HashMap<>();
        metrics.put("cardinality", cp.cardinality());
        metrics.put("entropy", cp.entropy());
        metrics.put("uniqueness", cp.uniqueness());
        metrics.put("incompleteness", cp.incompleteness());
        metrics.put("frequency_avg", cp.frequencyAvg());
        metrics.put("frequency_min", cp.frequencyMin());
        metrics.put("frequency_max", cp.frequencyMax());
        metrics.put("frequency_sd", cp.frequencySd());
        metrics.put("frequency_iqr", cp.frequencyIqr());
        metrics.put("val_pct_min", cp.valPctMin());
        metrics.put("val_pct_max", cp.valPctMax());
        metrics.put("val_pct_std", cp.valPctStd());
        metrics.put("constancy", cp.constancy());
        metrics.put("len_max_word", cp.lenMaxWord());
        metrics.put("len_min_word", cp.lenMinWord());
        metrics.put("len_avg_word", cp.lenAvgWord());
        metrics.put("number_words", cp.numberWords());
        metrics.put("words_cnt_max", cp.wordsCntMax());
        metrics.put("words_cnt_min", cp.wordsCntMin());
        metrics.put("words_cnt_avg", cp.wordsCntAvg());
        metrics.put("words_cnt_sd", cp.wordsCntSd());
        metrics.put("first_word", cp.firstWord());
        metrics.put("last_word", cp.lastWord());
        metrics.put("is_empty", cp.isEmpty() ? 1 : 0);
        metrics.put("is_binary", cp.isBinary() ? 1 : 0);
        metrics.put("freq_word_containment", cp.commonValues());
        metrics.put("freq_word_soundex_containment", cp.commonValuesSoundex());
        // What the 'exact' score estimates value overlap from: freq_word_containment is chosen by
        // frequency, so it is no sample of the value set (freyja/profiling/value_sketch.py).
        metrics.put("value_hash_sample", cp.valueHashSample());

        Map<String, Object> root = new HashMap<>();
        root.put("column_name", cp.columnName());
        root.put("column_index", cp.columnIndex());
        root.put("source_type", cp.sourceType());
        root.put("metrics", metrics);
        return root;
    }

    /**
     * One element of a profiling response's {@code columns}, as a new profile of {@code datasetId}
     * under {@code subject}/{@code classIri}; {@code null} when the column carries no
     * {@code metrics}. A metric the column lacks reads as 0, so a column freyja reported as failed
     * must be skipped before it gets here, or its missing distribution persists as real-looking
     * zeros.
     */
    public static @Nullable ColumnProfile fromWire(JsonNode column, UUID datasetId, String subject,
                                                   @Nullable String classIri) {
        String columnName = column.get("column_name").asText();
        int columnIndex = column.get("column_index").asInt();
        String sourceType = column.get("source_type").asText();
        JsonNode m = column.get("metrics");
        if (m == null) {
            return null;
        }
        return new ColumnProfile(
                UUID.randomUUID(),
                datasetId,
                columnName,
                columnIndex,
                sourceType,
                m.path("cardinality").asLong(0),
                m.hasNonNull("entropy") ? m.get("entropy").asDouble() : null,
                m.path("uniqueness").asDouble(0.0),
                m.path("incompleteness").asDouble(0.0),
                m.path("frequency_avg").asDouble(0.0),
                m.path("frequency_min").asLong(0),
                m.path("frequency_max").asLong(0),
                m.path("frequency_sd").asDouble(0.0),
                m.path("frequency_iqr").asDouble(0.0),
                m.path("val_pct_min").asDouble(0.0),
                m.path("val_pct_max").asDouble(0.0),
                m.path("val_pct_std").asDouble(0.0),
                m.path("constancy").asDouble(0.0),
                m.path("len_max_word").asInt(0),
                m.path("len_min_word").asInt(0),
                m.path("len_avg_word").asDouble(0.0),
                m.path("number_words").asLong(0),
                m.path("words_cnt_max").asInt(0),
                m.path("words_cnt_min").asInt(0),
                m.path("words_cnt_avg").asDouble(0.0),
                m.path("words_cnt_sd").asDouble(0.0),
                m.hasNonNull("first_word") ? m.get("first_word").asText() : null,
                m.hasNonNull("last_word") ? m.get("last_word").asText() : null,
                m.path("is_empty").asInt(0) == 1,
                m.path("is_binary").asInt(0) == 1,
                textList(m.get("freq_word_containment")),
                textList(m.get("freq_word_soundex_containment")),
                subject,
                classIri,
                textList(m.get("value_hash_sample")));
    }

    private static List<String> textList(@Nullable JsonNode node) {
        List<String> values = new ArrayList<>();
        if (node != null && node.isArray()) {
            for (JsonNode v : node) {
                values.add(v.asText());
            }
        }
        return values;
    }
}
