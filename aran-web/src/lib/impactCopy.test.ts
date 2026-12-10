import { describe, expect, it } from 'vitest'
import {
  constraintEnforceConsequences,
  constraintToggleToast,
} from './impactCopy'

/**
 * A confirmation is only as good as what it says will happen. Each of these was a sentence
 * that under-stated the effect of the click it guarded (audit §3, A1 truth pass): a constraint
 * toggle that says "recompile" for a rule enforced on the next query. The sentences live here,
 * not inline in the god components, so they can be asserted without a DOM and stay one copy per
 * effect.
 */
describe('constraintToggleToast (J4-F4)', () => {
  it('says an enforced constraint applies from the next query, not after a recompile', () => {
    const text = constraintToggleToast(true, 'IPaper')
    expect(text).not.toMatch(/recompile/i)
    expect(text).toContain('next query')
    expect(text).toContain('IPaper')
    expect(text).toContain('VIRTUAL')
    expect(text).toContain('MATERIALIZED products change at their next refresh')
  })

  it('says a disabled constraint stops filtering on the next query too', () => {
    const text = constraintToggleToast(false, 'IPaper')
    expect(text).toMatch(/disabled/i)
    expect(text).toContain('next query')
  })
})

describe('constraintEnforceConsequences (J4-F4)', () => {
  it('says the rule filters the next query, where, and how to undo it', () => {
    const [effect, undo] = constraintEnforceConsequences('Paper')
    expect(effect).toContain('From the next query on, rows of Paper that break it')
    expect(effect).toContain('VIRTUAL products')
    expect(effect).toContain('MATERIALIZED products change at their next refresh')
    expect(effect).not.toMatch(/recompile/i)
    expect(undo).toMatch(/^Disabling it again brings those rows back/)
  })

  it('names the class generically when its name is unknown', () => {
    expect(constraintEnforceConsequences(null)[0]).toContain('rows of this class')
  })
})
