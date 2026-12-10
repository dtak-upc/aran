package edu.upc.dtak.aran.app.config;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import edu.upc.dtak.aran.core.service.DataProductService;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.boot.DefaultApplicationArguments;

@DisplayName("VirtualProductColumnsSweep — a start never fails over column metadata (UD3.B3)")
class VirtualProductColumnsSweepTest {

    private final DataProductService products = mock(DataProductService.class);
    private final VirtualProductColumnsSweep sweep = new VirtualProductColumnsSweep(products);

    @Test
    @DisplayName("it runs the re-record once at startup")
    void runsTheReRecord() {
        when(products.reRecordLegacyVirtualColumns()).thenReturn(2);

        sweep.run(new DefaultApplicationArguments());

        verify(products).reRecordLegacyVirtualColumns();
    }

    @Test
    @DisplayName("a failure is swallowed — the application still starts")
    void aFailureNeverStopsTheStart() {
        when(products.reRecordLegacyVirtualColumns()).thenThrow(new IllegalStateException("graph store is down"));

        assertThatCode(() -> sweep.run(new DefaultApplicationArguments())).doesNotThrowAnyException();
    }
}
