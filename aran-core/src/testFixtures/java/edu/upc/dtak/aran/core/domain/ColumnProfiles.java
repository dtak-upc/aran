package edu.upc.dtak.aran.core.domain;

import java.util.List;
import java.util.UUID;
import org.jspecify.annotations.Nullable;

/**
 * A {@link ColumnProfile} for a test, naming only the components the test is about.
 *
 * <p>The record has thirty-five components, runs of them sharing one type, so a positional call
 * with a value in the wrong slot still compiles; a test sets the few it means by name instead.
 * The rest start at fresh random ids, index 0, {@code VARCHAR}, zeros, {@code null}s,
 * {@code false}, empty lists, and a {@link ColumnProfile#SUBJECT_SNAPSHOT} subject with no class
 * IRI ({@code ColumnProfilesTest} pins them). A component no test varies has no setter.
 */
public final class ColumnProfiles {

    private UUID id = UUID.randomUUID();
    private UUID datasetId = UUID.randomUUID();
    private final String columnName;
    private int columnIndex;
    private String sourceType = "VARCHAR";

    private long cardinality;
    private @Nullable Double entropy;
    private double uniqueness;
    private double incompleteness;

    private double frequencyAvg;
    private long frequencyMin;
    private long frequencyMax;

    private int lenMaxWord;
    private int lenMinWord;
    private double lenAvgWord;

    private long numberWords;
    private int wordsCntMax;
    private int wordsCntMin;
    private double wordsCntAvg;

    private boolean isEmpty;
    private List<String> commonValues = List.of();

    private @Nullable String subject = ColumnProfile.SUBJECT_SNAPSHOT;
    private @Nullable String classIri;

    private List<String> valueHashSample = List.of();

    private ColumnProfiles(String columnName) {
        this.columnName = columnName;
    }

    public static ColumnProfiles column(String columnName) {
        return new ColumnProfiles(columnName);
    }

    public ColumnProfiles id(UUID id) {
        this.id = id;
        return this;
    }

    public ColumnProfiles datasetId(UUID datasetId) {
        this.datasetId = datasetId;
        return this;
    }

    public ColumnProfiles columnIndex(int columnIndex) {
        this.columnIndex = columnIndex;
        return this;
    }

    public ColumnProfiles sourceType(String sourceType) {
        this.sourceType = sourceType;
        return this;
    }

    public ColumnProfiles cardinality(long cardinality) {
        this.cardinality = cardinality;
        return this;
    }

    public ColumnProfiles entropy(@Nullable Double entropy) {
        this.entropy = entropy;
        return this;
    }

    public ColumnProfiles uniqueness(double uniqueness) {
        this.uniqueness = uniqueness;
        return this;
    }

    public ColumnProfiles incompleteness(double incompleteness) {
        this.incompleteness = incompleteness;
        return this;
    }

    public ColumnProfiles frequencyAvg(double frequencyAvg) {
        this.frequencyAvg = frequencyAvg;
        return this;
    }

    public ColumnProfiles frequencyMin(long frequencyMin) {
        this.frequencyMin = frequencyMin;
        return this;
    }

    public ColumnProfiles frequencyMax(long frequencyMax) {
        this.frequencyMax = frequencyMax;
        return this;
    }

    public ColumnProfiles lenMaxWord(int lenMaxWord) {
        this.lenMaxWord = lenMaxWord;
        return this;
    }

    public ColumnProfiles lenMinWord(int lenMinWord) {
        this.lenMinWord = lenMinWord;
        return this;
    }

    public ColumnProfiles lenAvgWord(double lenAvgWord) {
        this.lenAvgWord = lenAvgWord;
        return this;
    }

    public ColumnProfiles numberWords(long numberWords) {
        this.numberWords = numberWords;
        return this;
    }

    public ColumnProfiles wordsCntMax(int wordsCntMax) {
        this.wordsCntMax = wordsCntMax;
        return this;
    }

    public ColumnProfiles wordsCntMin(int wordsCntMin) {
        this.wordsCntMin = wordsCntMin;
        return this;
    }

    public ColumnProfiles wordsCntAvg(double wordsCntAvg) {
        this.wordsCntAvg = wordsCntAvg;
        return this;
    }

    public ColumnProfiles isEmpty(boolean isEmpty) {
        this.isEmpty = isEmpty;
        return this;
    }

    public ColumnProfiles commonValues(List<String> commonValues) {
        this.commonValues = commonValues;
        return this;
    }

    public ColumnProfiles valueHashSample(List<String> valueHashSample) {
        this.valueHashSample = valueHashSample;
        return this;
    }

    /** {@code null} resolves to {@code SNAPSHOT}, as the record's own constructor resolves it. */
    public ColumnProfiles subject(@Nullable String subject) {
        this.subject = subject;
        return this;
    }

    public ColumnProfiles classIri(@Nullable String classIri) {
        this.classIri = classIri;
        return this;
    }

    public ColumnProfiles harvested() {
        return subject(ColumnProfile.SUBJECT_HARVESTED);
    }

    public ColumnProfiles wrapperOutput(String classIri) {
        return subject(ColumnProfile.SUBJECT_WRAPPER_OUTPUT).classIri(classIri);
    }

    public ColumnProfiles federatedLive(String classIri) {
        return subject(ColumnProfile.SUBJECT_FEDERATED_LIVE).classIri(classIri);
    }

    public ColumnProfile build() {
        return new ColumnProfile(
                id, datasetId, columnName, columnIndex, sourceType,
                cardinality, entropy, uniqueness, incompleteness,
                frequencyAvg, frequencyMin, frequencyMax, 0.0, 0.0,
                0.0, 0.0, 0.0, 0.0,
                lenMaxWord, lenMinWord, lenAvgWord,
                numberWords, wordsCntMax, wordsCntMin, wordsCntAvg, 0.0,
                null, null,
                isEmpty, false,
                commonValues, List.of(),
                subject, classIri,
                valueHashSample);
    }
}
