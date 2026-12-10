import { beforeEach, describe, expect, it } from 'vitest'
import { server } from './server'
import { demoWorld } from './handlers'
import { api, ApiError } from '@/services/api'
import { DEMO_PROJECT_ID } from '@/services/demo/demoWorld'

/**
 * demoWorld() answers with the resolver the demo build runs in the browser, so a read the scenario
 * says is missing must reach a view as the browser demo's not-found — a worksheet link that is
 * unbound on arrival — never as a server failure.
 */
describe('demoWorld()', () => {
  beforeEach(() => {
    server.use(demoWorld())
  })

  it('answers a worksheet the demo does not hold as a 404 of kind not-found, in the demo’s words', async () => {
    const err = await api.getWorksheet(DEMO_PROJECT_ID, 'w-missing').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err).toMatchObject({ status: 404, kind: 'not-found' })
    expect((err as ApiError).message).toContain('does not exist in the demo')
  })
})
