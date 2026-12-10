import { setupServer } from 'msw/node'

/**
 * The one MSW server every `*.dom.test.tsx` shares (started in `domSetup.ts`).
 *
 * It starts with no handlers on purpose: a test says which `/api` calls it expects with
 * `server.use(...)`, and a call it did not answer fails the test (`domSetup.ts`) instead of
 * resolving to nothing — the way a hand-mocked `fetch` returning `undefined` turns a
 * forgotten stub into an empty list that looks like a result. Handlers a test adds are reset
 * after it.
 */
export const server = setupServer()
