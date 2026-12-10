import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MutationObserver, onlineManager, type QueryClient } from '@tanstack/react-query'
import type { ChannelLike } from './queryClient'
import type { Job } from './types'

/**
 * UI Tier C7: the app's one query client hears every change from the three places one can come
 * from — a write this tab announced, a job that ended, another tab of this browser — and marks
 * stale exactly what the table in `lib/cacheInvalidation.ts` names. Unobserved queries are only
 * marked (`isInvalidated`); an observed one re-reads, which the view tests watch happen.
 */

vi.mock('./keycloak', () => ({ ensureFreshToken: async () => 'token', tokenParsed: () => undefined }))

const { createQueryClient, wireCacheInvalidation } = await import('./queryClient')
const { queryKeys } = await import('./queryKeys')
const { announceServerChange } = await import('./serverChanges')
const { useJobsStore } = await import('@/stores/jobsStore')

/** A BroadcastChannel stand-in: records what was posted, delivers what a test sends. */
class FakeChannel implements ChannelLike {
  posted: unknown[] = []
  onmessage: ((event: MessageEvent) => void) | null = null
  closed = false
  postMessage(message: unknown) { this.posted.push(message) }
  close() { this.closed = true }
  deliver(data: unknown) { this.onmessage?.({ data } as MessageEvent) }
}

let client: QueryClient
let channel: FakeChannel
let unwire: () => void

const seed = () => {
  for (const key of [queryKeys.queryCatalog, queryKeys.schemaVersions, queryKeys.dashboard, queryKeys.datasets,
    queryKeys.repositories, queryKeys.projectProducts('p1')]) {
    client.setQueryData(key, { seeded: true })
  }
}
const stale = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated ?? false
const job = (status: Job['status'], jobType = 'dataset:import') =>
  ({ id: 'job-1', jobType, status, parameters: {}, subject: null }) as unknown as Job

beforeEach(() => {
  useJobsStore.setState({ jobs: {} })
  client = createQueryClient()
  channel = new FakeChannel()
  unwire = wireCacheInvalidation(client, { channel })
  seed()
})

afterEach(() => {
  unwire()
  client.clear()
})

describe('wireCacheInvalidation', () => {
  it('a promote in this tab marks the workbench catalog stale, and tells the other tabs (J8-F18)', () => {
    announceServerChange('schema')
    expect(stale(queryKeys.queryCatalog)).toBe(true)
    expect(stale(queryKeys.schemaVersions)).toBe(true)
    expect(stale(queryKeys.projectProducts('p1')), 'a prefix reaches every project\'s products').toBe(true)
    // The dataset list says whether queries read each dataset, so a promote reaches it too.
    expect(stale(queryKeys.datasets)).toBe(true)
    expect(stale(queryKeys.repositories)).toBe(false)
    expect(channel.posted).toEqual([{ keys: expect.arrayContaining([[...queryKeys.queryCatalog]]) }])
  })

  it('a promote in another tab marks the catalog stale here', () => {
    channel.deliver({ keys: [['query-catalog']] })
    expect(stale(queryKeys.queryCatalog)).toBe(true)
    expect(stale(queryKeys.datasets)).toBe(false)
  })

  it('reads a message from another tab as data: anything but an array of string arrays is ignored', () => {
    channel.deliver({ keys: 'query-catalog' })
    channel.deliver({ keys: [[1, 2], [], null] })
    channel.deliver(null)
    expect([queryKeys.queryCatalog, queryKeys.datasets].map(stale)).toEqual([false, false])
  })

  it('a job that ends marks what it changed stale; one still running does not', () => {
    useJobsStore.getState().upsert(job('RUNNING'))
    expect(stale(queryKeys.datasets)).toBe(false)
    useJobsStore.getState().upsert(job('SUCCEEDED'))
    expect(stale(queryKeys.datasets)).toBe(true)
    expect(stale(queryKeys.dashboard)).toBe(true)
    expect(stale(queryKeys.queryCatalog)).toBe(false)
  })

  it('stops hearing anything once unwired, and closes the channel', () => {
    unwire()
    announceServerChange('sources')
    channel.deliver({ keys: [['datasets']] })
    expect(stale(queryKeys.datasets)).toBe(false)
    expect(channel.closed).toBe(true)
  })
})

describe('createQueryClient', () => {
  it('re-reads a list on every mount and leaves retrying to the views\' own Retry', () => {
    const defaults = createQueryClient().getDefaultOptions().queries
    expect(defaults?.staleTime).toBe(0)
    expect(defaults?.retry).toBe(false)
  })
})

describe('a browser that reports itself offline (review of C7, MAJOR)', () => {
  afterEach(() => onlineManager.setOnline(true))

  it('still runs a read, so http.ts says whether the server can be reached instead of a pause that never ends', async () => {
    onlineManager.setOnline(false)
    const offline = createQueryClient()
    const outcome = offline.fetchQuery({
      queryKey: ['probe'],
      queryFn: () => Promise.reject(new Error('Could not reach Aran')),
    }).catch((e: unknown) => (e as Error).message)
    // A paused query never settles; one that ran has settled well inside a tick.
    const settled = await Promise.race([outcome, new Promise((r) => setTimeout(() => r('still paused'), 50))])
    expect(settled).toBe('Could not reach Aran')
    offline.clear()
  })

  it('still runs a write', async () => {
    onlineManager.setOnline(false)
    const offline = createQueryClient()
    const write = vi.fn(async () => 'written')
    const observer = new MutationObserver(offline, { mutationFn: write })
    const settled = await Promise.race([observer.mutate(), new Promise((r) => setTimeout(() => r('still paused'), 50))])
    expect(settled).toBe('written')
    offline.clear()
  })
})
