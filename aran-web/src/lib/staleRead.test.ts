import { describe, expect, it } from 'vitest'
import { shownFromReadAt } from './staleRead'

/**
 * One "as of" convention for every figure kept on screen after a failed re-read (review 2 of C7,
 * J8-F19; the convention itself lives in `format.ts`'s `formatAsOf`): the zone is stated, as the
 * admin area's did, and the day is said when it is not today — a tab left open overnight must not
 * claim yesterday's read as this afternoon's.
 */
describe('shownFromReadAt', () => {
  const now = Date.parse('2026-10-01T16:30:00Z')

  it('is the sentence under a failed refresh, with the zone stated', () => {
    expect(shownFromReadAt(Date.parse('2026-10-01T14:02:00Z'), now)).toBe('Showing what was read at 14:02 UTC.')
  })

  it('names the day when the read was not today', () => {
    expect(shownFromReadAt(Date.parse('2026-09-30T14:02:00Z'), now)).toBe('Showing what was read at 30 Sep 14:02 UTC.')
  })
})
