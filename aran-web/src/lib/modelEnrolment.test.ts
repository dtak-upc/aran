import { describe, expect, it } from 'vitest'
import { ApiError } from '@/services/http'
import type { ModelSource } from '@/services/types'
import { enrolEach, hasSchema, modelEnrolRows, modelEnrolSummary, type ModelEnrolOutcome } from './modelEnrolment'

const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `s${i}` })) as ModelSource[]

describe('enrolling several datasets in a model, one request each', () => {
  it('sends one at a time in the order given, and a failure does not stop the rest', async () => {
    const sent: string[] = []
    let inFlight = 0
    const steps: Array<[string, string]> = []
    const finished = await enrolEach(['a', 'b', 'c'], async (id) => {
      inFlight += 1
      expect(inFlight).toBe(1)
      sent.push(id)
      await Promise.resolve()
      inFlight -= 1
      if (id === 'b') throw new ApiError(500, null, 'the graph store did not answer')
      return rows(id === 'a' ? 2 : 1)
    }, (id, step) => steps.push([id, step.status === 'enrolled' ? `enrolled ${step.classes}`
      : step.status === 'failed' ? `failed ${step.message}` : step.status]), () => true)

    expect(finished).toBe(true)
    expect(sent).toEqual(['a', 'b', 'c'])
    expect(steps).toEqual([
      ['a', 'enrolling'], ['a', 'enrolled 2'],
      ['b', 'enrolling'], ['b', 'failed the graph store did not answer'],
      ['c', 'enrolling'], ['c', 'enrolled 1'],
    ])
  })

  it('reads a 404 as a dataset with no schema yet, by its status rather than its words', async () => {
    const steps: string[] = []
    await enrolEach(['a'], async () => { throw new ApiError(404, null, 'anything the server says') },
      (_id, step) => steps.push(step.status === 'failed' ? step.message : step.status), () => true)
    expect(steps).toEqual(['enrolling', 'has no schema yet: its bootstrap has not finished or failed.'])
  })

  it('sends nothing more once the person has left the project, and says it did not finish', async () => {
    let current = true
    const sent: string[] = []
    const finished = await enrolEach(['a', 'b'], async (id) => {
      sent.push(id)
      current = false
      return rows(1)
    }, () => {}, () => current)
    expect(sent).toEqual(['a'])
    expect(finished).toBe(false)
  })
})

describe('what the run says', () => {
  const outcomes: ModelEnrolOutcome[] = [
    { datasetId: '1', name: 'acm', status: 'enrolled', classes: 1 },
    { datasetId: '2', name: 'dblp', status: 'failed', message: 'has no schema yet: its bootstrap has not finished or failed.' },
    { datasetId: '3', name: 'orders', status: 'enrolling' },
    { datasetId: '4', name: 'items', status: 'waiting' },
  ]

  it('counts each outcome, never a success over a failure', () => {
    expect(modelEnrolSummary(outcomes)).toBe('1 enrolled, 1 failed, 2 still to go')
    expect(modelEnrolSummary([outcomes[0], { datasetId: '5', name: 'b', status: 'enrolled', classes: 3 }])).toBe('2 enrolled')
  })

  it('gives each dataset its line', () => {
    expect(modelEnrolRows([...outcomes, { datasetId: '5', name: 'x', status: 'enrolled', classes: 2 }]).map((r) => [r.status, r.text]))
      .toEqual([
        ['enrolled', '— enrolled, 1 source class'],
        ['failed', '— has no schema yet: its bootstrap has not finished or failed.'],
        ['enrolling', '— enrolling…'],
        ['waiting', '— waiting'],
        ['enrolled', '— enrolled, 2 source classes'],
      ])
  })

  it('offers a dataset for selection only when its bootstrap left a schema', () => {
    expect(['READY', 'DRIFTED', 'RUNNING', 'PENDING', 'FAILED', 'CANCELLED', undefined]
      .map((bootstrapStatus) => hasSchema({ bootstrapStatus }))).toEqual([true, true, false, false, false, false, false])
  })
})
