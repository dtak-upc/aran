package edu.upc.dtak.aran.core.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.UUID;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("Dataset.withProfileGeneration — one generation replaced, every other kept")
class DatasetProfileGenerationTest {

    private static final UUID DATASET = UUID.randomUUID();

    private static ColumnProfile profile(String column, String subject, @Nullable String classIri) {
        return ColumnProfiles.column(column).datasetId(DATASET)
                .cardinality(1L).uniqueness(1.0)
                .subject(subject).classIri(classIri).build();
    }

    private static Dataset dataset(List<ColumnProfile> columns) {
        return new Dataset(DATASET, UUID.randomUUID(), "acm", "", "snap", columns, "{}",
                DatasetStatus.READY, "ACM papers");
    }

    @Test
    @DisplayName("a re-profile replaces its own generation and keeps the others")
    void replacesOnlyItsOwnGeneration() {
        ColumnProfile snapshot = profile("a", ColumnProfile.SUBJECT_SNAPSHOT, null);
        ColumnProfile oldPaper = profile("a", "WRAPPER_OUTPUT", "urn:Paper");
        ColumnProfile author = profile("a", "WRAPPER_OUTPUT", "urn:Author");
        ColumnProfile harvested = profile("a", ColumnProfile.SUBJECT_HARVESTED, null);
        ColumnProfile newPaper = profile("b", "WRAPPER_OUTPUT", "urn:Paper");

        Dataset updated = dataset(List.of(snapshot, oldPaper, author, harvested))
                .withProfileGeneration("WRAPPER_OUTPUT", "urn:Paper", List.of(newPaper));

        assertThat(updated.columns()).containsExactly(snapshot, author, harvested, newPaper);
    }

    @Test
    @DisplayName("(HARVESTED, null) is the whole harvested generation, since a harvest names no class")
    void harvestedGeneration() {
        ColumnProfile snapshot = profile("a", ColumnProfile.SUBJECT_SNAPSHOT, null);
        ColumnProfile oldHarvested = profile("a", ColumnProfile.SUBJECT_HARVESTED, null);
        ColumnProfile freshHarvested = profile("a", ColumnProfile.SUBJECT_HARVESTED, null);

        Dataset updated = dataset(List.of(oldHarvested, snapshot))
                .withProfileGeneration(ColumnProfile.SUBJECT_HARVESTED, null, List.of(freshHarvested));

        assertThat(updated.columns()).containsExactly(snapshot, freshHarvested);
    }

    @Test
    @DisplayName("the copy keeps every other component and carries no label")
    void keepsTheRestWithoutTheLabel() {
        Dataset original = dataset(List.of());

        Dataset updated = original.withProfileGeneration(ColumnProfile.SUBJECT_SNAPSHOT, null, List.of());

        assertThat(updated.id()).isEqualTo(original.id());
        assertThat(updated.repositoryId()).isEqualTo(original.repositoryId());
        assertThat(updated.snapshotId()).isEqualTo("snap");
        assertThat(updated.graphJson()).isEqualTo("{}");
        assertThat(updated.bootstrapStatus()).isEqualTo(DatasetStatus.READY);
        assertThat(updated.displayLabel()).isNull();
    }
}
