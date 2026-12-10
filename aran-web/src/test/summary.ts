import type { DashboardSummary } from '@/services/types'

/**
 * A `GET /api/dashboard/summary` payload for a tenant with nothing in it, with whatever a test
 * sets over it — so a field the server adds is added here once, not in every test's literal.
 */
export function summaryFixture(over: Partial<DashboardSummary> = {}): DashboardSummary {
  return {
    projects: 0, repositories: 0, datasets: 0, readyDatasets: 0,
    projectSchemas: [],
    enrolledDatasets: 0, acceptedAlignments: 0, attention: [], attentionTotal: 0,
    ...over,
  }
}
