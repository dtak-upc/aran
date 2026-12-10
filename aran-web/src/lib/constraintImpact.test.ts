import { describe, expect, it } from 'vitest'
import { constraintEmptiesClass, constraintImpactReport } from './constraintImpact'

/**
 * J4-F4: enforcing a rule "to try it" emptied a class for every user on the next query. The
 * enforce confirmation now says, in counts, what leaves the class — and the NULL case, which the
 * rule cannot decide and which goes to the quarantine view too, in its own sentence.
 */
describe('constraintImpactReport (J4-F4)', () => {
  const ok = (total: number, failing: number, undecided: number) => ({
    status: 'ok' as const, total, failing, undecided, kept: total - failing - undecided, schemaVersionId: 'v1',
  })

  it('counts what breaks the rule, what a NULL leaves undecided, and what stays', () => {
    const r = constraintImpactReport(ok(1204, 37, 5), 'Paper')
    expect(r.unchecked).toEqual([])
    expect(r.groups).toHaveLength(1)
    const [g] = r.groups
    expect(g.heading).toBe('Rows of Paper served now: 1,204')
    expect(g.countless).toBe(true)
    expect(g.items[0]).toMatch(/^37 break the rule — they leave Paper and are set aside in its quarantine view/)
    expect(g.items[1]).toBe(
      '5 have a NULL where the rule reads, so it cannot decide them — they leave Paper and are set aside in its quarantine view too.',
    )
    expect(g.items[2]).toBe('1,162 pass and stay.')
  })

  it('leaves out a count that is zero rather than listing "0 break the rule"', () => {
    const r = constraintImpactReport(ok(10, 3, 0), 'Paper')
    expect(r.groups[0].items.join(' ')).not.toMatch(/\b0 /)
    expect(r.groups[0].items).toHaveLength(2)
  })

  it('says when every row passes, instead of an empty list that reads as "nothing checked"', () => {
    const r = constraintImpactReport(ok(10, 0, 0), 'Paper')
    expect(r.groups[0].items).toEqual(['Every one passes: enforcing it removes nothing from Paper now.'])
  })

  it('says when the rule would leave the class empty', () => {
    const impact = ok(10, 8, 2)
    expect(constraintImpactReport(impact, 'Paper').groups[0].items).toContain('None would remain: Paper would serve no rows.')
    expect(constraintEmptiesClass(impact)).toBe(true)
    expect(constraintEmptiesClass(ok(10, 8, 1))).toBe(false)
    expect(constraintEmptiesClass(ok(0, 0, 0))).toBe(false)
  })

  it('raises the confirmation to danger only when the rule would empty the class (C2 review)', () => {
    expect(constraintImpactReport(ok(10, 8, 2), 'Paper').danger)
      .toBe('Every row of Paper would leave it: every query over Paper would answer nothing, for every user.')
    expect(constraintImpactReport(ok(10, 8, 1), 'Paper').danger).toBeUndefined()
    expect(constraintImpactReport(ok(0, 0, 0), 'Paper').danger).toBeUndefined()
  })

  it('says a class with no rows has nothing to remove yet', () => {
    expect(constraintImpactReport(ok(0, 0, 0), 'Paper').groups[0].items[0]).toMatch(/^None yet/)
  })

  it('reports a class the active schema does not serve as unchecked, never as "removes nothing"', () => {
    const r = constraintImpactReport(
      { status: 'not-active', reason: 'The class is not in the active schema, so no rows are served to count.' }, 'Paper')
    expect(r.groups).toEqual([])
    expect(r.unchecked).toEqual(['The class is not in the active schema, so no rows are served to count'])
  })

  it('names the class generically when its name is unknown', () => {
    expect(constraintImpactReport(ok(2, 1, 0), null).groups[0].heading).toBe('Rows of this class served now: 2')
  })
})
