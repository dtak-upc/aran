import { describe, expect, it } from 'vitest'
import {
  licenceRefusal, licenceSource, licenceStanding, noLicenceOnFile, planLabel, quotaLabel, readOnlySentence, UNLIMITED,
} from './licence'
import type { LicenseSummary } from '@/services/types'
import { licenseFixture } from '@/test/license'

/**
 * UI audit J7-F12 (D7): a licence refusal is a sentence with its numbers and the way on, built from
 * the 402's structured fields — never "license limit 'maxUsers' exceeded: 5 / 5" — and the read-only
 * state is known before a write is refused.
 */

const limit = (name: string, used: number, max: number) => ({
  title: 'License limit exceeded', errorCode: 'LICENSE_LIMIT_EXCEEDED', limit: name, currentUsage: used, maxAllowed: max,
})

describe('licenceRefusal — every 402 a server sends', () => {
  it('the sixth member on a five-seat licence: the numbers and what to do', () => {
    expect(licenceRefusal(limit('maxUsers', 5, 5))).toBe(
      'Your organization has 5 of the 5 members its license allows. To add someone, remove a member first '
      + 'or move to a license with more seats.')
  })

  it('a project limit, the J1-F6 case', () => {
    expect(licenceRefusal(limit('maxProjects', 3, 3))).toMatch(/^Your organization has 3 of the 3 projects its license allows\./)
  })

  it('storage says its figure is an estimate, in bytes a person reads', () => {
    const sentence = licenceRefusal(limit('maxStorageBytes', 12 * 1024 ** 3, 10 * 1024 ** 3))
    expect(sentence).toContain('about 12.0 GB — an estimate —')
    expect(sentence).toContain('over the 10.0 GB its license allows')
  })

  it('egress names the rolling window, so a person knows it recovers on its own', () => {
    expect(licenceRefusal(limit('maxMonthlyEgressBytes', 51 * 1024 ** 3, 50 * 1024 ** 3)))
      .toContain('in the last 30 days')
  })

  it('a feature the plan lacks, by name', () => {
    expect(licenceRefusal({ ...limit('feature.audit_log_export', 0, 0) }))
      .toBe('Your organization’s license does not include audit log export.')
  })

  it('an expired licence says when, and that reading still works', () => {
    expect(licenceRefusal({
      title: 'License expired', errorCode: 'LICENSE_EXPIRED', licenseStatus: 'EXPIRED', expiresAt: '2026-09-30T00:00:00Z',
    })).toBe('Your organization’s license expired on 2026-09-30 00:00 UTC, so Aran is read-only: you can still '
      + 'read and query everything, but nothing can be changed until the license is renewed.')
  })

  it('a suspended licence says suspended, not expired', () => {
    expect(licenceRefusal({ title: 'License expired', errorCode: 'LICENSE_EXPIRED', licenseStatus: 'SUSPENDED' }))
      .toMatch(/^Your organization’s license is suspended, so Aran is read-only/)
  })

  it('no licence on file', () => {
    expect(licenceRefusal({ title: 'License required', errorCode: 'LICENSE_REQUIRED' }))
      .toMatch(/^Your organization has no license on file/)
  })

  it('a server that sends no errorCode is still read from its title', () => {
    expect(licenceRefusal({ title: 'License limit exceeded', limit: 'maxUsers', currentUsage: 5, maxAllowed: 5 }))
      .toMatch(/^Your organization has 5 of the 5 members/)
  })

  it('anything it does not recognise is left to the server’s own words', () => {
    expect(licenceRefusal({ title: 'License limit exceeded', errorCode: 'LICENSE_LIMIT_EXCEEDED', limit: 'maxGadgets', currentUsage: 1, maxAllowed: 1 })).toBeNull()
    expect(licenceRefusal({ title: 'Conflict', errorCode: 'NAME_TAKEN' })).toBeNull()
    expect(licenceRefusal(null)).toBeNull()
  })
})

describe('noLicenceOnFile — the summary read refused because there is no licence', () => {
  it('reads a 402 LICENSE_REQUIRED, by code or by an older server\'s title, and nothing else', () => {
    const sentence = 'Your organization has no license on file, so Aran cannot make changes. Whoever runs this deployment has to install one.'
    expect(noLicenceOnFile({ status: 402, problem: { errorCode: 'LICENSE_REQUIRED' } })).toBe(sentence)
    expect(noLicenceOnFile({ status: 402, problem: { title: 'License required' } })).toBe(sentence)
    expect(noLicenceOnFile({ status: 402, problem: { errorCode: 'LICENSE_EXPIRED' } })).toBeNull()
    expect(noLicenceOnFile({ status: 500, problem: { errorCode: 'LICENSE_REQUIRED' } })).toBeNull()
    expect(noLicenceOnFile({ status: 402, problem: null })).toBeNull()
    expect(noLicenceOnFile(null)).toBeNull()
  })
})

describe('licenceStanding — known before a write is refused', () => {
  const now = Date.parse('2026-10-02T12:00:00Z')

  it('an active licence with no expiry is neither read-only nor expiring', () => {
    expect(licenceStanding(licenseFixture(), now)).toEqual({ readOnly: false, reason: null, expiresInDays: null })
  })

  it('a suspended licence is read-only, suspended', () => {
    expect(licenceStanding(licenseFixture({ status: 'SUSPENDED', mutationsAllowed: false }), now))
      .toEqual({ readOnly: true, reason: 'suspended', expiresInDays: null })
  })

  it('a licence whose expiry passed after it was read is read-only already', () => {
    const read = licenseFixture({ mutationsAllowed: true, expiresAt: '2026-10-02T11:00:00Z' })
    expect(licenceStanding(read, now)).toEqual({ readOnly: true, reason: 'expired', expiresInDays: null })
  })

  it('an expiry within two weeks is counted down; one further away is not', () => {
    expect(licenceStanding(licenseFixture({ expiresAt: '2026-10-09T12:00:00Z' }), now).expiresInDays).toBe(7)
    expect(licenceStanding(licenseFixture({ expiresAt: '2026-12-31T00:00:00Z' }), now).expiresInDays).toBeNull()
  })

  it('the banner sentence says what still works', () => {
    const lapsed = licenseFixture({ mutationsAllowed: false, expiresAt: '2026-09-30T00:00:00Z' })
    expect(readOnlySentence(lapsed, licenceStanding(lapsed, now))).toBe(
      'Your organization’s license expired on 2026-09-30 00:00 UTC. Aran is read-only until it is renewed: '
      + 'reading, querying and exporting still work; creating, editing and deleting do not.')
  })
})

describe('licenceSource — where the limits come from', () => {
  it('names each mode and says who changes the limits', () => {
    expect(licenceSource('unlimited').title).toBe('Unlimited (self-hosted)')
    expect(licenceSource('database').explanation).toContain('whoever runs this deployment')
    expect(licenceSource('signed-token').explanation).toContain('signed by the vendor')
  })

  it('an unknown mode is shown as written, not guessed at', () => {
    expect(licenceSource('lease').title).toBe('Licensing mode “lease”')
  })
})

/**
 * UI audit J7-F19: a self-hosted owner read "ENTERPRISE" and meters of "3 / 2147483647". The
 * unlimited licensing mode (`UnlimitedLicensingConfig`) reports Integer.MAX_VALUE as a sentinel
 * for "no ceiling" — a number the page must never print as a limit.
 */
describe('planLabel and quotaLabel (J7-F19)', () => {
  const selfHosted = (overrides: Partial<LicenseSummary> = {}) => licenseFixture({
    mode: 'unlimited', plan: 'ENTERPRISE',
    maxUsers: UNLIMITED, currentUsers: 3, maxProjects: UNLIMITED, currentProjects: 2, ...overrides,
  })

  it('names the self-hosted unlimited mode instead of an ENTERPRISE plan nobody bought', () => {
    expect(planLabel(selfHosted())).toBe('Unlimited (self-hosted)')
  })

  it('keeps a real plan name when there are real limits', () => {
    expect(planLabel(selfHosted({ mode: 'database', plan: 'PRO', maxUsers: 10, maxProjects: 20 }))).toBe('PRO')
  })

  it('takes the mode the summary reports over the size of its limits (D7)', () => {
    // A negotiated ENTERPRISE row can carry limits as large as the sentinel; it is still a plan.
    expect(planLabel(selfHosted({ mode: 'database' }))).toBe('ENTERPRISE')
    expect(planLabel(selfHosted({ mode: 'unlimited', maxUsers: 10 }))).toBe('Unlimited (self-hosted)')
  })

  it('never prints the sentinel as a ceiling', () => {
    expect(quotaLabel(3, UNLIMITED)).toBe('3 · no limit')
    expect(quotaLabel(3, 10)).toBe('3 / 10')
  })
})
