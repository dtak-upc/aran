import type { ConstraintImpact } from '@/services/types'
import type { ImpactReport, ImpactWording } from './confirm'

import { formatCount } from './format'
/** The enforce confirmation's impact section counts rows; it never says "what uses it" (review 2 of C2). */
export const CONSTRAINT_IMPACT_WORDING: ImpactWording = {
  heading: 'What enforcing it does to the rows',
  checking: 'Counting rows…',
  failed: 'Couldn’t count rows',
  failedUnknown: 'How many rows it would set aside is unknown.',
  notChecked: 'Not counted',
  notCheckedUnknown: 'How many rows it would set aside is unknown.',
}

/**
 * What enforcing a denial constraint would do to its class now, as the enforce confirmation's
 * impact list (UI audit J4-F4: a rule enforced "to try it" emptied a class for every user on the
 * next query, and nothing said so first). The numbers are the query engine's `constraint-impact`
 * counts over the class as the ACTIVE schema serves it, with every other enforced rule applied —
 * the Snowsight/BigQuery habit of showing what a statement will touch before it runs.
 *
 * Three facts the sentences carry, from `QueryEngineOperator.constraintImpact`:
 * - a row the rule is FALSE on leaves the class and is set aside in its quarantine view;
 * - a row the rule is NULL on (a NULL column it reads) cannot be decided: it leaves the class and
 *   is set aside in the quarantine view too, said in its own sentence because a reader expects a
 *   NULL to pass;
 * - a class the active schema does not serve has nothing to count, which is said, never read as
 *   "nothing changes".
 */
export function constraintImpactReport(impact: ConstraintImpact, className: string | null): ImpactReport {
  const cls = className ?? 'this class'
  if (impact.status !== 'ok') {
    return { groups: [], unchecked: [withoutFinalStop(impact.reason)] }
  }
  const { total, failing, undecided, kept } = impact
  const heading = `Rows of ${cls} served now: ${formatCount(total)}`
  if (total === 0) {
    return {
      groups: [{ heading, countless: true, items: ['None yet, so enforcing it removes nothing now; it filters rows as they arrive.'] }],
      unchecked: [],
    }
  }
  if (failing === 0 && undecided === 0) {
    return {
      groups: [{ heading, countless: true, items: [`Every one passes: enforcing it removes nothing from ${cls} now.`] }],
      unchecked: [],
    }
  }
  const items: string[] = []
  if (failing > 0) {
    items.push(`${formatCount(failing)} break the rule — they leave ${cls} and are set aside in its quarantine view.`)
  }
  if (undecided > 0) {
    items.push(
      `${formatCount(undecided)} have a NULL where the rule reads, so it cannot decide them — they leave ${cls} ` +
        'and are set aside in its quarantine view too.',
    )
  }
  items.push(kept === 0 ? `None would remain: ${cls} would serve no rows.` : `${formatCount(kept)} pass and stay.`)
  return {
    groups: [{ heading, countless: true, items }],
    unchecked: [],
    // Emptying a class every query reads is the J4-F4 incident itself: the dialog escalates.
    ...(constraintEmptiesClass(impact)
      ? { danger: `Every row of ${cls} would leave it: every query over ${cls} would answer nothing, for every user.` }
      : {}),
  }
}

/** Whether enforcing would leave the class with no rows at all, though it serves some now. */
export function constraintEmptiesClass(impact: ConstraintImpact): boolean {
  return impact.status === 'ok' && impact.total > 0 && impact.kept === 0
}

/** The dialog appends its own sentence after an unchecked reason; one full stop between them. */
function withoutFinalStop(s: string): string {
  return s.trim().replace(/\.+$/, '')
}
