import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ServerChange } from './serverChanges'
import { FakeXhr } from '@/test/fakeXhr'

/**
 * UI Tier C7: `api.ts` announces what a write changed, so the query cache re-reads every view
 * that lists it — whichever view made the write (J8-F18: a promote made from Schema versions left
 * the workbench offering the previous version's classes). Driven through the real client with
 * `fetch` stubbed, as `api.test.ts` does.
 */

vi.mock('./keycloak', () => ({
  ensureFreshToken: async () => 'token',
  tokenParsed: () => undefined,
}))

const fetchMock = vi.fn()
const heard: ServerChange[] = []
let stopListening: () => void = () => {}

beforeEach(async () => {
  vi.useFakeTimers()
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  heard.length = 0
  const { onServerChange } = await import('./serverChanges')
  stopListening = onServerChange((change) => heard.push(change))
})

afterEach(() => {
  stopListening()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** Every call answers `status` with a fresh body (a Response body can be read once). */
const answer = (status: number, body: unknown = {}) =>
  fetchMock.mockImplementation(async () => new Response(status === 204 ? null : JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json' },
  }))

type Api = typeof import('./api').api

describe('a write announces what it changed, once it has landed', () => {
  it.each<[string, (a: Api) => Promise<unknown>, ServerChange]>([
    ['a promote', (a) => a.promoteDraft('v4'), 'schema'],
    ['a model run promote', (a) => a.promoteModelRun('p', 'run-1'), 'schema'],
    ['a rollback', (a) => a.rollbackSchemaVersion('v2'), 'schema'],
    ['a repository registered', (a) => a.createRepository('p', { type: 'FILE_SYSTEM', name: 'uploads', description: '' }), 'sources'],
    ['a repository deleted', (a) => a.deleteRepository('p', 'r'), 'sources'],
    ['a dataset deleted', (a) => a.deleteDataset('p', 'r', 'd'), 'sources'],
    ['a table imported', (a) => a.importDatasetFromTable('p', 'r', 'orders'), 'sources'],
    // Enrolment moves whether queries read a dataset yet, which the dataset list carries.
    ['a dataset enrolled in the model', (a) => a.addModelSource('p', 'd'), 'sources'],
    ['a dataset removed from the model', (a) => a.removeModelSource('p', 'd'), 'sources'],
    ['a product deleted', (a) => a.deleteProduct('p', 'prod'), 'products'],
  ])('%s → %s', async (_what, call, change) => {
    answer(200, {})
    const { api } = await import('./api')
    await call(api)
    expect(heard).toEqual([change])
  })

  it('an upload, which bypasses the request helper, announces too', async () => {
    // Over XMLHttpRequest, for upload progress and abort (D5).
    FakeXhr.install()
    FakeXhr.answer = () => ({ status: 201, body: JSON.stringify({ id: 'd', repositoryId: 'r', name: 'acm.csv', description: '', bootstrapJobId: 'j' }) })
    const { api } = await import('./api')
    await api.createDatasetWithFile('p', 'r', { name: 'acm.csv', description: '' }, new File(['a,b'], 'acm.csv'))
    expect(heard).toEqual(['sources'])
  })

  it('a refused write changed nothing, and says nothing', async () => {
    answer(409, { title: 'Conflict', detail: 'another project compiled these classes' })
    const { api } = await import('./api')
    await expect(api.promoteDraft('v4')).rejects.toThrow('another project compiled these classes')
    expect(heard).toEqual([])
  })

  it('a read says nothing', async () => {
    answer(200, [])
    const { api } = await import('./api')
    await api.listVisibleDatasets()
    await api.listSchemaVersions('p1')
    expect(heard).toEqual([])
  })

  it('a write that outlived its deadline is announced at once, and again a while later, since it may land after either', async () => {
    fetchMock.mockImplementation((_url: string, init: RequestInit) => new Promise((_, reject) => {
      init.signal?.addEventListener('abort', () =>
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
    }))
    const { api, DEADLINES, LATE_WRITE_REREAD_MS } = await import('./api')
    const outcome = api.promoteDraft('v4').catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(DEADLINES.long)
    const err = (await outcome) as { mayStillBeRunning: boolean }
    expect(err.mayStillBeRunning).toBe(true)
    expect(heard, 'at the timeout: whatever already committed is read now').toEqual(['schema'])

    // A promote that commits a few seconds after the page stopped waiting is after the first
    // re-read; the second one reads it.
    await vi.advanceTimersByTimeAsync(LATE_WRITE_REREAD_MS - 1)
    expect(heard).toEqual(['schema'])
    await vi.advanceTimersByTimeAsync(1)
    expect(heard).toEqual(['schema', 'schema'])
  })

  it.each<[string, () => void]>([
    ['a 502 from a proxy in front of the server', () => answer(502, { title: 'Bad Gateway' })],
    ['a 500 the server answered', () => answer(500, { title: 'Internal Server Error' })],
    ['no answer at all (the connection dropped)', () => fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))],
  ])('a write whose outcome this tab cannot know — %s — is announced too, at once and again later', async (_what, arrange) => {
    arrange()
    const { api, LATE_WRITE_REREAD_MS } = await import('./api')
    await expect(api.deleteRepository('p', 'r')).rejects.toBeInstanceOf(Error)
    expect(heard).toEqual(['sources'])
    await vi.advanceTimersByTimeAsync(LATE_WRITE_REREAD_MS)
    expect(heard).toEqual(['sources', 'sources'])
  })

  it('an upload whose outcome this tab cannot know is announced too', async () => {
    FakeXhr.install()
    FakeXhr.answer = () => ({ status: 504, body: JSON.stringify({ title: 'Gateway Timeout' }) })
    const { api } = await import('./api')
    await expect(api.createDatasetWithFile('p', 'r', { name: 'acm.csv', description: '' }, new File(['a,b'], 'acm.csv')))
      .rejects.toBeInstanceOf(Error)
    expect(heard).toEqual(['sources'])
  })

  it('a refusal is definite — a 4xx changed nothing — and nothing is announced later either', async () => {
    answer(400, { title: 'Bad Request', detail: 'name is required' })
    const { api, LATE_WRITE_REREAD_MS } = await import('./api')
    await expect(api.createRepository('p', { type: 'FILE_SYSTEM', name: '', description: '' })).rejects.toThrow('name is required')
    await vi.advanceTimersByTimeAsync(LATE_WRITE_REREAD_MS)
    expect(heard).toEqual([])
  })
})

describe('the workspace-wide lists (J8-F2)', () => {
  it('read GET /api/repositories and GET /api/datasets', async () => {
    answer(200, [])
    const { api } = await import('./api')
    await api.listVisibleRepositories()
    await api.listVisibleDatasets()
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/repositories', '/api/datasets'])
  })
})
