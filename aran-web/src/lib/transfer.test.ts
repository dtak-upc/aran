import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  bytesLabel, canSaveToFile, chooseSaveFile, contentLength, leftoverFileNote, readBody, saveBlob, transferLabel,
  transferPercent, writeToFile, type FileWritable, type SaveTarget, type TransferProgress,
} from './transfer'

/** A response whose body arrives in the given chunks, one per read — what a streamed export is. */
function streamed(chunks: string[], headers: Record<string, string> = {}, signal?: AbortSignal): Response {
  const enc = new TextEncoder()
  let i = 0
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (signal?.aborted) {
        controller.error(Object.assign(new Error('aborted'), { name: 'AbortError' }))
        return
      }
      if (i < chunks.length) controller.enqueue(enc.encode(chunks[i++]))
      else controller.close()
    },
  })
  return new Response(body, { status: 200, headers })
}

describe('bytesLabel — what a transfer says it moved', () => {
  it.each([
    [0, '0 B'], [999, '999 B'], [1024, '1.0 KB'], [12.3 * 1024 * 1024, '12.3 MB'], [2 * 1024 ** 3, '2.0 GB'],
  ])('%d bytes read %s', (n, label) => expect(bytesLabel(n)).toBe(label))
})

describe('transferPercent / transferLabel', () => {
  it('is a percentage of a known total, never past 100, and nothing at all without one', () => {
    expect(transferPercent({ loaded: 50, total: 200 })).toBe(25)
    expect(transferPercent({ loaded: 999, total: 200 })).toBe(100)
    expect(transferPercent({ loaded: 50, total: null })).toBeNull()
    expect(transferPercent({ loaded: 0, total: 0 })).toBeNull()
  })

  it('says the bytes and the share, or only the bytes when the size is not known', () => {
    const base: TransferProgress = { phase: 'receiving', loaded: 5 * 1024 * 1024, total: 20 * 1024 * 1024 }
    expect(transferLabel(base)).toBe('5.0 MB of 20.0 MB (25%)')
    expect(transferLabel({ ...base, total: null })).toBe('5.0 MB')
  })

  it('names the phases that move no bytes', () => {
    expect(transferLabel({ phase: 'preparing', loaded: 0, total: null })).toBe('waiting for the server')
    expect(transferLabel({ phase: 'processing', loaded: 10, total: 10 })).toMatch(/all sent/)
  })
})

describe('contentLength — a size, or nothing', () => {
  const res = (headers: Record<string, string>) => new Response('x', { headers })
  it('reads a plain count', () => expect(contentLength(res({ 'Content-Length': '1234' }))).toBe(1234))
  it('is null when absent or not a count', () => {
    expect(contentLength(res({}))).toBeNull()
    expect(contentLength(res({ 'Content-Length': 'lots' }))).toBeNull()
  })
  it('is null for an encoded body: the stream yields decoded bytes, so the length would be passed', () => {
    expect(contentLength(res({ 'Content-Length': '100', 'Content-Encoding': 'gzip' }))).toBeNull()
    expect(contentLength(res({ 'Content-Length': '100', 'Content-Encoding': 'identity' }))).toBe(100)
  })
})

describe('readBody', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('reads the whole body, reporting bytes against the length the server announced', async () => {
    const seen: TransferProgress[] = []
    const blob = await readBody(streamed(['abcd', 'efgh', 'ij'], { 'Content-Length': '10', 'Content-Type': 'text/csv' }), {
      onProgress: (p) => seen.push(p), rows: 3,
    })

    expect(await blob.text()).toBe('abcdefghij')
    expect(blob.type).toBe('text/csv')
    expect(seen[0]).toEqual({ phase: 'receiving', loaded: 0, total: 10, rows: 3 })
    expect(seen.at(-1)).toEqual({ phase: 'receiving', loaded: 10, total: 10, rows: 3 })
  })

  it('goes indeterminate rather than past 100% when more bytes arrive than were announced', async () => {
    const seen: TransferProgress[] = []
    vi.setSystemTime(0)
    const enc = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        vi.setSystemTime(Date.now() + 500)
        controller.enqueue(enc.encode('0123456789'))
        if (seen.length > 3) controller.close()
      },
    })
    await readBody(new Response(body, { headers: { 'Content-Length': '12' } }), { onProgress: (p) => seen.push(p) })
    const during = seen.filter((p) => p.loaded > 12)
    expect(during.length).toBeGreaterThan(0)
    expect(during.every((p) => p.total === null)).toBe(true)
  })

  it('does not render for every chunk: a burst of reads inside one interval is one update', async () => {
    const seen: TransferProgress[] = []
    vi.setSystemTime(1_000)
    await readBody(streamed(Array.from({ length: 50 }, () => 'x'), { 'Content-Length': '50' }), { onProgress: (p) => seen.push(p) })
    // The first and the last, nothing between: the clock never moved.
    expect(seen).toHaveLength(2)
  })

  it('a chunk inside the interval is still shown when the interval ends — a stall after a burst shows the burst', async () => {
    vi.setSystemTime(1_000)
    const seen: TransferProgress[] = []
    const enc = new TextEncoder()
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    let step = 0
    const body = new ReadableStream<Uint8Array>({
      async pull(c) {
        if (step === 0) c.enqueue(enc.encode('aa'))
        else if (step === 1) c.enqueue(enc.encode('bb'))
        else if (step === 2) { await held; c.enqueue(enc.encode('cc')) }
        else c.close()
        step += 1
      },
    })
    const read = readBody(new Response(body, { headers: { 'Content-Length': '6' } }), { onProgress: (p) => seen.push(p) })

    // The reads run on microtasks; let both early chunks land inside one interval, then stall.
    for (let i = 0; i < 20; i++) await Promise.resolve()
    expect(seen.map((p) => p.loaded)).toEqual([0])
    await vi.advanceTimersByTimeAsync(100)
    expect(seen.map((p) => p.loaded)).toEqual([0, 4])

    release()
    await vi.advanceTimersByTimeAsync(0)
    await read
    expect(seen.at(-1)).toMatchObject({ loaded: 6, total: 6 })
  })

  it('reports nothing once the read has ended: a pending trailing update dies with it', async () => {
    vi.setSystemTime(1_000)
    const seen: TransferProgress[] = []
    await readBody(streamed(['a', 'b'], { 'Content-Length': '2' }), { onProgress: (p) => seen.push(p) })
    const count = seen.length
    await vi.advanceTimersByTimeAsync(1_000)
    expect(seen).toHaveLength(count)
  })

  it('a stop does not wait on a body that never errors: the signal ends the read itself', async () => {
    vi.useRealTimers()
    const enc = new TextEncoder()
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      pull(c) { c.enqueue(enc.encode('a')); return new Promise<void>(() => {}) }, // the second read never answers
      cancel() { cancelled = true },
    })
    const ctl = new AbortController()
    const read = readBody(new Response(body), { signal: ctl.signal })
    setTimeout(() => ctl.abort(), 10)

    await expect(read).rejects.toMatchObject({ name: 'AbortError' })
    expect(cancelled).toBe(true)
  })

  it('a signal already aborted reads nothing', async () => {
    vi.useRealTimers()
    const ctl = new AbortController()
    ctl.abort()
    await expect(readBody(streamed(['a']), { signal: ctl.signal })).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('rejects when the read is aborted part-way, so the caller can say it stopped', async () => {
    const ctl = new AbortController()
    const res = streamed(['a', 'b', 'c'], {}, ctl.signal)
    ctl.abort()
    await expect(readBody(res)).rejects.toMatchObject({ name: 'AbortError' })
  })
})

describe('saveBlob', () => {
  it('starts the browser download with an anchor and cleans the object URL up after it', () => {
    vi.useFakeTimers()
    const click = vi.fn()
    const anchor: Record<string, unknown> = { click, remove: vi.fn() }
    const appended: unknown[] = []
    vi.stubGlobal('document', { createElement: () => anchor, body: { appendChild: (a: unknown) => appended.push(a) } })
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x')
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    saveBlob(new Blob(['a']), 'out.csv')

    expect(anchor.href).toBe('blob:x')
    expect(anchor.download).toBe('out.csv')
    expect(appended).toEqual([anchor])
    expect(click).toHaveBeenCalledOnce()
    expect(revoke).not.toHaveBeenCalled()
    vi.advanceTimersByTime(10_000)
    expect(revoke).toHaveBeenCalledWith('blob:x')

    create.mockRestore()
    revoke.mockRestore()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })
})

/** A file target recording what was written, and whether it was committed or discarded. */
function target() {
  const log = { written: [] as string[], closed: false, aborted: false, opened: false }
  const dec = new TextDecoder()
  const writable: FileWritable = {
    write: async (d) => { log.written.push(dec.decode(d)) },
    close: async () => { log.closed = true },
    abort: async () => { log.aborted = true },
  }
  const t: SaveTarget = { name: 'out.csv', createWritable: async () => { log.opened = true; return writable } }
  return { t, log }
}

// Tier D review: Chromium's save picker creates (or empties) the chosen file as soon as it resolves,
// so "a stopped or failed export leaves the file you picked as it was" was false.
describe('leftoverFileNote — what an unfinished file export leaves behind', () => {
  it('says the file exists, may be empty or partial, and is the person\'s to delete', () => {
    expect(leftoverFileNote('orders.csv')).toBe(
      'The browser created orders.csv when you picked it, so it is left there empty or partial — delete it yourself.')
  })
})

describe('writeToFile — straight to the chosen file, holding nothing', () => {
  it('writes each chunk as it arrives and commits only at the end', async () => {
    const { t, log } = target()
    const seen: TransferProgress[] = []
    await writeToFile(streamed(['ab', 'cd'], { 'Content-Length': '4' }), t, { onProgress: (p) => seen.push(p), rows: 2 })

    expect(log.written).toEqual(['ab', 'cd'])
    expect(log.closed).toBe(true)
    expect(log.aborted).toBe(false)
    expect(seen.at(-1)).toMatchObject({ loaded: 4, total: 4, rows: 2 })
  })

  it('aborts the writable when the download is stopped, so no part of the body is committed', async () => {
    const { t, log } = target()
    const ctl = new AbortController()
    const res = streamed(['ab', 'cd'], {}, ctl.signal)
    ctl.abort()

    await expect(writeToFile(res, t)).rejects.toMatchObject({ name: 'AbortError' })

    expect(log.aborted).toBe(true)
    expect(log.closed).toBe(false)
  })

  it('a stop ends a write that is waiting on a body that never errors, and discards the file', async () => {
    const { t, log } = target()
    const enc = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      pull(c) { c.enqueue(enc.encode('a')); return new Promise<void>(() => {}) },
    })
    const ctl = new AbortController()
    const write = writeToFile(new Response(body), t, { signal: ctl.signal })
    setTimeout(() => ctl.abort(), 10)

    await expect(write).rejects.toMatchObject({ name: 'AbortError' })
    expect(log.aborted).toBe(true)
    expect(log.closed).toBe(false)
  })

  it('aborts when the disk refuses a write, and reports that failure rather than the abort', async () => {
    const { log } = target()
    const failing: SaveTarget = {
      name: 'out.csv',
      createWritable: async () => ({
        write: async () => { throw new Error('disk full') },
        close: async () => { log.closed = true },
        abort: async () => { log.aborted = true },
      }),
    }
    await expect(writeToFile(streamed(['ab']), failing)).rejects.toThrow('disk full')
    expect(log.aborted).toBe(true)
  })
})

describe('chooseSaveFile', () => {
  it('is unavailable where the browser has no picker, and says so without throwing', async () => {
    expect(canSaveToFile({})).toBe(false)
    expect(await chooseSaveFile({ suggestedName: 'a.csv', description: 'CSV', mime: 'text/csv', extension: '.csv' }, {})).toBeNull()
  })

  it('asks for the name and type, and returns the chosen target', async () => {
    const chosen: SaveTarget = { name: 'picked.csv', createWritable: async () => target().t.createWritable() }
    const showSaveFilePicker = vi.fn(async () => chosen)
    expect(canSaveToFile({ showSaveFilePicker })).toBe(true)

    const got = await chooseSaveFile({ suggestedName: 'a.csv', description: 'CSV', mime: 'text/csv', extension: '.csv' }, { showSaveFilePicker })

    expect(got).toBe(chosen)
    expect(showSaveFilePicker).toHaveBeenCalledWith({
      suggestedName: 'a.csv', types: [{ description: 'CSV', accept: { 'text/csv': ['.csv'] } }],
    })
  })

  it('a closed picker is a choice, not a failure: null', async () => {
    const showSaveFilePicker = vi.fn(async () => { throw Object.assign(new Error('The user aborted a request.'), { name: 'AbortError' }) })
    expect(await chooseSaveFile({ suggestedName: 'a.csv', description: 'CSV', mime: 'text/csv', extension: '.csv' }, { showSaveFilePicker })).toBeNull()
  })

  it('any other picker failure surfaces', async () => {
    const showSaveFilePicker = vi.fn(async () => { throw Object.assign(new Error('blocked'), { name: 'SecurityError' }) })
    await expect(chooseSaveFile({ suggestedName: 'a.csv', description: 'CSV', mime: 'text/csv', extension: '.csv' }, { showSaveFilePicker }))
      .rejects.toThrow('blocked')
  })
})
