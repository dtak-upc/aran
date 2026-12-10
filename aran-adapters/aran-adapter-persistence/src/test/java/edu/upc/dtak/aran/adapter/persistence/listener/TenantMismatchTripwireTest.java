package edu.upc.dtak.aran.adapter.persistence.listener;

import edu.upc.dtak.aran.adapter.persistence.entity.TenantOwned;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import edu.upc.dtak.aran.core.tenant.TenantContextHolder;
import java.util.UUID;
import org.hibernate.event.spi.PreInsertEvent;
import org.hibernate.event.spi.PreLoadEvent;
import org.hibernate.event.spi.PreUpdateEvent;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * The tripwire's decision, without a database: the events carry only the entity it reads, and the
 * registration against a real session factory is exercised by every Spring context test
 * ({@code JobTenantIsolationIT} watches it fire on a write, {@code CrossTenantByIdIT} on a
 * licence load).
 */
@DisplayName("TenantMismatchTripwire — a row of another tenant while one is bound")
class TenantMismatchTripwireTest {

    private static final UUID TENANT_A = UUID.fromString("00000000-0000-0000-0000-00000000000a");
    private static final UUID TENANT_B = UUID.fromString("00000000-0000-0000-0000-00000000000b");

    private final TenantMismatchTripwire tripwire = new TenantMismatchTripwire(null);

    private record Row(UUID tenant) implements TenantOwned {
        @Override
        public UUID getTenantId() {
            return tenant;
        }
    }

    @Test
    @DisplayName("an insert of tenant B's row while A is bound throws, naming both tenants")
    void insertUnderAnotherTenantThrows() {
        PreInsertEvent event = new PreInsertEvent(new Row(TENANT_B), UUID.randomUUID(), null, null, null);

        TenantContextHolder.runWith(TenantContext.of(TENANT_A), () ->
                assertThatThrownBy(() -> tripwire.onPreInsert(event))
                        .isInstanceOf(SecurityException.class)
                        .hasMessage("Tenant violation detected! Active Tenant Context (" + TENANT_A
                                + ") does not match resource owner (" + TENANT_B + ") during INSERT of Row"));
    }

    @Test
    @DisplayName("an update of tenant B's row while A is bound throws")
    void updateUnderAnotherTenantThrows() {
        PreUpdateEvent event = new PreUpdateEvent(new Row(TENANT_B), UUID.randomUUID(), null, null, null, null);

        TenantContextHolder.runWith(TenantContext.of(TENANT_A), () ->
                assertThatThrownBy(() -> tripwire.onPreUpdate(event))
                        .isInstanceOf(SecurityException.class)
                        .hasMessageContaining("during UPDATE of Row"));
    }

    @Test
    @DisplayName("a load of tenant B's row while A is bound throws")
    void loadUnderAnotherTenantThrows() {
        PreLoadEvent event = new PreLoadEvent(null).setEntity(new Row(TENANT_B));

        TenantContextHolder.runWith(TenantContext.of(TENANT_A), () ->
                assertThatThrownBy(() -> tripwire.onPreLoad(event))
                        .isInstanceOf(SecurityException.class)
                        .hasMessageContaining("during LOAD of Row"));
    }

    @Test
    @DisplayName("a load whose tenant id Hibernate has not filled in yet passes")
    void loadBeforeHydrationPasses() {
        PreLoadEvent event = new PreLoadEvent(null).setEntity(new Row(null));

        TenantContextHolder.runWith(TenantContext.of(TENANT_A), () ->
                assertThatCode(() -> tripwire.onPreLoad(event)).doesNotThrowAnyException());
    }

    @Test
    @DisplayName("the bound tenant's own row is written, and the write is never vetoed")
    void ownRowPasses() {
        TenantContextHolder.runWith(TenantContext.of(TENANT_A), () -> {
            assertThat(tripwire.onPreInsert(new PreInsertEvent(new Row(TENANT_A), UUID.randomUUID(),
                    null, null, null))).isFalse();
            assertThat(tripwire.onPreUpdate(new PreUpdateEvent(new Row(TENANT_A), UUID.randomUUID(),
                    null, null, null, null))).isFalse();
        });
    }

    @Test
    @DisplayName("with no tenant bound — startup, the scheduler — any tenant's row passes")
    void noBoundTenantIsANoOp() {
        assertThatCode(() -> tripwire.check(new Row(TENANT_B), "INSERT")).doesNotThrowAnyException();
    }

    @Test
    @DisplayName("an entity that is not tenant-owned, or carries no tenant yet, passes")
    void notTenantOwnedOrNoTenantPasses() {
        TenantContextHolder.runWith(TenantContext.of(TENANT_A), () -> {
            assertThatCode(() -> tripwire.check(new Object(), "INSERT")).doesNotThrowAnyException();
            assertThatCode(() -> tripwire.check(new Row(null), "INSERT")).doesNotThrowAnyException();
        });
    }
}
