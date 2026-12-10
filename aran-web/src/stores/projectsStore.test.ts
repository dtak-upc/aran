import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The project list's loads (UI Tier C7, J8-F18): every page asks for it on mount, and each used
 * to blank its project list — or gate its Register button — for a round trip it had already paid.
 * The list now reads through the app's query cache: a re-read keeps what is on screen, and asks
 * made at once share one request. `fetch` is stubbed, as `api.test.ts` does.
 */

vi.mock('@/services/keycloak', () => ({ ensureFreshToken: async () => 'token', tokenParsed: () => undefined }))

const { useProjectsStore } = await import('./projectsStore')
const { queryClient } = await import('@/services/queryClient')

const fetchMock = vi.fn()
const projectsAnswer = (body: unknown, status = 200) =>
  fetchMock.mockImplementation(async () => new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json' },
  }))

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
  queryClient.clear()
  useProjectsStore.setState({ projects: [], status: 'idle', loading: false, loadError: null, error: null, activeProjectId: null })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('useProjectsStore.load', () => {
  it('a re-read of a list already on screen keeps it there, status "ready" throughout', async () => {
    projectsAnswer([{ id: 'p1', name: 'papers' }])
    await useProjectsStore.getState().load()
    expect(useProjectsStore.getState().status).toBe('ready')

    const statuses: string[] = []
    const stop = useProjectsStore.subscribe((s) => statuses.push(s.status))
    projectsAnswer([{ id: 'p1', name: 'papers' }, { id: 'p2', name: 'health' }])
    await useProjectsStore.getState().load()
    stop()

    expect(statuses).not.toContain('loading')
    expect(useProjectsStore.getState().projects.map((p) => p.name)).toEqual(['papers', 'health'])
  })

  it('two asks at once — the top bar and the page — share one request', async () => {
    projectsAnswer([{ id: 'p1', name: 'papers' }])
    await Promise.all([useProjectsStore.getState().load(), useProjectsStore.getState().load()])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('someone in exactly one project has it chosen for them; with several, nothing is chosen', async () => {
    projectsAnswer([{ id: 'p1', name: 'papers' }, { id: 'p2', name: 'health' }])
    await useProjectsStore.getState().load()
    expect(useProjectsStore.getState().activeProjectId).toBeNull()

    queryClient.clear()
    projectsAnswer([{ id: 'p1', name: 'papers' }])
    await useProjectsStore.getState().load()
    expect(useProjectsStore.getState().activeProjectId).toBe('p1')
  })

  it('a choice already made stands, even beside a single project', async () => {
    useProjectsStore.setState({ activeProjectId: 'p2' })
    projectsAnswer([{ id: 'p1', name: 'papers' }, { id: 'p2', name: 'health' }])
    await useProjectsStore.getState().load()
    expect(useProjectsStore.getState().activeProjectId).toBe('p2')
  })

  it('the first read is "loading", and a failure is "error" — never an empty list', async () => {
    projectsAnswer({ title: 'Internal Server Error', detail: 'the registry is down' }, 500)
    const pending = useProjectsStore.getState().load()
    expect(useProjectsStore.getState().status).toBe('loading')
    expect(await pending).toEqual({ ok: false, error: expect.anything() })
    expect(useProjectsStore.getState().status).toBe('error')
    expect(useProjectsStore.getState().error).toBe('the registry is down')
  })
})

describe('useProjectsStore.create', () => {
  const created = { id: 'p9', name: 'Sales', handle: 'sales' }

  it('a create with no definite answer reads the list again: the project may exist all the same', async () => {
    // The POST reaches the server and its answer is lost; the list then holds the project.
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') throw new TypeError('Failed to fetch')
      return new Response(JSON.stringify([created]), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    await expect(useProjectsStore.getState().create('Sales', '', '#fff', 'PRIVATE')).rejects.toBeTruthy()
    await vi.waitFor(() => expect(useProjectsStore.getState().projects).toEqual([created]))
  })

  it('a refusal is an answer: nothing is read again', async () => {
    fetchMock.mockImplementation(async () => new Response(
      JSON.stringify({ status: 400, title: 'Bad Request', detail: 'name: must not be blank' }),
      { status: 400, headers: { 'Content-Type': 'application/problem+json' } },
    ))
    await expect(useProjectsStore.getState().create('', '', '#fff', 'PRIVATE')).rejects.toBeTruthy()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
