import { describe, expect, it } from 'vitest'
import { INITIAL_SYSTEMS, outageCount, overallHealth, systemsFromProbes } from './diagnostics'

/**
 * The service diagnostics the offline page and the top bar share (UI audit J1-F14, J8-F22). The
 * offline page used to start every row at OUTAGE — Gateway at OPERATIONAL, which nothing probed —
 * and described components by developer port ("Keycloak IAM on port 8080", which on the
 * standalone stack is Aran itself).
 */
describe('diagnostics', () => {
  it('starts every row unknown — nothing is claimed before a probe answers', () => {
    expect(INITIAL_SYSTEMS.every((s) => s.status === 'unknown')).toBe(true)
    expect(outageCount(INITIAL_SYSTEMS)).toBe(0)
  })

  it('derives the gateway from the probes that travel through it, never a constant', () => {
    const up = systemsFromProbes({ api: 'operational', iam: 'outage', db: 'outage' })
    expect(up.find((s) => s.key === 'gateway')?.status).toBe('operational')
    const down = systemsFromProbes({ api: 'outage', iam: 'outage', db: 'outage' })
    expect(down.find((s) => s.key === 'gateway')?.status).toBe('outage')
    expect(outageCount(down)).toBe(4)
  })

  it('does not count a sign-in service on another address as proof the gateway is up', () => {
    // In a development or test stack the page reaches the sign-in service directly, not through
    // the gateway: its answer says nothing about the proxy that forwards the server's requests.
    const probes = { api: 'outage', iam: 'operational', db: 'outage' } as const
    expect(systemsFromProbes(probes, { identityThroughGateway: false }).find((s) => s.key === 'gateway')?.status)
      .toBe('outage')
    expect(systemsFromProbes(probes, { identityThroughGateway: true }).find((s) => s.key === 'gateway')?.status)
      .toBe('operational')
    const gateway = INITIAL_SYSTEMS.find((s) => s.key === 'gateway')
    expect(gateway?.operatorDetail).toContain('when the sign-in service is served from the same address')
  })

  it('describes each component by its role, keeping hosts and ports for operators', () => {
    for (const s of INITIAL_SYSTEMS) {
      expect(s.role, s.key).not.toMatch(/port \d+|:\d{4}/)
      expect(s.operatorDetail, s.key).toBeTruthy()
    }
    const api = INITIAL_SYSTEMS.find((s) => s.key === 'api')
    // The standalone compose serves the app on 8080; a single port would be wrong on one stack.
    expect(api?.operatorDetail).toContain('8081')
    expect(api?.operatorDetail).toContain('8080')
  })
})

/**
 * The top bar's one word. A sign-in probe that failed while the Aran server answered read
 * "offline" to people who were signed in and working, so the alarm was learnt to be ignored.
 */
describe('overallHealth', () => {
  it('says offline only when the Aran server does not answer', () => {
    expect(overallHealth(systemsFromProbes({ api: 'outage', iam: 'operational', db: 'outage' })))
      .toEqual({ state: 'offline', label: 'offline' })
  })

  it('names the component that does not answer while the Aran server does', () => {
    expect(overallHealth(systemsFromProbes({ api: 'operational', iam: 'outage', db: 'operational' })))
      .toEqual({ state: 'degraded', label: 'degraded: sign-in service' })
    expect(overallHealth(systemsFromProbes({ api: 'operational', iam: 'outage', db: 'outage' })).label)
      .toBe('degraded: sign-in service, metadata database')
  })

  it('is online when everything answers and checking before anything has', () => {
    expect(overallHealth(systemsFromProbes({ api: 'operational', iam: 'operational', db: 'operational' })).state).toBe('online')
    expect(overallHealth(INITIAL_SYSTEMS)).toEqual({ state: 'checking', label: 'checking…' })
  })
})
