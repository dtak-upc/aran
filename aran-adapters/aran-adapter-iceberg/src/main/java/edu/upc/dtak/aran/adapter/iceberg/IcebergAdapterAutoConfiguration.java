package edu.upc.dtak.aran.adapter.iceberg;

import edu.upc.dtak.aran.core.domain.IcebergCatalogClient;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean;
import org.springframework.context.annotation.Bean;

/**
 * Registers the Iceberg REST catalog client for the core's {@link IcebergCatalogClient} port —
 * self-registering auto-configuration, as the persistence adapter's is, so the application
 * receives the client without naming it. The application does reference this module by type,
 * but only for the produce side ({@code IcebergProductTable}).
 */
@AutoConfiguration
public class IcebergAdapterAutoConfiguration {

    @Bean
    @ConditionalOnMissingBean
    IcebergCatalogClient icebergCatalogClient() {
        return new HttpIcebergCatalogClient();
    }
}
