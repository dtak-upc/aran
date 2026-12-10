import type { MappingKind, ModelMapping } from '@/services/types'

/**
 * What the Align form's Add does with a pair the model may already hold (C2 review).
 *
 * Discovery keeps its candidates as SUGGESTED joins (J4-F26), and Review remembers a rejection, so
 * a pair a person aligns by hand can already have a row that is not an alignment yet. Counting
 * every row as a duplicate refused the add with "already exists" while no accepted alignment
 * existed — and a rejected pair could never be aligned again. Only an ACCEPTED row on the same
 * ends is a duplicate; a SUGGESTED or REJECTED one is the row this add stands for, and it is
 * accepted under the typed label (the server keeps one row per pair: `keepJoinSuggestions`
 * proposes nothing for a pair it already holds, in either direction).
 */
export type ManualAddPlan =
  | { action: 'add' }
  | { action: 'duplicate' }
  | {
    action: 'accept'
    row: ModelMapping
    /** The row's ends are the form's B → A: a join's direction must be flipped to mean the same. */
    reversed: boolean
  }

export function manualAddPlan(
  mappings: readonly ModelMapping[],
  proposed: { kind: MappingKind; sourceIri: string; targetIri: string },
): ManualAddPlan {
  const same = mappings.filter((m) => m.kind === proposed.kind)
  const forward = (m: ModelMapping) => m.sourceIri === proposed.sourceIri && m.targetIri === proposed.targetIri
  const backward = (m: ModelMapping) => m.sourceIri === proposed.targetIri && m.targetIri === proposed.sourceIri
  // An accepted alignment in the form's own direction is the duplicate the form always refused.
  if (same.some((m) => m.status === 'ACCEPTED' && forward(m))) return { action: 'duplicate' }
  const waiting = (status: ModelMapping['status']) =>
    same.find((m) => m.status === status && forward(m)) ?? same.find((m) => m.status === status && backward(m))
  // A suggestion still waiting is preferred over a rejection, when both stand for the pair.
  const row = waiting('SUGGESTED') ?? waiting('REJECTED')
  if (row) return { action: 'accept', row, reversed: !forward(row) }
  return { action: 'add' }
}
