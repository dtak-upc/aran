import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The worksheet store's routes (W-B9) and a product's origin (W-B10), as the client sends them: a
 * save names the version it edited in `If-Match`, and a save made elsewhere since comes back as a
 * conflict the worksheet panel can branch on — never as a generic failure.
 */

vi.mock('./keycloak', () => ({
  ensureFreshToken: async () => 'token',
  tokenParsed: () => undefined,
}))

const fetchMock = vi.fn()

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const sent = (call = 0) => fetchMock.mock.calls[call][1] as RequestInit & { headers: Record<string, string> }
const body = { title: 'W', tabs: [{ id: 't1', title: 'Query 1', lang: 'oql' as const, oql: 'SELECT A.* FROM A', sql: '' }] }

describe('saved worksheets (W-B9)', () => {
  it('a save is a PUT that names the version it edited, as the ETag gave it', async () => {
    fetchMock.mockResolvedValue(json(200, { id: 'w1', version: 4 }))
    const { api } = await import('./api')

    await api.saveWorksheet('p1', 'w1', 3, body)

    expect(fetchMock.mock.calls[0][0]).toBe('/api/projects/p1/worksheets/w1')
    expect(sent().method).toBe('PUT')
    expect(sent().headers['If-Match']).toBe('"3"')
    expect(JSON.parse(sent().body as string)).toEqual(body)
  })

  it('a save made elsewhere since is a conflict carrying VERSION_CONFLICT', async () => {
    fetchMock.mockResolvedValue(json(409, {
      title: 'Conflict', status: 409, errorCode: 'VERSION_CONFLICT',
      detail: 'This worksheet was saved elsewhere after the version you opened (v3; it is now v4).',
    }))
    const { api } = await import('./api')

    const err = await api.saveWorksheet('p1', 'w1', 3, body).catch((e: unknown) => e) as {
      kind: string; errorCode: string | null; message: string
    }
    expect(err.kind).toBe('conflict')
    expect(err.errorCode).toBe('VERSION_CONFLICT')
    expect(err.message).toContain('it is now v4')
  })

  it('a delete names the version too, and a create sends no If-Match', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
    fetchMock.mockResolvedValueOnce(json(201, { id: 'w2', version: 1 }))
    const { api } = await import('./api')

    await api.deleteWorksheet('p1', 'w1', 7)
    await api.createWorksheet('p1', body)

    expect(sent(0).method).toBe('DELETE')
    expect(sent(0).headers['If-Match']).toBe('"7"')
    expect(sent(1).method).toBe('POST')
    expect(sent(1).headers['If-Match']).toBeUndefined()
  })
})

describe('a product records where it came from (W-B10)', () => {
  it('sends the worksheet and tab beside the definition', async () => {
    fetchMock.mockResolvedValue(json(201, { id: 'prod' }))
    const { api } = await import('./api')

    await api.createProduct('p1', { name: 'n', oql: 'SELECT A.* FROM A', originWorksheetId: 'w1', originTabId: 't1' })

    expect(JSON.parse(sent().body as string)).toMatchObject({ originWorksheetId: 'w1', originTabId: 't1' })
  })
})
