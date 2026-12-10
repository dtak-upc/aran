/**
 * A stand-in for the browser's XMLHttpRequest, driven by hand — what an upload test needs and
 * `fetch` cannot give: upload progress events, an abort part-way, a server that answers after the
 * last byte. `http.ts` sends multipart bodies over XHR for exactly that reason (UI Tier D5).
 *
 * Install with `FakeXhr.install()` (it stubs the global, and `vi.unstubAllGlobals()` removes it).
 * Either script the answer up front — `FakeXhr.answer = () => ({ status: 201, body: '{}' })`, given
 * after the request is sent, on a microtask — or drive the request yourself through `FakeXhr.last`:
 * `progress()`, `uploaded()`, `respond()`, `failNetwork()`.
 */
import { vi } from 'vitest'

type Listener = (event: Record<string, unknown>) => void

class Target {
  private readonly listeners = new Map<string, Listener[]>()
  addEventListener(type: string, fn: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn])
  }
  dispatch(type: string, event: Record<string, unknown> = {}) {
    for (const fn of this.listeners.get(type) ?? []) fn({ type, ...event })
  }
}

export interface ScriptedAnswer {
  status: number
  body?: string
  headers?: Record<string, string>
}

export class FakeXhr extends Target {
  static instances: FakeXhr[] = []
  /** Answers every request after it is sent (all its bytes "uploaded"); unset leaves it pending. */
  static answer: ((request: FakeXhr) => ScriptedAnswer) | null = null

  static install() {
    FakeXhr.instances = []
    FakeXhr.answer = null
    vi.stubGlobal('XMLHttpRequest', FakeXhr)
  }

  static get last(): FakeXhr {
    const last = FakeXhr.instances.at(-1)
    if (!last) throw new Error('no XMLHttpRequest was made')
    return last
  }

  method = ''
  url = ''
  body: unknown = undefined
  readonly requestHeaders: Record<string, string> = {}
  status = 0
  responseText = ''
  aborted = false
  private responseHeaders: Record<string, string> = {}
  readonly upload = new Target()

  open(method: string, url: string) {
    this.method = method
    this.url = url
  }

  setRequestHeader(name: string, value: string) {
    this.requestHeaders[name] = value
  }

  getResponseHeader(name: string): string | null {
    const key = Object.keys(this.responseHeaders).find((k) => k.toLowerCase() === name.toLowerCase())
    return key ? this.responseHeaders[key] : null
  }

  send(body: unknown) {
    this.body = body
    FakeXhr.instances.push(this)
    const answer = FakeXhr.answer
    if (answer) {
      queueMicrotask(() => {
        if (this.aborted) return
        this.uploaded()
        const a = answer(this)
        this.respond(a.status, a.body ?? '', a.headers ?? {})
      })
    }
  }

  abort() {
    if (this.aborted) return
    this.aborted = true
    this.dispatch('abort')
  }

  // ── what a test does to it ─────────────────────────────────────────────────────────────────

  /** The browser reporting how many request bytes have gone out. */
  progress(loaded: number, total: number, lengthComputable = true) {
    this.upload.dispatch('progress', { loaded, total, lengthComputable })
  }

  /** The last byte of the request has gone out; the server has not answered. */
  uploaded() {
    this.upload.dispatch('load')
  }

  respond(status: number, body = '', headers: Record<string, string> = {}) {
    this.status = status
    this.responseText = body
    this.responseHeaders = headers
    this.dispatch('load')
  }

  failNetwork() {
    this.dispatch('error')
  }
}
