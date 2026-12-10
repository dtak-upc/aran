package edu.upc.dtak.aran.app.web.dto;

import static org.assertj.core.api.Assertions.assertThat;

import edu.upc.dtak.aran.app.web.dto.ProductDtos.DataProductDto;
import edu.upc.dtak.aran.core.domain.BuildProvenance;
import edu.upc.dtak.aran.core.domain.DataProduct;
import edu.upc.dtak.aran.core.domain.ProductTable;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * How the product DTO words a build's provenance (UD2.B2): three states the page has to tell apart
 * — an account, "built before builds recorded this" (no account, not flagged), and "the build ran
 * but could not record it" (no account, flagged).
 */
@DisplayName("DataProductDto — a build's provenance: recorded, never recorded, or could not be")
class DataProductBuildProvenanceDtoTest {

    private static DataProductDto dto(String provenance) {
        DataProduct built = DataProduct.draft(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), "p", "",
                        "SELECT P.a FROM P", UUID.randomUUID(), null, Instant.now())
                .materialized("snap-1", 3L, null, Instant.now(), UUID.randomUUID(), provenance);
        return DataProductDto.from(built, new ProductTable("p", built, List.of()), null,
                ProductDtos.OriginNames.NONE, null);
    }

    @Test
    @DisplayName("a recorded account is served as the account and the product is not flagged")
    void aRecordedAccount() {
        DataProductDto d = dto(new BuildProvenance(null, List.of(BuildProvenance.Leaf.unknown("d1"))).toJson());

        assertThat(d.build()).isNotNull();
        assertThat(d.build().leaves()).hasSize(1);
        assertThat(d.buildProvenanceUnavailable()).isFalse();
    }

    @Test
    @DisplayName("a product with no stored account — built before builds kept one — has none and is not flagged")
    void neverRecorded() {
        DataProductDto d = dto(null);

        assertThat(d.build()).isNull();
        assertThat(d.buildProvenanceUnavailable()).isFalse();
    }

    @Test
    @DisplayName("a build that could not record what it read has no account — not an empty one — and says so")
    void couldNotBeRecorded() {
        DataProductDto d = dto(BuildProvenance.unavailableDocument("the lookup failed"));

        assertThat(d.build()).as("an empty account would claim the build read nothing").isNull();
        assertThat(d.buildProvenanceUnavailable()).isTrue();
    }
}
