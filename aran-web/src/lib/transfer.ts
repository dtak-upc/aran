/**
 * Moving bytes between the browser and Aran: progress, abandonment, and where a download lands
 * (UI Tier D5, audit J8-F21).
 *
 * A 2 GB export used to be buffered whole in the tab before the browser's download began, and an
 * upload showed a spinner and could not be abandoned. The server already did its part — an export
 * runs the query to a file, then streams it with `Content-Length` and `X-Aran-Row-Count` — so this
 * is the client surfacing it:
 *
 * - **Progress** from what the transfer itself says: `XMLHttpRequest.upload.onprogress` for a
 *   send, `Content-Length` for a receive. A total is never guessed: with none, the bar is
 *   indeterminate and only the bytes so far are said.
 * - **Abandonment** through an `AbortSignal`. A person can stop *waiting*; that never cancels work
 *   the server has begun (D7), and the words say so.
 * - **Where a download lands.** The default hands the browser a Blob, which Chromium and Firefox
 *   page out of the JS heap (each chunk becomes its own Blob part the moment it arrives), so the
 *   tab's memory is not the file's size — but the whole file is held until the last byte. Where
 *   the File System Access API exists, `chooseSaveFile` + `writeToFile` stream straight to the
 *   chosen file instead and hold nothing. Never a lake URL: every byte comes from an Aran route.
 */

import { formatBytes } from './format'

export interface TransferProgress {
  /**
   * `preparing` — the server is working and no byte has moved (an export runs its query before it
   * answers); `sending` / `receiving` — bytes are moving; `processing` — every byte is sent and
   * the server is working on it (storing an upload, starting its bootstrap).
   */
  phase: 'preparing' | 'sending' | 'receiving' | 'processing'
  loaded: number
  /** Null when the size is not known: never a guessed total. */
  total: number | null
  /** The row count the server reported (`X-Aran-Row-Count`) for an export, once its headers arrived. */
  rows?: number | null
}

/**
 * "0 B", "12 KB", "12.3 MB" — binary steps, the unit a file manager shows. The one byte formatter
 * (`formatBytes`, D3), with a transfer's own zero: nothing moved yet is a real "0 B", not a dash.
 */
export function bytesLabel(n: number): string {
  return formatBytes(Math.max(0, n), { zero: '0 B' })
}

/** 0–100, or null when there is nothing to measure against (no total, or nothing to send). */
export function transferPercent(p: Pick<TransferProgress, 'loaded' | 'total'>): number | null {
  if (p.total === null || p.total <= 0) return null
  return Math.max(0, Math.min(100, Math.floor((p.loaded / p.total) * 100)))
}

/**
 * What the bar says in words: "12.3 MB of 40.0 MB (31%)", or just "12.3 MB" when the size is not
 * known. `processing` is no byte count at all — every byte is already there.
 */
export function transferLabel(p: TransferProgress): string {
  if (p.phase === 'preparing') return 'waiting for the server'
  if (p.phase === 'processing') return 'all sent — the server is storing it'
  const pct = transferPercent(p)
  return p.total !== null && pct !== null
    ? `${bytesLabel(p.loaded)} of ${bytesLabel(p.total)} (${pct}%)`
    : bytesLabel(p.loaded)
}

/**
 * The size a response says it has — or null when that cannot be trusted. A content-encoded
 * response (gzip) reports the encoded length while the stream yields decoded bytes, so a
 * percentage over it would pass 100; and anything but a plain count is not a size.
 */
export function contentLength(response: Response): number | null {
  const encoding = response.headers.get('Content-Encoding')?.trim().toLowerCase()
  if (encoding && encoding !== 'identity') return null
  const raw = response.headers.get('Content-Length')?.trim()
  return raw && /^\d+$/.test(raw) ? Number(raw) : null
}

/** At most this often: a fast link delivers thousands of chunks a second, and none of that is worth a render. */
const EMIT_EVERY_MS = 100

/**
 * Leading and trailing: the first update in an interval goes out at once, and the latest one inside
 * it follows when the interval ends — so a transfer that stalls right after a fast burst still shows
 * the burst instead of the update before it. `cancel` drops a pending trailing update; a read calls
 * it when it ends, so nothing is reported after the transfer is over.
 */
function throttled(onProgress: ((p: TransferProgress) => void) | undefined) {
  let last = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let pending: TransferProgress | null = null
  const cancel = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
    pending = null
  }
  const emit = (p: TransferProgress, force = false) => {
    if (!onProgress) return
    const now = Date.now()
    if (force || now - last >= EMIT_EVERY_MS) {
      cancel()
      last = now
      onProgress(p)
      return
    }
    pending = p
    timer ??= setTimeout(() => {
      timer = null
      const latest = pending
      pending = null
      if (latest) {
        last = Date.now()
        onProgress(latest)
      }
    }, EMIT_EVERY_MS - (now - last))
  }
  return Object.assign(emit, { cancel })
}

/**
 * The next chunk — or an `AbortError` the moment the signal fires. A browser's fetch errors its body
 * stream on abort by itself; a body that does not (a proxied or mocked one) would leave a stopped
 * download waiting for bytes that never come, so the stop does not depend on it.
 */
async function nextChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal | undefined,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (!signal) return reader.read()
  if (signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
  let onAbort: () => void = () => {}
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    return await Promise.race([reader.read(), aborted])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

/** A body's total, dropped the moment the bytes pass it (a proxy that re-encoded after all). */
function checkedTotal(loaded: number, total: number | null): number | null {
  return total !== null && loaded > total ? null : total
}

/**
 * Read a body's chunks to the end, handing each to `onChunk` before it is counted and reported.
 * Whatever fails, the reader is cancelled and the failure rethrown. Returns the bytes read and the
 * total still believed ({@link checkedTotal}).
 */
async function pump(
  body: ReadableStream<Uint8Array>,
  total: number | null,
  opts: { rows?: number | null; signal?: AbortSignal },
  emit: (p: TransferProgress) => void,
  onChunk: (chunk: Uint8Array) => void | Promise<void>,
): Promise<{ loaded: number; total: number | null }> {
  const reader = body.getReader()
  let loaded = 0
  try {
    for (;;) {
      const { done, value } = await nextChunk(reader, opts.signal)
      if (done) return { loaded, total }
      await onChunk(value)
      loaded += value.byteLength
      total = checkedTotal(loaded, total)
      emit({ phase: 'receiving', loaded, total, rows: opts.rows })
    }
  } catch (e: unknown) {
    void reader.cancel().catch(() => {}) // release the connection of a body that was walked away from
    throw e
  }
}

/**
 * Read a response body to the end, reporting progress, as a Blob. Each chunk becomes its own Blob
 * part as it arrives, so the browser may keep the bytes outside the JS heap; the file is whole only
 * once the last chunk is in, and an abort (the fetch's signal) rejects the read part-way.
 */
export async function readBody(
  response: Response,
  opts: { onProgress?: (p: TransferProgress) => void; rows?: number | null; signal?: AbortSignal } = {},
): Promise<Blob> {
  const type = response.headers.get('Content-Type') ?? ''
  const total = contentLength(response)
  const emit = throttled(opts.onProgress)
  try {
    emit({ phase: 'receiving', loaded: 0, total, rows: opts.rows }, true)
    if (!response.body) {
      const blob = await response.blob()
      emit({ phase: 'receiving', loaded: blob.size, total: blob.size, rows: opts.rows }, true)
      return blob
    }
    const parts: Blob[] = []
    const read = await pump(response.body, total, opts, emit, (value) => {
      parts.push(new Blob([value as BlobPart]))
    })
    const loaded = read.loaded
    emit({ phase: 'receiving', loaded, total: read.total === null ? null : loaded, rows: opts.rows }, true)
    return new Blob(parts, { type })
  } finally {
    emit.cancel()
  }
}

/** The browser's own download of an in-memory file: an anchor click, the one way a page can start one. */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  // Firefox before 75 ignores a click on an anchor that is not in the document.
  document.body?.appendChild(a)
  try {
    a.click()
  } finally {
    a.remove?.()
    // Not at once: revoking inside the click can cancel the download in browsers that resolve the
    // URL a tick later. Ten seconds is long past that and a Blob URL costs nothing while it waits.
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }
}

// ── straight to a file the person chose (File System Access API) ───────────────────────────────

/** The part of `FileSystemWritableFileStream` this needs. */
export interface FileWritable {
  write(data: Uint8Array): Promise<void>
  close(): Promise<void>
  abort(): Promise<void>
}

/** The part of `FileSystemFileHandle` this needs. */
export interface SaveTarget {
  name: string
  createWritable(): Promise<FileWritable>
}

interface FilePickerHost {
  showSaveFilePicker?: (options: {
    suggestedName?: string
    types?: Array<{ description: string; accept: Record<string, string[]> }>
  }) => Promise<SaveTarget>
}

/** Whether this browser can stream a download to a file the person picks (Chromium; not Firefox or Safari). */
export function canSaveToFile(host: object = globalThis): boolean {
  return typeof (host as FilePickerHost).showSaveFilePicker === 'function'
}

/**
 * Ask where to save. Call it first in the click handler that starts the export: the picker needs
 * the click's user activation, which a query that runs for minutes would have long outlived. Null
 * when the person closed the picker — a choice, not a failure.
 */
export async function chooseSaveFile(
  options: { suggestedName: string; description: string; mime: string; extension: string },
  host: object = globalThis,
): Promise<SaveTarget | null> {
  const picker = (host as FilePickerHost).showSaveFilePicker
  if (typeof picker !== 'function') return null
  try {
    return await picker.call(host, {
      suggestedName: options.suggestedName,
      types: [{ description: options.description, accept: { [options.mime]: [options.extension] } }],
    })
  } catch (e: unknown) {
    if (e instanceof Error && e.name === 'AbortError') return null
    throw e
  }
}

/**
 * What a file export that did not finish leaves behind, said wherever it stops or fails. Chromium
 * creates the picked file — or empties the one that was there — as soon as the save picker
 * resolves, before a byte is asked for, so whatever ends the export afterwards (a refusal, a stop,
 * a failure) leaves a file at the path the person chose. It is empty unless the browser was cut
 * off part-way through committing a write; either way it is not the result, and Aran cannot remove
 * it.
 */
export function leftoverFileNote(name: string): string {
  return `The browser created ${name} when you picked it, so it is left there empty or partial — delete it yourself.`
}

/**
 * Stream a response body into the file, chunk by chunk — nothing is held. Whatever goes wrong,
 * including the fetch's signal aborting mid-body, the writable is aborted: the browser writes to
 * a swap file and only a close commits it, so no part of an unfinished body is committed. That
 * does not leave the chosen file as it was: the picker already created or emptied it
 * (`leftoverFileNote`).
 */
export async function writeToFile(
  response: Response,
  target: SaveTarget,
  opts: { onProgress?: (p: TransferProgress) => void; rows?: number | null; signal?: AbortSignal } = {},
): Promise<void> {
  const total = contentLength(response)
  const emit = throttled(opts.onProgress)
  emit({ phase: 'receiving', loaded: 0, total, rows: opts.rows }, true)
  const writable = await target.createWritable()
  let loaded = 0
  try {
    if (response.body) {
      loaded = (await pump(response.body, total, opts, emit, (value) => writable.write(value))).loaded
    } else {
      const bytes = new Uint8Array(await response.arrayBuffer())
      await writable.write(bytes)
      loaded = bytes.byteLength
    }
    await writable.close()
    emit({ phase: 'receiving', loaded, total: loaded, rows: opts.rows }, true)
  } catch (e: unknown) {
    try {
      await writable.abort()
    } catch {
      // Already closed or aborted: the original failure is the one to report.
    }
    throw e
  } finally {
    emit.cancel()
  }
}
