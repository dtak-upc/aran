package edu.upc.dtak.aran.operators.bootstrapping;

import static org.assertj.core.api.Assertions.assertThatThrownBy;

import edu.upc.dtak.aran.core.domain.ObjectStorageRepository;
import edu.upc.dtak.aran.core.net.OutboundAddressGuard;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * A repository's endpoint may have been saved before it resolved, or resolve elsewhere now, so the
 * copy screens it again where it dials, as the relational and Iceberg extractors do.
 */
class DuckDbObjectStorageExtractorGuardTest {

    @Test
    @DisplayName("extract screens the endpoint before DuckDB dials it")
    void extractScreensTheEndpoint() {
        ObjectStorageRepository repository = new ObjectStorageRepository(UUID.randomUUID(),
                UUID.randomUUID(), UUID.randomUUID(), "lake", "", "S3",
                "http://169.254.169.254:9000", "bucket", "key", "secret", "us-east-1");
        DuckDbObjectStorageExtractor extractor =
                new DuckDbObjectStorageExtractor(new OutboundAddressGuard(false));

        assertThatThrownBy(() -> extractor.extract(repository, "people.parquet", "PARQUET", 1_000_000))
                .isInstanceOf(OutboundAddressGuard.BlockedHostException.class);
    }
}
