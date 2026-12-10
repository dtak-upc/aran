package edu.upc.dtak.aran.core.domain;

import org.jspecify.annotations.NullMarked;

/**
 * The set of optional features the platform sells as gated capabilities.
 *
 * <p>Boolean entitlements live here as enum values; the {@code LicenseEntitlements}
 * record stores the set of enabled features. Keeping the catalogue centralised
 * (rather than scattered string keys) means a new gate gets a compile-time
 * check at every call site, and the admin endpoints / token issuer cannot
 * accidentally enable a misspelled feature.
 *
 * <p>The list is intentionally short. Adding a feature here is a deliberate
 * commercial move — it should require a code change, not a config tweak.
 *
 * <ul>
 *   <li>{@link #AUDIT_LOG_EXPORT} — an owner's CSV export of the audit log
 *       ({@code GET /api/activity/export}, enforced by {@code ActivityService#export}); until
 *       UI audit J7-F9 it was listed on the organization page with nothing behind it. Extend with
 *       real ones as the product grows.</li>
 * </ul>
 */
@NullMarked
public enum LicenseFeature {
    AUDIT_LOG_EXPORT
}
