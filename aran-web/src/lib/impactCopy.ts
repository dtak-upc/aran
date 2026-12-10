/**
 * What a constraint click actually does, in one sentence per effect.
 *
 * Each of these replaced copy that understated its click (UI audit §3, A1 truth pass): enforcing a
 * denial constraint said "recompile to apply" for a rule the query engine applies on the very next
 * query. Kept out of the view components so the wording is asserted without a DOM
 * (`impactCopy.test.ts`) and so each effect has one sentence, not one per screen that can trigger
 * it. The delete confirmations the same pass corrected are each `ConfirmDialog` call's own
 * consequence list, beside the facts they rest on.
 *
 * The facts, so the sentences can be checked against code rather than memory:
 * - constraint enforce/disable: `QueryEngineOperator` reads enforced constraints per query into
 *   the `u_`/`int_` views (graph tier), so VIRTUAL products follow at once and a MATERIALIZED
 *   snapshot only at its next refresh; the `sources` tier is never filtered.
 */

/**
 * The toast after a constraint's enforced flag flips. `enforcedNow` is the NEW state.
 * `className` is the integrated class's display name, when known.
 */
export function constraintToggleToast(enforcedNow: boolean, className?: string | null): string {
  const cls = className ? ` of ${className}` : ''
  if (enforcedNow) {
    return (
      `Constraint enforced — it filters the next query${cls} in this project, VIRTUAL ` +
      'products included; MATERIALIZED products change at their next refresh.'
    )
  }
  return `Constraint disabled — the next query${cls} includes the rows it filtered.`
}

/**
 * What the confirmation before enforcing a constraint lists (J4-F4); the counts beside it come
 * from `constraintImpactReport`. Disabling is not confirmed: it only brings rows back.
 */
export function constraintEnforceConsequences(className?: string | null): string[] {
  const cls = className ?? 'this class'
  return [
    `From the next query on, rows of ${cls} that break it are kept out of graph-tier reads in every ` +
      'project — OQL, the JDBC graph schema and VIRTUAL products. MATERIALIZED products change at ' +
      'their next refresh; the sources tier is never filtered.',
    'Disabling it again brings those rows back on the next query.',
  ]
}

/** What an enforced constraint does, for the Constraints tab's tooltip and empty state. */
export const CONSTRAINT_ENFORCE_EFFECT =
  'Once enforced, rows that break it are kept out of graph-tier queries of this class from the ' +
  'next query on — OQL, the JDBC graph schema and VIRTUAL products — and set aside for review. ' +
  'MATERIALIZED products change at their next refresh; the sources tier is never filtered.'
