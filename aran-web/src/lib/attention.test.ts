import { describe, expect, it } from 'vitest'
import type { AttentionItem, Job } from '@/services/types'
import { FAILED_JOB_WINDOW_MS, attentionRows } from './attention'

/**
 * "Needs attention" (UI audit J1-F11, J1-P9): what the home page lists, derived from the server's
 * attention items and the jobs that failed — each with the page that fixes it, and none listed
 * twice or after it stopped being true.
 */

const NOW = Date.parse('2026-10-01T12:00:00Z')

const item = (over: Partial<AttentionItem>): AttentionItem => ({
  kind: 'DATASET_FAILED', subjectId: 'd1', subjectName: 'acm.csv', projectId: 'p1', projectName: 'papers',
  repositoryId: 'r1', detail: null, version: null, ...over,
})

const job = (over: Partial<Job>): Job => ({
  id: 'j1', projectId: 'p1', jobType: 'dataset:refresh', status: 'FAILED', parameters: {}, progressStage: null,
  progressPercent: null, result: null, errorCode: null, errorMessage: 'the host refused the connection',
  createdBy: null, createdAt: '2026-10-01T10:00:00Z', startedAt: '2026-10-01T10:00:01Z',
  finishedAt: '2026-10-01T10:00:09Z', subject: null, ...over,
})

const rows = (items: AttentionItem[], jobs: Job[] = [], dismissed: Record<string, true> = {}) =>
  attentionRows({ items, jobs, dismissed, projectNames: { p1: 'papers' }, now: NOW })

describe('the project a row names', () => {
  it('is the name Home shows for it, handle included, and the server\'s own name for a project not in the list', () => {
    const draft = (projectId: string) => item({ kind: 'SCHEMA_DRAFT', subjectId: null, subjectName: 'v2', version: 2, projectId, projectName: 'Sales' })
    const named = attentionRows({
      items: [draft('p1'), draft('p2'), draft('p3')], jobs: [], dismissed: {},
      projectNames: { p1: 'Sales · sales', p2: 'Sales · sales_2' }, now: NOW,
    })
    expect(named.map((r) => r.project)).toEqual(['Sales · sales', 'Sales · sales_2', 'Sales'])
  })
})

describe('what the server says is waiting', () => {
  it('each kind says what is wrong and links to the page that fixes it', () => {
    // In the server's order: its most urgent kinds first.
    const all = rows([
      item({}),
      item({ kind: 'PRODUCT_FAILED', subjectId: 'x2', subjectName: 'Counts', detail: 'the lake said no' }),
      item({ kind: 'DATASET_DRIFTED', subjectId: 'd2', subjectName: 'dblp.csv' }),
      item({ kind: 'PRODUCT_STALE', subjectId: 'x1', subjectName: 'Top venues' }),
      item({ kind: 'SCHEMA_DRAFT', subjectId: null, subjectName: 'v3', version: 3 }),
    ])

    expect(all.map((r) => [r.title, r.to, r.linkLabel])).toEqual([
      ['Dataset acm.csv failed', '/datasets/d1', 'Open the dataset'],
      ['Product Counts failed to build', '/products?product=x2', 'Open the product'],
      ['Dataset dblp.csv has changed at its source', '/datasets/d2', 'Review the changes'],
      ['Product Top venues is behind the active schema', '/products?product=x1', 'Open the product to refresh it'],
      ['Schema v3 is compiled and waiting to be promoted', '/alignments?stage=compile', 'Open Alignments to promote v3'],
    ])
    expect(all.map((r) => r.tone)).toEqual(['error', 'error', 'warning', 'warning', 'info'])
    expect(all[1].detail).toBe('the lake said no')
    expect(all[0].project).toBe('papers')
  })

  it('a draft no project compiled is promoted from Schema versions, not Alignments', () => {
    const [draft] = rows([item({ kind: 'SCHEMA_DRAFT', subjectId: null, subjectName: 'v2', projectId: null, projectName: null, version: 2 })])
    expect(draft.to).toBe('/versions')
    expect(draft.linkLabel).toBe('Open Schema versions')
    expect(draft.project).toBeNull()
  })

  it('a failed dataset gives its latest job\'s own reason, not a generic line', () => {
    const [failed] = rows([item({})], [job({ subject: { kind: 'dataset', id: 'd1', name: 'acm.csv', repositoryId: 'r1' } })])
    expect(failed.detail).toBe('the host refused the connection')
  })

  it('says to open it to retry when no job is known for the failed dataset', () => {
    expect(rows([item({})])[0].detail).toBe('Its last bootstrap, import or refresh failed — open it to retry.')
  })
})

describe('failed jobs', () => {
  it('a failed job is a row of its own with the reason and the object it ran on', () => {
    const [failed] = rows([], [job({ subject: { kind: 'dataset', id: 'd9', name: 'orders', repositoryId: 'r1' } })])

    expect(failed.title).toBe('Refresh failed for orders')
    expect(failed.detail).toBe('the host refused the connection')
    expect(failed.to).toBe('/datasets/d9')
    expect(failed.project).toBe('papers')
    expect(failed.tone).toBe('error')
  })

  it('a job whose object the server already lists as failed is that row, said once', () => {
    const failedJob = job({ subject: { kind: 'dataset', id: 'd1', name: 'acm.csv', repositoryId: 'r1' } })

    expect(rows([item({})], [failedJob])).toHaveLength(1)
  })

  it('a later success on the same object retires the earlier failure', () => {
    const subject = { kind: 'dataset' as const, id: 'd9', name: 'orders', repositoryId: 'r1' }
    const before = job({ id: 'j1', subject, createdAt: '2026-10-01T09:00:00Z' })
    const after = job({ id: 'j2', subject, status: 'SUCCEEDED', createdAt: '2026-10-01T10:00:00Z', errorMessage: null })

    expect(rows([], [before, after])).toEqual([])
  })

  it('a failure after a success is listed — the latest job decides', () => {
    const subject = { kind: 'dataset' as const, id: 'd9', name: 'orders', repositoryId: 'r1' }
    const ok = job({ id: 'j1', subject, status: 'SUCCEEDED', createdAt: '2026-10-01T09:00:00Z', errorMessage: null })
    const bad = job({ id: 'j2', subject, createdAt: '2026-10-01T10:00:00Z' })

    expect(rows([], [ok, bad]).map((r) => r.key)).toEqual(['job:j2'])
  })

  it('one a person dismissed on the object\'s card is not listed again', () => {
    expect(rows([], [job({})], { j1: true })).toEqual([])
  })

  it('one older than a week is history, not something waiting', () => {
    const old = job({ finishedAt: new Date(NOW - FAILED_JOB_WINDOW_MS - 1000).toISOString() })
    expect(rows([], [old])).toEqual([])
  })

  it('a product\'s failed materialize opens that product, not the list', () => {
    const [failed] = rows([], [job({ jobType: 'product:materialize', parameters: { productId: 'x1' } })])
    expect(failed.to).toBe('/products?product=x1')
    expect(failed.title).toContain('Materialize failed')
  })

  it('a job that is still running or succeeded lists nothing', () => {
    expect(rows([], [job({ status: 'RUNNING' }), job({ id: 'j2', status: 'SUCCEEDED', subject: { kind: 'dataset', id: 'dx', name: 'x', repositoryId: 'r' } })])).toEqual([])
  })

  it('errors come before warnings before the draft, in the order the server gave within each', () => {
    const all = rows(
      [item({ kind: 'SCHEMA_DRAFT', subjectId: null, subjectName: 'v3', version: 3 }), item({ kind: 'DATASET_DRIFTED', subjectId: 'd2', subjectName: 'b' })],
      [job({ subject: { kind: 'dataset', id: 'd9', name: 'orders', repositoryId: 'r1' } })],
    )
    expect(all.map((r) => r.tone)).toEqual(['error', 'warning', 'info'])
  })
})
