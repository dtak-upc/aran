import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { probeBackendHealth, probeIdentity } from './backendHealth'

/**
 * The standalone OFFLINE indicator: the top bar and the offline screen read `/actuator/health`
 * from the SPA's origin, which the API port answers 404 — so a healthy stack showed OFFLINE.
 */

const fetchMock = vi.fn()

const answer = (status: number, body: unknown) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('probeBackendHealth', () => {
  it('asks the same-origin /api/health, never the management-port-only /actuator', async () => {
    fetchMock.mockResolvedValue(answer(200, { status: 'UP', components: { db: { status: 'UP' } } }))

    await probeBackendHealth()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe('/api/health')
  })

  it('reports a healthy backend and database as operational', async () => {
    fetchMock.mockResolvedValue(answer(200, { status: 'UP', components: { db: { status: 'UP' } } }))

    expect(await probeBackendHealth()).toEqual({ api: 'operational', db: 'operational' })
  })

  it('reports a down database as an outage even while the process is ready', async () => {
    fetchMock.mockResolvedValue(answer(200, { status: 'UP', components: { db: { status: 'DOWN' } } }))

    expect(await probeBackendHealth()).toEqual({ api: 'operational', db: 'outage' })
  })

  it('reports the 404 the API port gives an unknown path as an outage', async () => {
    fetchMock.mockResolvedValue(answer(404, { status: 404, error: 'Not Found' }))

    expect(await probeBackendHealth()).toEqual({ api: 'outage', db: 'outage' })
  })

  it('reports an unreachable backend as an outage instead of throwing', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))

    expect(await probeBackendHealth()).toEqual({ api: 'outage', db: 'outage' })
  })

  it('hands the caller\'s abort signal to fetch, so the offline screen\'s timeout still bounds it', async () => {
    fetchMock.mockResolvedValue(answer(200, { status: 'UP', components: { db: { status: 'UP' } } }))
    const controller = new AbortController()

    await probeBackendHealth(controller.signal)

    expect(fetchMock.mock.calls[0][1]).toEqual({ signal: controller.signal })
  })
})

describe('probeIdentity', () => {
  it('asks the discovery document of the realm and address the sign-in client uses', async () => {
    // A probe of a fixed same-origin realm answered 404 on every stack whose realm or sign-in
    // address was not the default, and the top bar read OFFLINE while everyone worked.
    vi.stubEnv('VITE_KEYCLOAK_URL', 'http://localhost:8180/')
    vi.stubEnv('VITE_KEYCLOAK_REALM', 'aran-e2e')
    vi.resetModules()
    try {
      const { probeIdentity: probe } = await import('./backendHealth')
      fetchMock.mockResolvedValue(answer(200, { issuer: 'x' }))

      expect(await probe()).toBe('operational')
      expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:8180/realms/aran-e2e/.well-known/openid-configuration')
    } finally {
      vi.unstubAllEnvs()
      vi.resetModules()
    }
  })

  it('reports a non-2xx answer or an unreachable sign-in service as an outage instead of throwing', async () => {
    fetchMock.mockResolvedValueOnce(answer(503, {}))
    expect(await probeIdentity()).toBe('outage')
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    expect(await probeIdentity()).toBe('outage')
  })

  it('stays silent when its caller aborted, as the backend probe does', async () => {
    const controller = new AbortController()
    controller.abort()
    fetchMock.mockRejectedValue(new DOMException('aborted', 'AbortError'))

    expect(await probeIdentity(controller.signal)).toBe('outage')
    expect(fetchMock.mock.calls[0][1]).toEqual({ signal: controller.signal })
    expect(console.warn).not.toHaveBeenCalled()
  })
})
