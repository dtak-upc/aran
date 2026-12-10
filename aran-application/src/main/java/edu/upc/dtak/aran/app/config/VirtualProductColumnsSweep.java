package edu.upc.dtak.aran.app.config;

import edu.upc.dtak.aran.core.service.DataProductService;
import org.jspecify.annotations.NullMarked;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.stereotype.Component;

/**
 * Re-records the columns of VIRTUAL products that still carry pre-D8 names, once at startup
 * (UD3.B3). A virtual product re-plans at every read, so the upgrade that class-qualified a star's
 * columns ({@code Paper_title}, not {@code t0_title}) changed what its reads return the moment the
 * new version started, while the JDBC {@code products} tree lists the columns recorded at
 * definition until the next promote re-derives them. This closes that window; the work is in
 * {@link DataProductService#reRecordLegacyVirtualColumns()}.
 *
 * <p>Best effort by construction: a failure — the graph store not being up yet, an engine error —
 * is logged and leaves every product as it was, to be tried again at the next start. A start must
 * never fail over column metadata.
 */
@Component
@NullMarked
public class VirtualProductColumnsSweep implements ApplicationRunner {

    private static final Logger log = LoggerFactory.getLogger(VirtualProductColumnsSweep.class);

    private final DataProductService products;

    public VirtualProductColumnsSweep(DataProductService products) {
        this.products = products;
    }

    @Override
    public void run(ApplicationArguments args) {
        try {
            int recorded = products.reRecordLegacyVirtualColumns();
            if (recorded > 0) {
                log.info("Re-recorded the columns of {} VIRTUAL product(s) named before star columns were"
                        + " class-qualified", recorded);
            }
        } catch (Exception e) {
            log.warn("VIRTUAL product columns were not re-recorded at startup", e);
        }
    }
}
