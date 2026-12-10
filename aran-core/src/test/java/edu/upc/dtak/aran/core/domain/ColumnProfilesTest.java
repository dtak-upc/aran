package edu.upc.dtak.aran.core.domain;

import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class ColumnProfilesTest {

    private static final UUID ID = UUID.randomUUID();
    private static final UUID DATASET_ID = UUID.randomUUID();

    @Test
    @DisplayName("a profile naming only its column equals the canonical constructor padded with zeros, nulls, false, empty lists and a SNAPSHOT subject")
    void defaultsEqualThePadding() {
        ColumnProfile built = ColumnProfiles.column("c").id(ID).datasetId(DATASET_ID).build();

        assertThat(built).isEqualTo(new ColumnProfile(
                ID, DATASET_ID, "c", 0, "VARCHAR",
                0L, null, 0.0, 0.0,
                0.0, 0L, 0L, 0.0, 0.0,
                0.0, 0.0, 0.0, 0.0,
                0, 0, 0.0,
                0L, 0, 0, 0.0, 0.0,
                null, null,
                false, false,
                List.of(), List.of(),
                ColumnProfile.SUBJECT_SNAPSHOT, null,
                List.of()));
    }

    @Test
    @DisplayName("the subject shorthands set exactly the record's subject constants, with a class IRI only where the subject has one")
    void subjectShorthands() {
        ColumnProfile harvested = ColumnProfiles.column("c").harvested().build();
        ColumnProfile wrapperOutput = ColumnProfiles.column("c").wrapperOutput("http://ex/A").build();
        ColumnProfile federatedLive = ColumnProfiles.column("c").federatedLive("http://ex/A").build();

        assertThat(harvested.subject()).isEqualTo(ColumnProfile.SUBJECT_HARVESTED);
        assertThat(harvested.classIri()).isNull();
        assertThat(wrapperOutput.subject()).isEqualTo(ColumnProfile.SUBJECT_WRAPPER_OUTPUT);
        assertThat(wrapperOutput.classIri()).isEqualTo("http://ex/A");
        assertThat(federatedLive.subject()).isEqualTo(ColumnProfile.SUBJECT_FEDERATED_LIVE);
        assertThat(federatedLive.classIri()).isEqualTo("http://ex/A");
    }
}
