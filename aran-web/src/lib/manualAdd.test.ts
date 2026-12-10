import { describe, expect, it } from 'vitest'
import { manualAddPlan } from './manualAdd'
import type { ModelMapping } from '@/services/types'

const row = (id: string, over: Partial<ModelMapping>): ModelMapping => ({
  id, kind: 'join', sourceIri: 'a', targetIri: 'b', label: 'x', status: 'SUGGESTED',
  evidence: null, author: null, comment: null, createdAt: '2026-09-01T00:00:00Z', ...over,
})

describe('manualAddPlan — only an accepted alignment is a duplicate (C2 review)', () => {
  it('adds when the model holds nothing for the pair', () => {
    expect(manualAddPlan([], { kind: 'join', sourceIri: 'a', targetIri: 'b' })).toEqual({ action: 'add' })
  })

  it('refuses an accepted alignment of the same kind and ends', () => {
    const plan = manualAddPlan([row('m1', { status: 'ACCEPTED' })], { kind: 'join', sourceIri: 'a', targetIri: 'b' })
    expect(plan).toEqual({ action: 'duplicate' })
  })

  it('accepts the suggestion discovery kept for the pair instead of refusing it', () => {
    const kept = row('k0', { status: 'SUGGESTED' })
    expect(manualAddPlan([kept], { kind: 'join', sourceIri: 'a', targetIri: 'b' }))
      .toEqual({ action: 'accept', row: kept, reversed: false })
  })

  it('finds the kept row when the form has the pair the other way round, and says so', () => {
    const kept = row('k0', { status: 'SUGGESTED' })
    expect(manualAddPlan([kept], { kind: 'join', sourceIri: 'b', targetIri: 'a' }))
      .toEqual({ action: 'accept', row: kept, reversed: true })
  })

  it('accepts a pair rejected earlier rather than refusing it forever', () => {
    const rejected = row('r1', { status: 'REJECTED', kind: 'datatype' })
    expect(manualAddPlan([rejected], { kind: 'datatype', sourceIri: 'a', targetIri: 'b' }))
      .toEqual({ action: 'accept', row: rejected, reversed: false })
  })

  it('prefers the waiting suggestion over a rejection of the same pair', () => {
    const rejected = row('r1', { status: 'REJECTED' })
    const kept = row('k0', { status: 'SUGGESTED', sourceIri: 'b', targetIri: 'a' })
    expect(manualAddPlan([rejected, kept], { kind: 'join', sourceIri: 'a', targetIri: 'b' }))
      .toEqual({ action: 'accept', row: kept, reversed: true })
  })

  it('ignores rows of another kind', () => {
    expect(manualAddPlan([row('k0', { kind: 'datatype' }), row('m1', { kind: 'datatype', status: 'ACCEPTED' })],
      { kind: 'join', sourceIri: 'a', targetIri: 'b' })).toEqual({ action: 'add' })
  })
})
