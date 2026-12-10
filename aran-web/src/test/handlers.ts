import { http, HttpResponse, type HttpHandler, type JsonBodyType } from 'msw'
import type { ActivityLine, ActivityPage } from '@/services/types'
import { DEMO_PASSTHROUGH, DemoNotFoundError, DemoReadOnlyError, resolveDemoRequest } from '@/services/demo/demoInterceptor'
import { DemoOperatorRefusal } from '@/services/demo/demoOqlNames'
import { IDENTITY_CONFIG_PATH } from '@/lib/backendHealth'

/**
 * Request handlers for component tests (`*.dom.test.tsx`). Wire shapes only — what the backend
 * answers — so a component is tested against the same bytes the API client parses in production.
 */

/** What an operator answers on success: `OperatorResult` with its string map. */
export function operatorOk(data: Record<string, string>) {
  return HttpResponse.json({ success: true, data })
}

/**
 * What an operator answers when it refuses: 422 with an `OperatorResult` body, which `http.ts`
 * turns into an `ApiError` carrying `errorCode` and the engine's message verbatim.
 */
export function operatorFailure(errorCode: string, errorMessage: string) {
  return HttpResponse.json({ success: false, errorCode, errorMessage }, { status: 422 })
}

type QueryEngineAnswer = (parameters: Record<string, string>) => Response | Promise<Response>

/**
 * `POST /api/operators/query-engine/invoke`, answered per `operation`. An operation the test did
 * not list is a 500 naming it, so a component that starts calling something new fails loudly.
 * Every call is recorded, in order, so a test can assert what was sent (R3: which text ran).
 */
export function queryEngine(answers: Partial<Record<string, QueryEngineAnswer>>) {
  const calls: Array<{ operation: string; parameters: Record<string, string> }> = []
  const handler = http.post('/api/operators/query-engine/invoke', async ({ request }) => {
    const body = (await request.json()) as { operation: string; parameters?: Record<string, string> }
    const parameters = body.parameters ?? {}
    calls.push({ operation: body.operation, parameters })
    const answer = answers[body.operation]
    if (!answer) {
      return HttpResponse.json(
        { title: 'Unmocked operation', detail: `the test has no answer for query-engine "${body.operation}"` },
        { status: 500 },
      )
    }
    return answer(parameters)
  })
  return { handler, calls }
}

/**
 * `POST /api/operators/query-engine/invoke` answered per `operation` over another handler —
 * usually `demoWorld()`: an operation not in `answers` falls through to the next handler instead of
 * failing, so a test changes one answer of a whole scenario. Every call that reaches it is
 * recorded, answered or not. The body is read from a clone, because the handler a call falls
 * through to reads it again.
 */
export function queryEngineOverride(answers: Partial<Record<string, QueryEngineAnswer>>) {
  const calls: Array<{ operation: string; parameters: Record<string, string> }> = []
  const handler = http.post('/api/operators/query-engine/invoke', async ({ request }) => {
    const body = (await request.clone().json()) as { operation: string; parameters?: Record<string, string> }
    const parameters = body.parameters ?? {}
    calls.push({ operation: body.operation, parameters })
    return answers[body.operation]?.(parameters)
  })
  return { handler, calls }
}

/**
 * The demo scenario (`services/demo/demoWorld.ts`) as MSW handlers: every `/api` request is
 * answered by the same resolver the demo build uses in the browser — D8's "the demo scenario
 * re-expressed as the same handlers", from the test side. A blocked write answers 403 with the
 * demo's own sentence; a read the demo says is missing answers 404, so a view branching on the
 * `not-found` kind behaves as in the browser (where the demo's error reaches it bare, not as an
 * `ApiError` — only the kind and the message agree); a read the demo does not model is left
 * unhandled, so the server's `onUnhandledRequest: 'error'` fails the test rather than inventing an
 * answer.
 */
export function demoWorld() {
  return http.all('/api/*', async ({ request }) => {
    const url = new URL(request.url)
    const path = url.pathname.replace(/^\/api/, '') + url.search
    const text = request.method === 'GET' || request.method === 'HEAD' ? '' : await request.text()
    let body: unknown
    try {
      body = text ? JSON.parse(text) : undefined
    } catch {
      body = undefined
    }
    try {
      const answer = resolveDemoRequest(path, { method: request.method, body })
      if (answer === DEMO_PASSTHROUGH) return undefined
      return HttpResponse.json(answer as JsonBodyType)
    } catch (e) {
      if (e instanceof DemoReadOnlyError) {
        return HttpResponse.json({ title: 'Read-only demo', detail: e.message }, { status: 403 })
      }
      if (e instanceof DemoNotFoundError) {
        return HttpResponse.json({ title: 'Not Found', detail: e.message, status: 404 }, { status: 404 })
      }
      if (e instanceof DemoOperatorRefusal) {
        // A rejected operator invocation: 422 with the OperatorResult as the body (http.ts parks it in `problem`).
        return HttpResponse.json({ success: false, errorCode: e.errorCode, errorMessage: e.message, data: e.data }, { status: 422 })
      }
      throw e
    }
  })
}

/** One page of `GET /api/activity` — the answer a view that reads the log needs when its lines are not what a test is about. */
export function activityPage(events: ActivityLine[] = [], over: Partial<ActivityPage> = {}): ActivityPage {
  return { events, hasMore: false, next: null, scope: 'TENANT', ...over }
}

/** What the top bar asks for on mount: the two health probes, both up, and an empty jobs list. */
export function topBarProbes(): HttpHandler[] {
  return [
    http.get('/api/health', () => HttpResponse.json({ status: 'UP', components: { db: { status: 'UP' } } })),
    http.get(IDENTITY_CONFIG_PATH, () => HttpResponse.json({ issuer: 'test' })),
    http.get('/api/jobs', () => HttpResponse.json([])),
    // The bar's project switcher reads the list on every page. A test's own handler, listed after
    // these in the same server.use, does not win: pass it first, or in a later server.use.
    http.get('/api/projects', () => HttpResponse.json([])),
  ]
}

/** `GET /api/activity` answered with an empty log. */
export function emptyActivity() {
  return http.get('/api/activity', () => HttpResponse.json(activityPage()))
}
