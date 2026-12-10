package edu.upc.dtak.aran.app.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import edu.upc.dtak.aran.app.identity.CurrentUserResolver;
import edu.upc.dtak.aran.app.web.dto.AdminDtos.LicenseSummaryResponse;
import edu.upc.dtak.aran.core.domain.LicenseEntitlements;
import edu.upc.dtak.aran.core.domain.LicensePlan;
import edu.upc.dtak.aran.core.domain.LicenseStatus;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.licensing.LicenseService;
import edu.upc.dtak.aran.core.licensing.UsageCounter;
import edu.upc.dtak.aran.core.service.DeploymentSettingsService;
import edu.upc.dtak.aran.core.service.TenantOwnerService;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * The licence summary is readable by every member (the banner reads it), and the two
 * organization-wide byte aggregates in it are what the owner-only storage and Usage screens show —
 * so they must not ride along to a member (UD3.B2).
 */
@DisplayName("GET /api/tenants/{id}/license — the byte aggregates are the owner's")
class TenantLicenseSummaryAccessTest {

    private static final UUID TENANT = UUID.randomUUID();

    private final LicenseService licensing = mock(LicenseService.class);
    private final UsageCounter usage = mock(UsageCounter.class);
    private final CurrentUserResolver currentUser = mock(CurrentUserResolver.class);
    private final DeploymentSettingsService deployment = mock(DeploymentSettingsService.class);
    private final TenantOwnerController controller =
            new TenantOwnerController(mock(TenantOwnerService.class), licensing, usage, currentUser, deployment);

    private void signedInAs(TenantRole role, Long maxStorage, Long maxEgress) {
        when(currentUser.require()).thenReturn(new AuthenticatedUser(UUID.randomUUID(), "sub", TENANT, role));
        when(licensing.entitlementsFor(TENANT)).thenReturn(new LicenseEntitlements(
                TENANT, LicensePlan.PRO, LicenseStatus.ACTIVE, 10, 10, maxStorage, maxEgress, Set.of(), null));
        when(deployment.licensingMode()).thenReturn("database");
        when(usage.countUsers(TENANT)).thenReturn(3L);
        when(usage.countProjects(TENANT)).thenReturn(2L);
        when(usage.estimatedStorageBytes(TENANT)).thenReturn(2_000_000L);
        when(licensing.egressBytesInWindow(TENANT)).thenReturn(7_000L);
    }

    @Test
    @DisplayName("an owner reads both aggregates where a ceiling gives them something to be read against")
    void anOwnerGetsTheAggregates() {
        signedInAs(TenantRole.OWNER, 10_000_000L, 50_000L);

        LicenseSummaryResponse r = controller.getLicense(TENANT);

        assertThat(r.storageBytesEstimate()).isEqualTo(2_000_000L);
        assertThat(r.egressBytesInWindow()).isEqualTo(7_000L);
        assertThat(r.maxStorageBytes()).isEqualTo(10_000_000L);
    }

    @Test
    @DisplayName("a member gets the status, the limits and the counts — and null for both aggregates, which are not even read")
    void aMemberDoesNot() {
        signedInAs(TenantRole.MEMBER, 10_000_000L, 50_000L);

        LicenseSummaryResponse r = controller.getLicense(TENANT);

        assertThat(r.storageBytesEstimate()).isNull();
        assertThat(r.egressBytesInWindow()).isNull();
        // What the banner reads is still there.
        assertThat(r.status()).isEqualTo(LicenseStatus.ACTIVE);
        assertThat(r.mutationsAllowed()).isTrue();
        assertThat(r.maxUsers()).isEqualTo(10);
        assertThat(r.currentUsers()).isEqualTo(3L);
        assertThat(r.maxProjects()).isEqualTo(10);
        assertThat(r.currentProjects()).isEqualTo(2L);
        assertThat(r.maxStorageBytes()).as("a limit is not an aggregate").isEqualTo(10_000_000L);
        verify(usage, never()).estimatedStorageBytes(TENANT);
        verify(licensing, never()).egressBytesInWindow(TENANT);
    }

    @Test
    @DisplayName("an owner on a licence with no byte ceilings still reads null: no ceiling, nothing to read it against")
    void noCeilingNoFigure() {
        signedInAs(TenantRole.OWNER, null, null);

        LicenseSummaryResponse r = controller.getLicense(TENANT);

        assertThat(r.storageBytesEstimate()).isNull();
        assertThat(r.egressBytesInWindow()).isNull();
    }
}
