import { ensureFreshToken } from './keycloak'
import { licenceRefusal } from '@/lib/licence'
import { UPLOAD_TOO_LARGE } from '@/lib/uploadLimit'
import type { ProblemDetail } from './types'
import { DEMO_PASSTHROUGH, DemoReadOnlyError, isDemoUser, resolveDemoRequest } from './demo/demoInterceptor'
import { DemoOperatorRefusal } from './demo/demoOqlNames'
import { announceServerChange, type ServerChange } from './serverChanges'
import { readBody, saveBlob, writeToFile, type SaveTarget, type TransferProgress } from '@/lib/transfer'

/**
 * The transport under the API client (`api.ts`): how a request to Aran is sent, how long the page
 * waits for it, what its failure means, and what a write announces. It knows no endpoint.
 */

/**
 * Every client-side deadline, in one place (UI audit J8-F3).
 *
 * The browser gives up waiting at these; the server does not stop working. So a deadline is a
 * promise about the page, never about the operation — which is why a write that outlives its
 * deadline says so ("still working on the server") instead of guessing that the service is
 * offline (the 5 s default this replaces made a 6 s wrapper save read as an outage while the
 * server committed it).
 *
 * - `read`    — a list, a row, a summary.
 * - `write`   — a mutation that commits in a round trip (a mapping, a token, a member).
 * - `catalog` — walking the whole schema without planning a query: the query catalog, the view
 *               DDL listing, a version diff, a schema graph.
 * - `long`    — anything whose duration is the source's or the data's, or the planner's: a live
 *               connection test, a scan, a preview, a wrapper verify, a promote, a product create,
 *               a query run, and Explain — it plans exactly what a run plans, so it gets a run's
 *               deadline (the 60 s it had before this table was not a considered number either).
 *
 * Which timeout sentence a call gets is decided by whether it CHANGES anything, not by its HTTP
 * method: the query engine's reads are POSTs to `/invoke`, and a timed-out catalog load or query
 * run has no "result" to check — it is safe to simply retry (`readOnly`).
 *
 * A job has no client deadline — its row is the outcome (`runOperatorJob`), and the server fails
 * a job past its own limit with JOB_TIMEOUT. An upload and an
 * export have none either: they are as long as the bytes, and the user asked for exactly that.
 */
export const DEADLINES = {
  read: 15_000,
  write: 30_000,
  catalog: 30_000,
  long: 150_000,
} as const

export type Deadline = keyof typeof DEADLINES

/**
 * What went wrong, coarsely — what a view branches on (a sign-in prompt, a retry, a
 * "check before retrying"), where `status` is what the wire said. `timeout`, `network` and
 * `cancelled` never reached a status.
 */
export type ApiErrorKind =
  | 'network'
  | 'timeout'
  | 'cancelled'
  | 'unauthenticated'
  | 'forbidden'
  | 'licence'
  | 'not-found'
  | 'conflict'
  | 'invalid'
  | 'server'

export function kindForStatus(status: number): ApiErrorKind {
  if (status === 401) return 'unauthenticated'
  if (status === 402) return 'licence'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'not-found'
  if (status === 409) return 'conflict'
  if (status >= 500) return 'server'
  return 'invalid'
}

export class ApiError extends Error {
  readonly kind: ApiErrorKind
  /** The server's machine-readable code (a ProblemDetail's or an operator result's), if any. */
  readonly errorCode: string | null
  /**
   * The `X-Correlation-ID` of the request — echoed by the server, or the one this client sent
   * when no answer came back. Every server log line for the request carries it, so it is the
   * reference a user quotes (J8-F4, `troubleshooting.md`).
   */
  readonly correlationId: string | null
  /** A write that outlived its deadline: the server may still complete it, so re-read before retrying. */
  readonly mayStillBeRunning: boolean

  constructor(
    public readonly status: number,
    public readonly problem: ProblemDetail | null,
    message: string,
    opts: { kind?: ApiErrorKind; correlationId?: string | null; mayStillBeRunning?: boolean } = {},
  ) {
    super(message)
    this.name = 'ApiError'
    this.kind = opts.kind ?? kindForStatus(status)
    this.errorCode = problem?.errorCode ?? null
    this.correlationId = opts.correlationId ?? null
    this.mayStillBeRunning = opts.mayStillBeRunning ?? false
  }

  /** The same failure with a better sentence — everything a view branches on is kept. */
  withMessage(message: string): ApiError {
    return new ApiError(this.status, this.problem, message, {
      kind: this.kind, correlationId: this.correlationId, mayStillBeRunning: this.mayStillBeRunning,
    })
  }
}

const CORRELATION_HEADER = 'X-Correlation-ID'

/** The server's code for a change refused because the caller reads the project without the role. */
export const PROJECT_ROLE_REQUIRED = 'PROJECT_ROLE_REQUIRED'

/**
 * A fresh id per request, sent as `X-Correlation-ID`: `CorrelationIdFilter` adopts an inbound
 * id, so a request that times out in the browser can still be found in the server log by the
 * reference the page shows.
 */
function newCorrelationId(): string {
  const c = globalThis.crypto
  if (c && typeof c.randomUUID === 'function') return c.randomUUID()
  return Array.from({ length: 4 }, () => Math.floor(Math.random() * 0x1_0000_0000).toString(16).padStart(8, '0')).join('-')
}

/** What every request to Aran carries, whichever way it is sent. A plain record: tests read it by key. */
function authHeaders(token: string | undefined, correlationId: string): Record<string, string> {
  return { Authorization: `Bearer ${token ?? ''}`, [CORRELATION_HEADER]: correlationId }
}

/** The sentence for a status that came back with no usable body. */
function fallbackMessage(status: number): string {
  switch (kindForStatus(status)) {
    case 'unauthenticated':
      return 'Aran did not accept your sign-in — your session may have ended. Sign in again.'
    case 'forbidden':
      return 'You do not have permission to do this.'
    case 'not-found':
      return 'Not found — it may have been removed.'
    case 'licence':
      return 'Your organization’s license does not allow this.'
    case 'server':
      return `Aran hit an unexpected error (HTTP ${status}).`
    default:
      return `The request was refused (HTTP ${status}).`
  }
}

/**
 * The Iceberg routes answer the Iceberg REST error body, `{"error": {message, type, code, …}}`,
 * with the problem's other members (`errorCode`, a licence limit's numbers) beside the three the
 * specification names. The product download reads one of those routes, so its refusal is read
 * here as the problem it carries; without this a licence refusal lost its sentence.
 */
function asProblem(body: unknown): ProblemDetail | null {
  if (body === null || typeof body !== 'object') return null
  const error = (body as { error?: unknown }).error
  if (error === null || typeof error !== 'object' || typeof (error as { message?: unknown }).message !== 'string') {
    return body as ProblemDetail
  }
  const { message, type, code, ...members } = error as { message: string; type?: unknown; code?: unknown }
  return {
    ...members,
    title: typeof type === 'string' ? type : '',
    detail: message,
    status: typeof code === 'number' ? code : 0,
  } as ProblemDetail
}

/** One reading of a non-2xx response, shared by `request` and the raw-fetch paths (upload, export, YAML). */
async function errorFromResponse(response: Response, sentCorrelationId: string | null): Promise<ApiError> {
  let problem: ProblemDetail | null = null
  try {
    problem = asProblem(await response.json())
  } catch {
    // Not a problem+json document; the status alone has to speak.
  }
  // A licence refusal's detail is written for logs ("license limit 'maxUsers' exceeded: 5 / 5");
  // its structured fields say it as a sentence with the way on (J7-F12). The detail stays on
  // `problem` for anyone who needs the server's words.
  const licence = response.status === 402 ? licenceRefusal(problem) : null
  // The page offered a change the caller's role does not allow: the role moved since the project
  // list was read (another tab, an admin). The list carries the role, so it is read again and the
  // page disables what the server now refuses; the error itself keeps the server's sentence.
  if (response.status === 403 && problem?.errorCode === PROJECT_ROLE_REQUIRED) announceServerChange('role')
  return new ApiError(
    response.status,
    problem,
    licence ?? problem?.detail ?? fallbackMessage(response.status),
    { correlationId: response.headers.get(CORRELATION_HEADER) ?? sentCorrelationId },
  )
}

/**
 * `ensureFreshToken`, with an ended session reported as the ApiError every view already handles
 * (kind `unauthenticated`) rather than a bare error or — as it used to — a navigation away.
 * Matched by name, not class: the keycloak module is mocked wholesale in tests.
 */
async function freshToken(): Promise<string | undefined> {
  try {
    return await ensureFreshToken()
  } catch (e: unknown) {
    if (e instanceof Error && e.name === 'SessionEndedError') {
      throw new ApiError(401, null, e.message, { kind: 'unauthenticated' })
    }
    throw e
  }
}

export function networkError(correlationId: string): ApiError {
  return new ApiError(0, null,
    'Could not reach Aran — check your connection. If it keeps happening, the service may be down.',
    { kind: 'network', correlationId })
}

const isAbort = (e: unknown): boolean => e instanceof Error && e.name === 'AbortError'

/**
 * How long after a write whose outcome this tab could not learn its change is announced a second
 * time (review of C7). The first announcement, at the failure, re-reads before most late commits
 * land — a promote that timed out at 150 s and commits at 155 s is not in that read — so a second
 * one follows. A write that commits later still is seen at the next mount or focus re-read, or by
 * the page's own check of whether it landed (VersionsView's promote).
 */
export const LATE_WRITE_REREAD_MS = 30_000

/**
 * Tell the query cache what a write changed, by how it ended:
 * - answered 2xx: it landed — announced once;
 * - refused 4xx: definite, nothing changed — not announced;
 * - no answer, its deadline passed, or a 5xx (a proxy's 502/504 says nothing about whether the
 *   server committed): it may have landed or may yet — announced at once and again after
 *   {@link LATE_WRITE_REREAD_MS}. A re-read too many costs a read; one too few leaves a view
 *   offering what is no longer there (J8-F18).
 */
function announceAfterWrite(change: ServerChange | undefined, outcome: 'landed' | 'refused' | 'unknown'): void {
  if (!change || outcome === 'refused') return
  announceServerChange(change)
  if (outcome === 'unknown') setTimeout(() => announceServerChange(change), LATE_WRITE_REREAD_MS)
}

export async function request<T>(
  path: string,
  options: {
    method?: string
    body?: unknown
    deadline?: Deadline
    signal?: AbortSignal
    /** A POST that changes nothing (the query engine's reads): a timeout reads as a read's. */
    readOnly?: boolean
    /** Extra request headers — `If-Match` on a worksheet save. */
    headers?: Record<string, string>
    /**
     * What this write changes on the server, announced to the query cache — the table of what
     * each change invalidates is `lib/cacheInvalidation.ts` (UI Tier C7). See
     * {@link announceAfterWrite} for when.
     */
    changes?: ServerChange
  } = {},
): Promise<T> {
  const token = await freshToken()

  // The `demo` Keycloak user has no seeded tenant in Postgres — every request would
  // 401/404 against a real backend — so its whole traffic is answered from an
  // in-memory scenario instead of ever reaching `fetch`. See demo/demoInterceptor.ts.
  if (isDemoUser()) {
    let mocked: unknown
    try {
      mocked = resolveDemoRequest(path, options)
    } catch (e) {
      // The scenario refusing a name it does not have — the same 422 + OperatorResult body a
      // rejected invocation is on the wire, so every view reads it as it reads the engine's (J1-F5).
      if (e instanceof DemoOperatorRefusal) {
        throw new ApiError(
          422,
          { title: 'Unprocessable Entity', detail: e.message, status: 422, errorCode: e.errorCode, errorMessage: e.message, data: e.data },
          e.message,
          { kind: 'invalid' },
        )
      }
      throw e
    }
    if (mocked !== DEMO_PASSTHROUGH) return mocked as T
  }

  const method = options.method ?? 'GET'
  const correlationId = newCorrelationId()
  const headers = authHeaders(token, correlationId)
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
  }
  Object.assign(headers, options.headers)

  const changesNothing = options.readOnly ?? method === 'GET'
  const deadlineMs = DEADLINES[options.deadline ?? (changesNothing ? 'read' : 'write')]
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), deadlineMs)

  // Wire external signal into our controller so either can cancel
  if (options.signal) {
    if (options.signal.aborted) controller.abort()
    else options.signal.addEventListener('abort', () => controller.abort(), { once: true })
  }

  const aborted = (): ApiError => {
    if (options.signal?.aborted) {
      return new ApiError(0, null, 'query cancelled', { kind: 'cancelled', correlationId })
    }
    const seconds = Math.round(deadlineMs / 1000)
    // A read that timed out changed nothing; a write may still land. Saying "offline" about
    // either made users retry a write the server had already committed (J8-F3).
    return changesNothing
      ? new ApiError(0, null,
          `Aran did not answer within ${seconds} s. It may be busy — try again in a moment.`,
          { kind: 'timeout', correlationId })
      : new ApiError(0, null,
          `This is still working on the server — the page stopped waiting after ${seconds} s. `
            + 'Check the result before trying again.',
          { kind: 'timeout', correlationId, mayStillBeRunning: true })
  }
  try {
    let response: Response
    try {
      response = await fetch(`/api${path}`, {
        method,
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      })
    } catch (error: unknown) {
      // A write with no answer — dropped, past its deadline, or abandoned by its caller — may
      // have reached the server all the same.
      announceAfterWrite(options.changes, 'unknown')
      throw isAbort(error) ? aborted() : networkError(correlationId)
    }

    if (!response.ok) {
      announceAfterWrite(options.changes, response.status >= 500 ? 'unknown' : 'refused')
      throw await errorFromResponse(response, correlationId)
    }
    announceAfterWrite(options.changes, 'landed')
    if (response.status === 204) {
      return undefined as T
    }
    try {
      return (await response.json()) as T
    } catch (error: unknown) {
      if (isAbort(error)) throw aborted()
      throw error
    }
  } finally {
    clearTimeout(timeoutId)
  }
}

/** What an upload can be given: where it is up to, and a way to give up on it (UI Tier D5, J8-F21). */
export interface UploadOptions {
  onProgress?: (progress: TransferProgress) => void
  signal?: AbortSignal
}

/** The ApiError for a transfer the person gave up on. `mayStillBeRunning` is whether the server had it all. */
function cancelledTransfer(correlationId: string, serverHadItAll: boolean, what: string): ApiError {
  return new ApiError(0, null,
    serverHadItAll
      ? `Stopped waiting. The server already had the whole ${what} and may still finish it — check before sending it again.`
      : `${what[0].toUpperCase()}${what.slice(1)} cancelled — nothing changed.`,
    { kind: 'cancelled', correlationId, mayStillBeRunning: serverHadItAll })
}

/**
 * POST a multipart body — a file upload — bypassing `request()` (and with it the demo-user
 * interceptor), so the demo guard is here rather than inherited. No deadline: an upload is as long
 * as the file. Announces a change to the sources it touches, by outcome, as `request()` does.
 * `url` is absolute (`/api/…`).
 *
 * Over `XMLHttpRequest`, not `fetch`: `fetch` has no upload progress and an upload that cannot
 * report how far it got cannot be told apart from one that hung (J8-F21). Progress is the bytes
 * the browser has sent, then `processing` once the last one is out and the server is storing and
 * registering the file. Abandoning is honest about which side of that line it was on: before the
 * last byte the server never had the file, so nothing changed; after it, the server may finish
 * regardless — the person has stopped waiting, not stopped the work (D7).
 */
export async function postMultipart<T>(url: string, formData: FormData, opts: UploadOptions = {}): Promise<T> {
  if (isDemoUser()) throw new DemoReadOnlyError()

  const token = await freshToken()
  const correlationId = newCorrelationId()
  if (opts.signal?.aborted) throw cancelledTransfer(correlationId, false, 'upload')

  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', url)
    for (const [name, value] of Object.entries(authHeaders(token, correlationId))) xhr.setRequestHeader(name, value)

    let serverHasAll = false
    let total: number | null = null
    let sent = 0
    xhr.upload.addEventListener('progress', (e) => {
      const event = e as ProgressEvent
      sent = event.loaded
      total = event.lengthComputable ? event.total : null
      opts.onProgress?.({ phase: 'sending', loaded: sent, total })
    })
    xhr.upload.addEventListener('load', () => {
      serverHasAll = true
      opts.onProgress?.({ phase: 'processing', loaded: total ?? sent, total })
    })

    xhr.addEventListener('load', () => {
      // The server answered; a late abort has nothing left to stop.
      opts.signal?.removeEventListener('abort', onAbort)
      if (xhr.status < 200 || xhr.status > 599) {
        announceAfterWrite('sources', 'unknown')
        reject(networkError(correlationId))
        return
      }
      const ok = xhr.status >= 200 && xhr.status < 300
      if (!ok) {
        announceAfterWrite('sources', xhr.status >= 500 ? 'unknown' : 'refused')
        const body = xhr.responseText === '' || xhr.status === 204 ? null : xhr.responseText
        const reply = new Response(body, {
          status: xhr.status,
          headers: { [CORRELATION_HEADER]: xhr.getResponseHeader(CORRELATION_HEADER) ?? '' },
        })
        // A 413 (the backend's multipart limit, or a proxy's in front of it) says nothing of the limit
        // or the way round it; the page's own refusal does both.
        void errorFromResponse(reply, correlationId)
          .then((e) => reject(xhr.status === 413 ? e.withMessage(UPLOAD_TOO_LARGE) : e))
        return
      }
      announceAfterWrite('sources', 'landed')
      try {
        resolve(JSON.parse(xhr.responseText) as T)
      } catch (e: unknown) {
        reject(e)
      }
    })
    xhr.addEventListener('error', () => {
      opts.signal?.removeEventListener('abort', onAbort)
      announceAfterWrite('sources', 'unknown')
      reject(networkError(correlationId))
    })
    xhr.addEventListener('abort', () => {
      // Before the last byte nothing reached the server's handler, so nothing changed; after it the
      // server may complete the registration, which only a re-read will show.
      announceAfterWrite('sources', serverHasAll ? 'unknown' : 'refused')
      reject(cancelledTransfer(correlationId, serverHasAll, 'upload'))
    })

    function onAbort() {
      xhr.abort()
    }
    opts.signal?.addEventListener('abort', onAbort, { once: true })
    xhr.send(formData)
  })
}

/**
 * A `fetch` for the paths whose body `request()` cannot hand back — a file, a text document — with
 * `request()`'s token, correlation id and reading of a failure. `beforeSend` runs once the token is
 * in hand, so a session that ended reports nothing in progress. An abort is the caller's to word
 * (`onAbort`); any other throw is the network's. No deadline: a file is as long as its bytes.
 */
export async function authorizedFetch(
  url: string,
  init: { method?: string; json?: unknown; signal?: AbortSignal; beforeSend?: () => void },
  onAbort: (correlationId: string) => ApiError,
): Promise<{ response: Response; correlationId: string }> {
  const token = await freshToken()
  const correlationId = newCorrelationId()
  init.beforeSend?.()
  const headers = authHeaders(token, correlationId)
  if (init.json !== undefined) headers['Content-Type'] = 'application/json'
  let response: Response
  try {
    response = await fetch(url, {
      method: init.method,
      headers,
      body: init.json !== undefined ? JSON.stringify(init.json) : undefined,
      signal: init.signal,
    })
  } catch (e: unknown) {
    if (isAbort(e) || init.signal?.aborted) throw onAbort(correlationId)
    throw networkError(correlationId)
  }
  if (!response.ok) throw await errorFromResponse(response, correlationId)
  return { response, correlationId }
}

/** `X-Aran-Row-Count` as a number, or null when it is absent or not a count — never a made-up 0. */
export function rowCountHeader(response: Response): number | null {
  const value = response.headers.get('X-Aran-Row-Count')?.trim()
  return value && /^\d+$/.test(value) ? Number(value) : null
}

/** The server's suggested filename, so an export is named consistently everywhere. */
export function filenameFrom(response: Response): string | null {
  const disposition = response.headers.get('Content-Disposition')
  const match = disposition?.match(/filename="?([^"]+)"?/)
  return match ? match[1] : null
}

/** What a bulk download can be given: where it is up to, a way to stop waiting, and where it should land. */
export interface DownloadOptions {
  onProgress?: (progress: TransferProgress) => void
  signal?: AbortSignal
  /** A file the person chose (`chooseSaveFile`): the body is streamed into it, and nothing is held. */
  saveTo?: SaveTarget
}

/**
 * The person stopped a download whose bytes had begun to arrive: nothing runs on. Nothing is saved
 * by the browser's own download; a file the person picked exists already (the picker created it),
 * so for that one the caller says what is left (`leftoverFileNote`) instead of "nothing was saved".
 */
export function stoppedDownload(correlationId: string, toPickedFile = false): ApiError {
  return new ApiError(0, null, toPickedFile ? 'Download stopped.' : 'Download stopped — nothing was saved.',
    { kind: 'cancelled', correlationId })
}

/**
 * Get a response's body to the person: into the file they chose, or as the browser's own download
 * once the last byte is in. An abort anywhere in the body is `cancelled`, not a failure; any other
 * break in the stream is the network's (a body that dies half-way throws a bare TypeError).
 */
export async function deliver(
  response: Response,
  o: DownloadOptions & { filename: string; correlationId: string; rows: number | null },
): Promise<void> {
  try {
    const read = { onProgress: o.onProgress, rows: o.rows, signal: o.signal }
    if (o.saveTo) await writeToFile(response, o.saveTo, read)
    else saveBlob(await readBody(response, read), o.filename)
  } catch (e: unknown) {
    if (isAbort(e) || o.signal?.aborted) throw stoppedDownload(o.correlationId, !!o.saveTo)
    if (e instanceof TypeError) throw networkError(o.correlationId)
    throw e
  }
}
