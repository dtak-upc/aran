import type { LicenseSummary } from '@/services/types'

/**
 * A `GET /api/tenants/{id}/license` payload — an active PRO licence kept in the database, well
 * inside its seat and project limits, with no storage or egress ceiling and no expiry — with
 * whatever a test sets over it, so a field the server adds is added here once, not in every
 * test's literal.
 */
export function licenseFixture(over: Partial<LicenseSummary> = {}): LicenseSummary {
  return {
    tenantId: 't1', mode: 'database', plan: 'PRO', status: 'ACTIVE', mutationsAllowed: true,
    maxUsers: 10, currentUsers: 2, maxProjects: 10, currentProjects: 1,
    maxStorageBytes: null, storageBytesEstimate: null, maxMonthlyEgressBytes: null, egressBytesInWindow: null,
    egressWindowDays: 30, features: [], expiresAt: null,
    ...over,
  }
}
