package edu.upc.dtak.aran.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.IdentityProviderPort;
import edu.upc.dtak.aran.core.domain.LicenseEntitlements;
import edu.upc.dtak.aran.core.domain.LicensePlan;
import edu.upc.dtak.aran.core.domain.LicenseStatus;
import edu.upc.dtak.aran.core.domain.TenantRepository;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.domain.UserRepository;
import edu.upc.dtak.aran.core.licensing.LicenseAdminPort;
import edu.upc.dtak.aran.core.licensing.LicenseExpiredException;
import edu.upc.dtak.aran.core.licensing.LicenseService;
import java.time.Instant;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.ObjectProvider;

/**
 * The platform-admin member path refuses a read-only tenant with the same structured refusal as
 * the user-facing gate (UI audit J7-F12): why, and since when — not only a sentence.
 */
@DisplayName("TenantAdminService — a read-only tenant's refusal says why")
class TenantAdminServiceReadOnlyTest {

    @Test
    @DisplayName("adding a member to a lapsed tenant carries the standing and the expiry")
    void addMemberRefusalCarriesStandingAndExpiry() {
        UUID tenantId = UUID.randomUUID();
        Instant lapsed = Instant.parse("2026-01-31T00:00:00Z");
        LicenseService licensing = mock(LicenseService.class);
        when(licensing.entitlementsFor(tenantId)).thenReturn(new LicenseEntitlements(
                tenantId, LicensePlan.PRO, LicenseStatus.ACTIVE, 10, 10, null, null, Set.of(), lapsed));
        @SuppressWarnings("unchecked")
        ObjectProvider<LicenseAdminPort> port = mock(ObjectProvider.class);
        TenantAdminService service = new TenantAdminService(mock(TenantRepository.class), mock(UserRepository.class),
                port, licensing, mock(AuditService.class), mock(GraphStore.class),
                mock(IdentityProviderPort.class));

        assertThatThrownBy(() -> service.addMember(tenantId, "someone", TenantRole.MEMBER))
                .isInstanceOfSatisfying(LicenseExpiredException.class, e -> {
                    assertThat(e.standing()).isEqualTo("EXPIRED");
                    assertThat(e.expiresAt()).isEqualTo(lapsed);
                });
    }
}
