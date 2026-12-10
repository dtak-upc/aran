import { Link } from 'react-router-dom'
import { Clock, Lock } from 'lucide-react'
import { useAuthStore } from '@/stores/authStore'
import { useLicense } from '@/hooks/queries'
import { licenceMoment, licenceStanding, noLicenceOnFile, readOnlySentence } from '@/lib/licence'
import type { TenantMembership } from '@/services/types'

/**
 * The organization's licence standing, said before a write is refused (UI audit J7-F12): an expired
 * or suspended licence used to fail writes one by one, each with its own 402, and nothing on screen
 * said the whole organization had become read-only. Shown in both shells — the workspace and
 * Administration — because both write.
 *
 * Read-only is said to everyone, since everyone's writes fail; an expiry coming up is said to
 * owners only, the people who can do something about it. With no licence on file the summary read
 * is itself refused (402 LICENSE_REQUIRED) — that refusal is the answer, and every write is refused
 * the same way, so it is said to everyone too (Tier D review: the banner showed nothing). Any other
 * failed licence read shows nothing here: the banner speaks only of what it read, and the
 * Organization page and Administration › License say when the read itself failed.
 */
export function LicenseBanner() {
  const tenant = useAuthStore((s) => s.activeTenant)
  // Mounted only with a tenant: the licence read is the tenant's, and with none there is nothing
  // to ask (and, in a shell rendered without a query client, nothing to ask it with).
  if (!tenant) return null
  return <LicenseBannerFor tenant={tenant} />
}

function LicenseBannerFor({ tenant }: { tenant: TenantMembership }) {
  const license = useLicense(tenant.tenantId)
  if (!license.data) {
    const noLicence = noLicenceOnFile(license.error)
    if (!noLicence) return null
    return (
      <div
        role="status"
        data-testid="license-required-banner"
        className="shrink-0 flex items-start gap-2.5 border-b border-error/40 bg-error/10 px-4 py-2 text-[13px] text-foreground"
      >
        <Lock className="w-4 h-4 mt-0.5 shrink-0 text-error" aria-hidden="true" />
        <p className="min-w-0">{noLicence}</p>
      </div>
    )
  }
  const standing = licenceStanding(license.data)
  const isOwner = tenant.role === 'OWNER'

  if (standing.readOnly) {
    return (
      <div
        role="status"
        data-testid="license-read-only-banner"
        className="shrink-0 flex items-start gap-2.5 border-b border-error/40 bg-error/10 px-4 py-2 text-[13px] text-foreground"
      >
        <Lock className="w-4 h-4 mt-0.5 shrink-0 text-error" aria-hidden="true" />
        <p className="min-w-0">
          {readOnlySentence(license.data, standing)}{' '}
          {/* An owner's door is Administration › License; a member's is the Organization page,
              which shows the same licence read-only. */}
          <Link to={isOwner ? '/admin/license' : '/tenants'} className="underline underline-offset-2 font-medium">
            See the license
          </Link>
        </p>
      </div>
    )
  }

  if (standing.expiresInDays !== null && isOwner && license.data.expiresAt) {
    const days = standing.expiresInDays
    return (
      <div
        role="status"
        data-testid="license-expiring-banner"
        className="shrink-0 flex items-start gap-2.5 border-b border-warning/40 bg-warning/10 px-4 py-2 text-[13px] text-foreground"
      >
        <Clock className="w-4 h-4 mt-0.5 shrink-0 text-warning" aria-hidden="true" />
        <p className="min-w-0">
          Your organization’s license expires on {licenceMoment(license.data.expiresAt)}
          {' '}({days <= 1 ? 'within a day' : `in ${days} days`}). After that Aran is read-only until it is
          renewed.{' '}
          <Link to="/admin/license" className="underline underline-offset-2 font-medium">See the license</Link>
        </p>
      </div>
    )
  }

  return null
}
