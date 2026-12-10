package edu.upc.dtak.aran.app.web;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import edu.upc.dtak.aran.app.identity.CurrentUserResolver;
import edu.upc.dtak.aran.app.web.dto.AdminDtos.AddTenantMemberRequest;
import edu.upc.dtak.aran.app.web.dto.AdminDtos.LicenseSummaryResponse;
import edu.upc.dtak.aran.core.domain.Membership;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.licensing.LicenseService;
import edu.upc.dtak.aran.core.licensing.UsageCounter;
import edu.upc.dtak.aran.core.service.AccessDeniedException;
import edu.upc.dtak.aran.core.service.DeploymentSettingsService;
import edu.upc.dtak.aran.core.service.TenantOwnerService;
import jakarta.validation.Valid;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Tenant-owner endpoints — the user-facing counterpart to
 * {@link PlatformAdminController}. These exist in both deployment modes.
 *
 * <p>Authorization runs through {@link CurrentUserResolver#require()} like
 * every other tenant-scoped controller; the tenant-OWNER role check itself
 * lives in {@link TenantOwnerService}, not here, so it applies regardless of
 * transport.
 *
 * <p>Note the path: {@code /api/tenants/{id}} where {@code id} must match
 * the caller's resolved tenant id. The id in the URL is required for HATEOAS
 * cleanliness, but it is not the source of truth — the JWT is. A mismatch
 * yields 403.
 */
@Tag(name = "Organization")
@RestController
@RequestMapping("/api/tenants")
public class TenantOwnerController {

    private final TenantOwnerService tenantOwner;
    private final LicenseService licensing;
    private final UsageCounter usage;
    private final CurrentUserResolver currentUser;
    private final DeploymentSettingsService deployment;

    public TenantOwnerController(TenantOwnerService tenantOwner,
                                 LicenseService licensing,
                                 UsageCounter usage,
                                 CurrentUserResolver currentUser,
                                 DeploymentSettingsService deployment) {
        this.tenantOwner = tenantOwner;
        this.licensing = licensing;
        this.usage = usage;
        this.currentUser = currentUser;
        this.deployment = deployment;
    }

    /**
     * {@code GET /api/tenants/{id}/license} — the active license + current
     * usage. Visible to any tenant member, not just OWNERs: the member-facing
     * banner reads it, and a member told "read-only" or "near the project
     * limit" is owed the reason.
     *
     * <p><b>What every member can read through this route</b>, stated because
     * it is a widening and not an accident (UD3.B2): the plan and its
     * {@code mode}, the licence {@code status}, whether writes are allowed and
     * when it expires, the {@code features} it enables, every <em>limit</em>
     * (users, projects, and the two byte ceilings when there are any), and the
     * <em>counts</em> against the seat and project limits (current users and
     * projects). Those are what the banner needs.
     *
     * <p><b>What only an OWNER gets</b>: {@code storageBytesEstimate} and
     * {@code egressBytesInWindow}, the organization-wide byte aggregates. They
     * are the same figures the owner-only storage and Usage screens show, so
     * they come back {@code null} for a member — and are not read at all, which
     * also spares a member's request the usage query. For an owner they are
     * read only where there is a ceiling to read them against, as before.
     */
    @Operation(operationId = "getTenantLicense")
    @ApiResponse(responseCode = "402", description = "LICENSE_REQUIRED: the organization has no license on file.")
    @GetMapping("/{tenantId}/license")
    public LicenseSummaryResponse getLicense(@PathVariable UUID tenantId) {
        AuthenticatedUser caller = requireMatchingTenant(tenantId);
        var entitlements = licensing.entitlementsFor(caller.tenantId());
        // The byte aggregates are the owner-only screens' figures (storage, Usage): a member gets
        // the limits and the counts the banner needs, and null here. For an owner, a ceiling's usage
        // is read only where there is a ceiling to read it against: with none (the OSS default) the
        // figure would answer a question the licence does not ask.
        boolean owner = caller.canAdministerTenant();
        return LicenseSummaryResponse.from(
                deployment.licensingMode(),
                entitlements,
                usage.countUsers(caller.tenantId()),
                usage.countProjects(caller.tenantId()),
                owner && entitlements.maxStorageBytes() != null
                        ? usage.estimatedStorageBytes(caller.tenantId()) : null,
                owner && entitlements.maxMonthlyEgressBytes() != null
                        ? licensing.egressBytesInWindow(caller.tenantId()) : null,
                LicenseService.EGRESS_WINDOW.toDays()
        );
    }

    /**
     * {@code POST /api/tenants/{id}/members} — tenant {@code OWNER}s add new
     * members. The role check lives in the service.
     */
    @Operation(operationId = "addTenantMember")
    @ApiResponse(responseCode = "201", description = "Created.")
    @ApiResponse(responseCode = "402")
    @ApiResponse(responseCode = "409", description = "DEMONSTRATION_ACCOUNT: the demonstration account cannot join an organization.")
    @PostMapping("/{tenantId}/members")
    public ResponseEntity<Membership> addMember(@PathVariable UUID tenantId,
                                                @Valid @RequestBody AddTenantMemberRequest body) {
        AuthenticatedUser caller = requireMatchingTenant(tenantId);
        Membership m = tenantOwner.addMember(caller, body.subject(), body.role());
        return ResponseEntity.status(HttpStatus.CREATED).body(m);
    }

    /**
     * {@code DELETE /api/tenants/{id}/membership/me} — the "leave my own
     * membership" path. Refuses if the caller is the last OWNER (handled in
     * the service).
     */
    @Operation(operationId = "leaveTenant")
    @ApiResponse(responseCode = "402")
    @DeleteMapping("/{tenantId}/membership/me")
    public ResponseEntity<Void> leaveTenant(@PathVariable UUID tenantId) {
        AuthenticatedUser caller = requireMatchingTenant(tenantId);
        tenantOwner.leaveCurrentTenant(caller);
        return ResponseEntity.noContent().build();
    }

    private AuthenticatedUser requireMatchingTenant(UUID urlTenantId) {
        AuthenticatedUser caller = currentUser.require();
        if (!caller.tenantId().equals(urlTenantId)) {
            // URL tenant id differs from the JWT's tenant — refuse rather
            // than silently letting the URL win. The JWT is authoritative.
            throw new AccessDeniedException(
                    "the organization in the URL is not the organization of your session");
        }
        return caller;
    }
}
