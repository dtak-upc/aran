import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ServerChange } from './serverChanges'
import type { TransferProgress, FileWritable, SaveTarget } from '@/lib/transfer'
import { FakeXhr } from '@/test/fakeXhr'

/**
 * UI Tier D5 (audit J8-F21): an upload shows how far it got and can be abandoned; an export shows
 * its progress, can be stopped waiting for, and can stream to a file the person chose instead of
 * being held in the tab. Driven through the real client with `fetch` and `XMLHttpRequest` stubbed.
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
  FakeXhr.install()
  heard.length = 0
  const { onServerChange } = await import('./serverChanges')
  stopListening = onServerChange((change) => heard.push(change))
})

afterEach(() => {
  stopListening()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

const created = { id: 'd-1', repositoryId: 'r', name: 'acm.csv', description: '', bootstrapJobId: 'j-1' }
const file = () => new File(['id\n1\n2\n'], 'acm.csv')

describe('an upload over XHR', () => {
  it('reports the bytes sent, then that the server is working once the last one is out, and resolves with the dataset', async () => {
    const { api } = await import('./api')
    const seen: TransferProgress[] = []
    const upload = api.createDatasetWithFile('p', 'r', { name: 'acm.csv', description: '' }, file(), { onProgress: (p) => seen.push(p) })
    await settle()

    const xhr = FakeXhr.last
    expect(xhr.method).toBe('POST')
    expect(xhr.url).toBe('/api/projects/p/repositories/r/datasets')
    expect(xhr.requestHeaders.Authorization).toBe('Bearer token')
    expect(xhr.requestHeaders['X-Correlation-ID']).toBeTruthy()
    expect(xhr.body).toBeInstanceOf(FormData)

    xhr.progress(1_000, 4_000)
    xhr.progress(4_000, 4_000)
    xhr.uploaded()
    xhr.respond(201, JSON.stringify(created), { 'Content-Type': 'application/json' })

    await expect(upload).resolves.toEqual(created)
    expect(seen).toEqual([
      { phase: 'sending', loaded: 1_000, total: 4_000 },
      { phase: 'sending', loaded: 4_000, total: 4_000 },
      { phase: 'processing', loaded: 4_000, total: 4_000 },
    ])
    expect(heard).toEqual(['sources'])
  })

  it('an unknown length is reported as no total, never as zero', async () => {
    const { api } = await import('./api')
    const seen: TransferProgress[] = []
    const upload = api.uploadDatasetVersion('p', 'r', 'd', file(), { onProgress: (p) => seen.push(p) })
    await settle()
    FakeXhr.last.progress(500, 0, false)
    FakeXhr.last.respond(202, '{"jobId":"j"}')
    await upload
    expect(seen[0]).toEqual({ phase: 'sending', loaded: 500, total: null })
  })

  it('a 413 says the upload limit and the way round it, whatever the server or a proxy wrote', async () => {
    const { api } = await import('./api')
    const { UPLOAD_TOO_LARGE } = await import('@/lib/uploadLimit')
    const upload = api.uploadDatasetVersion('p', 'r', 'd', file()).catch((e: unknown) => e)
    await settle()
    FakeXhr.last.respond(413, '<html><body>413 Request Entity Too Large</body></html>', { 'Content-Type': 'text/html' })
    const err = (await upload) as { status: number; message: string }
    expect(err.status).toBe(413)
    expect(err.message).toBe(UPLOAD_TOO_LARGE)
  })

  it('a dropped connection is a network error, and may have landed: announced now and again later', async () => {
    const { api, LATE_WRITE_REREAD_MS } = await import('./api')
    const upload = api.createDatasetWithFile('p', 'r', { name: 'a', description: '' }, file()).catch((e: unknown) => e)
    await settle()
    FakeXhr.last.failNetwork()

    expect(((await upload) as { kind: string }).kind).toBe('network')
    expect(heard).toEqual(['sources'])
    await vi.advanceTimersByTimeAsync(LATE_WRITE_REREAD_MS)
    expect(heard).toEqual(['sources', 'sources'])
  })

  it('abandoned while the bytes are still going out: cancelled, nothing registered, nothing announced', async () => {
    const { api } = await import('./api')
    const ctl = new AbortController()
    const upload = api.createDatasetWithFile('p', 'r', { name: 'a', description: '' }, file(), { signal: ctl.signal }).catch((e: unknown) => e)
    await settle()
    FakeXhr.last.progress(100, 4_000)

    ctl.abort()

    const err = (await upload) as { kind: string; mayStillBeRunning: boolean; message: string }
    expect(FakeXhr.last.aborted).toBe(true)
    expect(err.kind).toBe('cancelled')
    expect(err.mayStillBeRunning).toBe(false)
    expect(err.message).toMatch(/nothing changed/i)
    expect(heard).toEqual([])
  })

  it('abandoned after the last byte went out: the server may still finish it, so it says so and re-reads', async () => {
    const { api, LATE_WRITE_REREAD_MS } = await import('./api')
    const ctl = new AbortController()
    const upload = api.createDatasetWithFile('p', 'r', { name: 'a', description: '' }, file(), { signal: ctl.signal }).catch((e: unknown) => e)
    await settle()
    FakeXhr.last.progress(4_000, 4_000)
    FakeXhr.last.uploaded()

    ctl.abort()

    const err = (await upload) as { kind: string; mayStillBeRunning: boolean; message: string }
    expect(err.kind).toBe('cancelled')
    expect(err.mayStillBeRunning).toBe(true)
    expect(err.message).toMatch(/may still/i)
    expect(heard).toEqual(['sources'])
    await vi.advanceTimersByTimeAsync(LATE_WRITE_REREAD_MS)
    expect(heard).toEqual(['sources', 'sources'])
  })

  it('a signal already aborted sends nothing', async () => {
    const { api } = await import('./api')
    const ctl = new AbortController()
    ctl.abort()
    const err = await api.createDatasetWithFile('p', 'r', { name: 'a', description: '' }, file(), { signal: ctl.signal }).catch((e: unknown) => e)
    expect((err as { kind: string }).kind).toBe('cancelled')
    expect(FakeXhr.instances).toHaveLength(0)
  })
})

// ── downloads ────────────────────────────────────────────────────────────────────────────────

/** A body that arrives in chunks, with the headers an export carries. */
function exported(chunks: string[], headers: Record<string, string> = {}): Response {
  const enc = new TextEncoder()
  let i = 0
  return new Response(new ReadableStream<Uint8Array>({
    pull(c) { if (i < chunks.length) c.enqueue(enc.encode(chunks[i++])); else c.close() },
  }), { status: 200, headers: { 'Content-Type': 'text/csv', ...headers } })
}

function stubDownload() {
  vi.stubGlobal('document', { createElement: () => ({ click() {}, remove() {} }), body: { appendChild() {} } })
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
}

describe('api.exportOql — progress, stop, and where it lands', () => {
  it('reports the rows the server counted and the bytes against its Content-Length, then hands the browser the file', async () => {
    stubDownload()
    fetchMock.mockResolvedValue(exported(['a\n', '1\n', '2\n'], { 'X-Aran-Row-Count': '2', 'Content-Length': '6' }))
    const { api } = await import('./api')
    const seen: TransferProgress[] = []

    const rows = await api.exportOql('p1', 'SELECT A.x FROM A', 'csv', { onProgress: (p) => seen.push(p) })

    expect(rows).toBe(2)
    // The statement runs over one project's schema, which the request names.
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toEqual({ projectId: 'p1', oql: 'SELECT A.x FROM A', format: 'CSV' })
    // The query runs before the server answers: nothing has moved, and nothing is promised.
    expect(seen[0]).toEqual({ phase: 'preparing', loaded: 0, total: null })
    expect(seen[1]).toEqual({ phase: 'receiving', loaded: 0, total: 6, rows: 2 })
    expect(seen.at(-1)).toMatchObject({ phase: 'receiving', loaded: 6, total: 6, rows: 2 })
    expect(URL.createObjectURL).toHaveBeenCalledOnce()
  })

  it('stopping while the server is still running the query ends the wait as cancelled, not as a failure', async () => {
    fetchMock.mockImplementation((_url: string, init: RequestInit) => new Promise((_, reject) => {
      init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
    }))
    const { api } = await import('./api')
    const ctl = new AbortController()
    const run = api.exportOql('p1', 'SELECT A.x FROM A', 'csv', { signal: ctl.signal }).catch((e: unknown) => e)
    await settle()

    ctl.abort()

    const err = (await run) as { kind: string; message: string }
    expect(err.kind).toBe('cancelled')
    expect(err.message).toMatch(/stopped waiting/i)
  })

  it('stopping part-way through the body is the same', async () => {
    const ctl = new AbortController()
    const enc = new TextEncoder()
    fetchMock.mockResolvedValue(new Response(new ReadableStream<Uint8Array>({
      pull(c) {
        c.enqueue(enc.encode('x'))
        ctl.abort()
        c.error(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      },
    }), { headers: { 'Content-Type': 'text/csv' } }))
    stubDownload()
    const { api } = await import('./api')

    const err = (await api.exportOql('p1', 'SELECT A.x FROM A', 'csv', { signal: ctl.signal }).catch((e: unknown) => e)) as { kind: string }

    expect(err.kind).toBe('cancelled')
    expect(URL.createObjectURL).not.toHaveBeenCalled()
  })

  it('streams into the file the person chose when given one — no Blob, no anchor — and returns the rows', async () => {
    fetchMock.mockResolvedValue(exported(['a\n', '1\n'], { 'X-Aran-Row-Count': '1', 'Content-Length': '4' }))
    const written: string[] = []
    let closed = false
    const dec = new TextDecoder()
    const writable: FileWritable = {
      write: async (d) => { written.push(dec.decode(d)) },
      close: async () => { closed = true },
      abort: async () => {},
    }
    const target: SaveTarget = { name: 'out.csv', createWritable: async () => writable }
    const create = vi.spyOn(URL, 'createObjectURL')
    const { api } = await import('./api')

    const rows = await api.exportOql('p1', 'SELECT A.x FROM A', 'csv', { saveTo: target })

    expect(rows).toBe(1)
    expect(written.join('')).toBe('a\n1\n')
    expect(closed).toBe(true)
    expect(create).not.toHaveBeenCalled()
  })

  // Tier D review: the picked file already exists when a stop comes (the picker created it), so the
  // message cannot say nothing was saved; the workbench adds what is left of it.
  it('stopping a download into a picked file does not claim nothing was saved', async () => {
    const ctl = new AbortController()
    const enc = new TextEncoder()
    fetchMock.mockResolvedValue(new Response(new ReadableStream<Uint8Array>({
      pull(c) {
        c.enqueue(enc.encode('x'))
        ctl.abort()
        c.error(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      },
    }), { headers: { 'Content-Type': 'text/csv' } }))
    const writable: FileWritable = { write: async () => {}, close: async () => {}, abort: async () => {} }
    const { api } = await import('./api')

    const err = (await api.exportOql('p1', 'SELECT A.x FROM A', 'csv', {
      signal: ctl.signal, saveTo: { name: 'out.csv', createWritable: async () => writable },
    }).catch((e: unknown) => e)) as { kind: string; message: string }

    expect(err.kind).toBe('cancelled')
    expect(err.message).toBe('Download stopped.')
  })

  it('a refused export (a bad query) writes nothing to the chosen file', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ title: 'Bad Request', detail: 'Unknown class: Nope', status: 400 }), { status: 400 }))
    const createWritable = vi.fn()
    const { api } = await import('./api')

    const err = (await api.exportOql('p1', 'SELECT Nope.x FROM Nope', 'csv', { saveTo: { name: 'out.csv', createWritable } }).catch((e: unknown) => e)) as { message: string }

    expect(err.message).toMatch(/Unknown class/)
    expect(createWritable).not.toHaveBeenCalled()
  })
})

describe('api.downloadProductSnapshot — progress and stop', () => {
  it('reports the bytes against Content-Length and can be stopped', async () => {
    stubDownload()
    fetchMock.mockResolvedValue(exported(['PAR1', 'xxxx'], { 'Content-Length': '8', 'Content-Type': 'application/octet-stream' }))
    const { api } = await import('./api')
    const seen: TransferProgress[] = []

    await api.downloadProductSnapshot('prod', 'snap', 'orders.parquet', { onProgress: (p) => seen.push(p) })

    expect(seen.at(-1)).toMatchObject({ loaded: 8, total: 8 })
    expect(String(fetchMock.mock.calls[0][0])).toContain('/api/iceberg/files/prod/snap/data/data.parquet')
  })

  it('a stopped download is cancelled, not a failure', async () => {
    fetchMock.mockImplementation((_url: string, init: RequestInit) => new Promise((_, reject) => {
      init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
    }))
    const { api } = await import('./api')
    const ctl = new AbortController()
    const run = api.downloadProductSnapshot('prod', 'snap', 'o.parquet', { signal: ctl.signal }).catch((e: unknown) => e)
    await settle()
    ctl.abort()
    expect(((await run) as { kind: string }).kind).toBe('cancelled')
  })

  // Tier D merge review: the file route is egress-metered (IcebergFileController), so a tenant over
  // its monthly egress is refused here first — and this path built its own ApiError, which showed
  // the detail written for logs and dropped the correlation id the request had just sent.
  it('a licence refusal reads as the licence sentence and keeps the correlation id', async () => {
    const detail = "license limit 'maxMonthlyEgressBytes' exceeded: 54760833024 / 53687091200"
    // The Iceberg routes answer the Iceberg REST error body, the problem's members beside its three.
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: {
      message: detail, type: 'PaymentRequired', code: 402, errorCode: 'LICENSE_LIMIT_EXCEEDED',
      limit: 'maxMonthlyEgressBytes', currentUsage: 51 * 1024 ** 3, maxAllowed: 50 * 1024 ** 3,
    } }), { status: 402, headers: { 'Content-Type': 'application/json' } }))
    const { api } = await import('./api')

    const err = (await api.downloadProductSnapshot('prod', 'snap', 'o.parquet').catch((e: unknown) => e)) as {
      kind: string; message: string; correlationId?: string; problem?: { detail?: string }
    }

    expect(err.kind).toBe('licence')
    expect(err.message).toMatch(/^Your organization has sent .+ in the last 30 days/)
    expect(err.problem?.detail).toBe(detail)
    const sent = ((fetchMock.mock.calls[0][1] as RequestInit).headers as Record<string, string>)['X-Correlation-ID']
    expect(sent).toBeTruthy()
    expect(err.correlationId).toBe(sent)
  })

  it('a lake outage reads as the server\'s sentence from the Iceberg error body', async () => {
    const sentence = 'The lake storage service is not reachable right now. Try again shortly.'
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: {
      message: sentence, type: 'ServiceUnavailableException', code: 503,
      errorCode: 'DEPENDENCY_UNAVAILABLE', component: 'LAKE',
    } }), { status: 503, headers: { 'Content-Type': 'application/json' } }))
    const { api } = await import('./api')

    const err = (await api.downloadProductSnapshot('prod', 'snap', 'o.parquet').catch((e: unknown) => e)) as {
      message: string; errorCode: string | null; status: number
    }

    expect(err.status).toBe(503)
    expect(err.message).toBe(sentence)
    expect(err.errorCode).toBe('DEPENDENCY_UNAVAILABLE')
  })

  it('a snapshot no longer served is a 404 with the id the server echoed, for the page to explain', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 404, headers: { 'X-Correlation-ID': 'corr-404' } }))
    const { api } = await import('./api')

    const err = (await api.downloadProductSnapshot('prod', 'old', 'o.parquet').catch((e: unknown) => e)) as {
      status: number; kind: string; correlationId?: string
    }

    // productDoors.downloadFailure turns the status into "no longer served" for the page.
    expect(err.status).toBe(404)
    expect(err.kind).toBe('not-found')
    expect(err.correlationId).toBe('corr-404')
  })
})
