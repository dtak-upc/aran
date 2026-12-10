import { describe, expect, it } from 'vitest'
import { freshnessSummary } from '@/lib/freshness'
import type { DatasetRefreshPolicy } from '@/services/types'

function refresh(overrides: Partial<DatasetRefreshPolicy> = {}): DatasetRefreshPolicy {
  return {
    datasetId: 'ds-1', sourceTable: 'orders', policy: 'MANUAL', intervalSeconds: null,
    lastRefreshAt: null, nextRunAt: null, stalenessSeconds: null, lastError: null, ...overrides,
  }
}

/**
 * The list's Freshness column (J2-F17): the list showed no access, policy, age, next run or
 * failure, so a stalled hourly refresh looked exactly like a healthy one.
 */
describe('freshnessSummary — the list says how fresh each dataset is', () => {
  it('a live dataset is always current', () => {
    expect(freshnessSummary({ name: 'orders', accessMode: 'LIVE' }).text).toBe('live')
  })

  it('an imported copy says its age and schedule; never-refreshed is not "0 seconds old"', () => {
    expect(freshnessSummary({ name: 'o', accessMode: 'SNAPSHOT',
      refresh: refresh({ policy: 'EVERY', intervalSeconds: 3_600, stalenessSeconds: 7_300 }) }).text)
      .toBe('copy 2 hours old · every hour')
    expect(freshnessSummary({ name: 'o', accessMode: 'SNAPSHOT', refresh: refresh() }).text)
      .toBe('never refreshed · on request')
  })

  it('a live dataset with a copy says both, and that queries read live', () => {
    const s = freshnessSummary({ name: 'o', accessMode: 'LIVE_WITH_COPY',
      refresh: refresh({ policy: 'EVERY', intervalSeconds: 86_400, stalenessSeconds: 60 }) })
    expect(s.text).toBe('live · copy 1 minute old · daily')
    expect(s.title).toContain('read the source live')
  })

  it('a failing refresh warns, and says the copy served is the last good one', () => {
    const s = freshnessSummary({ name: 'o', accessMode: 'SNAPSHOT',
      refresh: refresh({ policy: 'EVERY', intervalSeconds: 3_600, stalenessSeconds: 900_000, lastError: 'connection refused' }) })
    expect(s.warn).toBe(true)
    expect(s.text).toBe('last refresh failed')
    expect(s.title).toContain('connection refused')
  })

  it('an upload says it is one; a held new version warns above everything (J2-F23)', () => {
    expect(freshnessSummary({ name: 'acm', accessMode: 'SNAPSHOT', refresh: null }).text).toBe('by new upload')
    const held = freshnessSummary({ name: 'acm', accessMode: 'SNAPSHOT', refresh: null,
      pendingVersion: { filename: 'acm_v2.csv', uploadedAt: '2026-10-01T10:00:00Z', uploadedBy: null } })
    expect(held.warn).toBe(true)
    expect(held.text).toBe('new version held')
  })

  it('says nothing it was not told', () => {
    expect(freshnessSummary({ name: 'x' }).text).toBe('—')
  })
})
