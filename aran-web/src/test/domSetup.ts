import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, vi } from 'vitest'
import { server } from './server'
import { signOut } from './owner'

/**
 * Setup for the `dom` Vitest project (`*.dom.test.tsx`, see vite.config.ts).
 *
 * The component under test talks to the real `api.ts` over a real `fetch`; MSW answers at the
 * network boundary, so the request building, deadlines and ProblemDetail parsing a component
 * depends on run exactly as they do in the browser. Only Keycloak is replaced — there is no
 * identity provider in jsdom, and `ensureFreshToken` would end every request as a signed-out
 * session. `tokenParsed` names a non-demo user, so `isDemoUser()` stays false and nothing is
 * answered by the in-browser demo world unless a test asks for it (`demoWorld()`, handlers.ts).
 */
vi.mock('@/services/keycloak', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/keycloak')>()),
  ensureFreshToken: async () => 'test-token',
  isAuthenticated: () => true,
  tokenParsed: () => ({ preferred_username: 'tester', email: 'tester@example.com' }),
}))

/**
 * jsdom has no layout, and leaves `Range`'s rect methods out entirely. CodeMirror measures text
 * through them after a scroll-into-view (a caret moved by a click on an error's location, a
 * catalog insert), and the missing method surfaced as an uncaught exception after the test that
 * caused it. Empty rects are what a layout-free document honestly has.
 */
if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
  const noRects = (): DOMRectList => Object.assign([] as DOMRect[], { item: () => null }) as unknown as DOMRectList
  Range.prototype.getClientRects = noRects
  Range.prototype.getBoundingClientRect = () => new DOMRect()
}

/**
 * Requests no handler answered during the current test. MSW's own `'error'` strategy only
 * makes the fetch reject — which a component renders as an error state a test might never
 * look at — so each one is also collected here and fails the test in `afterEach`.
 */
const unanswered: string[] = []

beforeAll(() =>
  server.listen({
    onUnhandledRequest(request, print) {
      unanswered.push(`${request.method} ${new URL(request.url).pathname}`)
      print.error()
    },
  }),
)
afterEach(() => {
  // Testing Library registers this itself only when Vitest globals are on, and they are not.
  cleanup()
  server.resetHandlers()
  localStorage.clear()
  sessionStorage.clear()
  signOut()
  const missed = unanswered.splice(0)
  if (missed.length > 0) {
    throw new Error(`/api calls this test did not answer: ${missed.join(', ')} — add a handler with server.use(...)`)
  }
})
afterAll(() => server.close())
