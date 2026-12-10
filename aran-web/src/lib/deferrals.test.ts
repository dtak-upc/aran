import { describe, expect, it } from 'vitest'
import { parseUnusedAlignments, storedDeferrals } from './deferrals'
import type { ModelMapping } from '@/services/types'

describe('parseUnusedAlignments — a report that cannot be read is not an empty one (C2 review)', () => {
  it('reads each deferred alignment with its reason', () => {
    const [d] = parseUnusedAlignments(JSON.stringify([
      { mappingId: 'm1', iriA: 'a', iriB: 'b', label: 'x', type: 'datatype', reason: 'classes not aligned', classA: 'A', classB: 'B' },
    ])) ?? []
    expect(d).toMatchObject({ mappingId: 'm1', reason: 'classes not aligned', classA: 'A', classB: 'B' })
  })

  it('says the compiler did not say why for a row without a reason', () => {
    expect(parseUnusedAlignments('[{"iriA":"a","iriB":"b"}]')?.[0].reason).toBe('The compiler did not say why.')
  })

  it('answers an empty list only for a report that says none', () => {
    expect(parseUnusedAlignments('[]')).toEqual([])
  })

  it.each([['malformed JSON', '{not json'], ['not a list', '{"a":1}'], ['missing', ''], ['undefined', undefined]])(
    'answers null for a %s report', (_what, json) => {
      expect(parseUnusedAlignments(json)).toBeNull()
    })
})

describe('storedDeferrals — a reloaded draft lists what its compile deferred, from the stored reasons', () => {
  const m = (id: string, application: ModelMapping['application']): ModelMapping => ({
    id, kind: 'datatype', sourceIri: `s/${id}`, targetIri: `t/${id}`, label: id, status: 'ACCEPTED',
    evidence: null, author: null, comment: null, createdAt: '', application,
  })

  it('takes each deferred alignment with its reason, and nothing else', () => {
    expect(storedDeferrals([
      m('a', { state: 'DEFERRED', versionId: null, reason: 'classes not aligned' }),
      m('b', { state: 'APPLIED', versionId: 'v1', reason: null }),
      m('c', { state: 'DEFERRED', versionId: null, reason: null }),
    ])).toEqual([
      { mappingId: 'a', iriA: 's/a', iriB: 't/a', label: 'a', type: 'datatype', reason: 'classes not aligned', classA: null, classB: null },
      { mappingId: 'c', iriA: 's/c', iriB: 't/c', label: 'c', type: 'datatype', reason: 'The compiler did not say why.', classA: null, classB: null },
    ])
  })

  it('answers null when no row carries its standing, so an unread list is never "none deferred"', () => {
    expect(storedDeferrals([m('a', undefined)])).toBeNull()
  })
})
