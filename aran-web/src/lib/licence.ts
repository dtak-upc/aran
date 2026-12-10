import type { LicenseSummary, LicensingMode, ProblemDetail } from '@/services/types'
import { formatBytes, formatCount, formatUtc } from './format'

/**
 * What the organization's licence permits, where it comes from, and what to say when it refuses
 * something (UI audit J7-F12, D7). No licensing semantics live here: the server decides every gate
 * (`LicenseService`); this only reads what it sends — the licence summary and a 402's structured
 * fields — into sentences a person can act on. The 402 detail itself is written for logs
 * ("license limit 'maxUsers' exceeded: 5 / 5").
 */

/** An instant as an owner pastes it into a ticket: the UTC day and minute, zone stated. */
export function licenceMoment(iso: string): string {
  return formatUtc(iso, { seconds: false })
}

const FEATURE_WORDS: Record<string, string> = {
  AUDIT_LOG_EXPORT: 'audit log export',
}

/** A licence feature as words: `AUDIT_LOG_EXPORT` → "audit log export". */
export function featureWords(feature: string): string {
  return FEATURE_WORDS[feature.toUpperCase()] ?? feature.replace(/_/g, ' ').toLowerCase()
}

type LicenceProblem = Pick<ProblemDetail, 'title' | 'errorCode' | 'limit' | 'currentUsage' | 'maxAllowed' | 'licenseStatus' | 'expiresAt'>

/**
 * A 402 as a sentence: what the licence does not allow, the numbers, and the way on. Null when the
 * problem is not one this recognises — the caller then shows the server's own detail, never
 * nothing. Read by `errorFromResponse`, so every surface that shows an `ApiError`'s message (a
 * toast, an inline error, a form) says the same thing.
 */
export function licenceRefusal(problem: LicenceProblem | null | undefined): string | null {
  if (!problem) return null
  const code = problem.errorCode ?? codeFromTitle(problem.title)

  if (code === 'LICENSE_EXPIRED') {
    const why = problem.licenseStatus === 'SUSPENDED'
      ? 'Your organization’s license is suspended'
      : problem.expiresAt
        ? `Your organization’s license expired on ${licenceMoment(problem.expiresAt)}`
        : 'Your organization’s license has expired'
    return `${why}, so Aran is read-only: you can still read and query everything, but nothing can be `
      + 'changed until the license is renewed.'
  }

  if (code === 'LICENSE_REQUIRED') {
    return 'Your organization has no license on file, so Aran cannot make changes. Whoever runs this '
      + 'deployment has to install one.'
  }

  if (code !== 'LICENSE_LIMIT_EXCEEDED' || !problem.limit) return null
  const { limit, currentUsage: used, maxAllowed: max } = problem

  if (limit.startsWith('feature.')) {
    return `Your organization’s license does not include ${featureWords(limit.slice('feature.'.length))}.`
  }
  if (used === undefined || max === undefined) return null

  switch (limit) {
    case 'maxUsers':
      return `Your organization has ${formatCount(used)} of the ${formatCount(max)} members its license allows. To add someone, `
        + 'remove a member first or move to a license with more seats.'
    case 'maxProjects':
      return `Your organization has ${formatCount(used)} of the ${formatCount(max)} projects its license allows. To create another, `
        + 'delete a project first or move to a license with more projects.'
    case 'maxStorageBytes':
      return `This would bring your organization’s storage to about ${formatBytes(used)} — an estimate — `
        + `over the ${formatBytes(max)} its license allows. Delete datasets or products you no longer need, `
        + 'or move to a larger license.'
    case 'maxMonthlyEgressBytes':
      return `Your organization has sent ${formatBytes(used)} to clients in the last 30 days, over the `
        + `${formatBytes(max)} its license allows. Exports and JDBC reads resume as older transfers leave `
        + 'the 30-day window, or once the limit is raised.'
    default:
      return null
  }
}

/**
 * The sentence for "no licence on file" when a read itself was refused with it — the licence
 * summary answers 402 LICENSE_REQUIRED when there is none — or null for any other failure. Read by
 * the shell's banner, which otherwise would show nothing while every write is refused (J7-F12).
 */
export function noLicenceOnFile(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null
  const { status, problem } = error as { status?: unknown; problem?: LicenceProblem | null }
  if (status !== 402 || !problem) return null
  return (problem.errorCode ?? codeFromTitle(problem.title)) === 'LICENSE_REQUIRED' ? licenceRefusal(problem) : null
}

/** The pre-errorCode servers said which 402 it was only in the title. */
function codeFromTitle(title: string | undefined): string | undefined {
  switch (title) {
    case 'License expired': return 'LICENSE_EXPIRED'
    case 'License required': return 'LICENSE_REQUIRED'
    case 'License limit exceeded': return 'LICENSE_LIMIT_EXCEEDED'
    default: return undefined
  }
}

/** How close an expiry has to be before an owner is warned. */
export const EXPIRY_WARNING_DAYS = 14

export interface LicenceStanding {
  /** Writes are refused: the licence is suspended, or its expiry has passed. */
  readOnly: boolean
  /** Why, when read-only. */
  reason: 'suspended' | 'expired' | null
  /** Whole days until the expiry, when it is in the future and within {@link EXPIRY_WARNING_DAYS}. */
  expiresInDays: number | null
}

/**
 * Whether the organization is read-only right now, and whether its licence is about to lapse.
 * The expiry is compared here too: a summary read while the licence was active says
 * `mutationsAllowed: true` until it is read again, and the moment it lapses is already known.
 */
export function licenceStanding(license: LicenseSummary, now: number = Date.now()): LicenceStanding {
  const expiry = license.expiresAt ? new Date(license.expiresAt).getTime() : null
  const lapsed = expiry !== null && !Number.isNaN(expiry) && expiry <= now
  if (license.status === 'SUSPENDED') return { readOnly: true, reason: 'suspended', expiresInDays: null }
  if (lapsed || !license.mutationsAllowed) return { readOnly: true, reason: 'expired', expiresInDays: null }
  if (expiry !== null && !Number.isNaN(expiry)) {
    const days = Math.ceil((expiry - now) / 86_400_000)
    if (days <= EXPIRY_WARNING_DAYS) return { readOnly: false, reason: null, expiresInDays: days }
  }
  return { readOnly: false, reason: null, expiresInDays: null }
}

/** The banner sentence for a read-only organization. */
export function readOnlySentence(license: LicenseSummary, standing: LicenceStanding): string {
  const why = standing.reason === 'suspended'
    ? 'Your organization’s license is suspended'
    : license.expiresAt
      ? `Your organization’s license expired on ${licenceMoment(license.expiresAt)}`
      : 'Your organization’s license has expired'
  return `${why}. Aran is read-only until it is renewed: reading, querying and exporting still work; `
    + 'creating, editing and deleting do not.'
}

/**
 * The unlimited licensing mode's "no ceiling" sentinel (`UnlimitedLicensingConfig`: the quota
 * gates compare `current >= max`, so Integer.MAX_VALUE is unreachable rather than large). A
 * count this size is never a limit to show (UI audit J7-F19).
 */
export const UNLIMITED = 2147483647

export const isUnlimited = (max: number): boolean => max >= UNLIMITED

/** The self-hosted unlimited mode's name, as a plan and as the source of the limits alike. */
const UNLIMITED_PLAN_LABEL = 'Unlimited (self-hosted)'

/**
 * The plan as a person would name it: the self-hosted unlimited mode is not a plan bought. The
 * summary says its mode (D7); the sentinel limits are the fallback for a summary that does not.
 */
export function planLabel(license: LicenseSummary): string {
  if (license.mode === 'unlimited') return UNLIMITED_PLAN_LABEL
  if (license.mode) return license.plan
  if (isUnlimited(license.maxUsers) && isUnlimited(license.maxProjects)) return UNLIMITED_PLAN_LABEL
  return license.plan
}

export function quotaLabel(current: number, max: number): string {
  return isUnlimited(max) ? `${current} · no limit` : `${current} / ${max}`
}

/** Where an organization's limits come from, for each licensing mode — the Licence page's "Source". */
export interface LicenceSource {
  title: string
  /** What sets the limits, and what an owner does to change them. */
  explanation: string
}

const SOURCES: Record<LicensingMode, LicenceSource> = {
  unlimited: {
    title: UNLIMITED_PLAN_LABEL,
    explanation: 'This deployment runs the self-hosted unlimited mode: nothing is capped, every feature '
      + 'is on and nothing expires. There is no license to renew or raise.',
  },
  database: {
    title: 'Managed by this deployment',
    explanation: 'The limits are set by whoever runs this deployment, in its own database — a plan’s '
      + 'defaults, and any limits negotiated for your organization. To change them, contact them.',
  },
  'signed-token': {
    title: 'Vendor-signed license token',
    explanation: 'The limits come from a license token signed by the vendor and checked against a public '
      + 'key on this server; nobody here can edit them. A new limit or expiry means a new token from the '
      + 'vendor, installed by whoever runs this deployment.',
  },
}

export function licenceSource(mode: string | null | undefined): LicenceSource {
  if (mode && mode in SOURCES) return SOURCES[mode as LicensingMode]
  return {
    title: mode ? `Licensing mode “${mode}”` : 'Not reported',
    explanation: 'This server did not say where its limits come from in a form this page knows.',
  }
}
