import type { CubeEdgeTier } from '@/services/types'

/**
 * What a join property's trust tier permits, said once for the workbench — the completion's info
 * line (`oqlLanguage.ts`) and the schema list's relation rows read this, so the two cannot drift.
 * The HYPOTHESIS sentence is the cube wizard's warning in the workbench's terms (audit §4.3 S7,
 * J4-P4): nothing has shown the join is to-one, so a join on it can multiply rows — and with them
 * every count and sum over the result.
 */
export const JOIN_TIER_NOTE: Record<CubeEdgeTier, string> = {
  HYPOTHESIS: 'Hypothesis join — nothing has shown it is to-one, so joins on it can multiply rows.',
  DECLARED: 'Declared by the source (a foreign key). Trusted as declared; nothing has checked the data obeys it.',
  VERIFIED: 'Verified join — the key was checked against the data.',
}

/** The same, as the short words the builder's added joins read. */
export const JOIN_TIER_SHORT: Record<CubeEdgeTier, string> = {
  HYPOTHESIS: 'a hypothesis — joins on it can multiply rows',
  DECLARED: 'declared by the source',
  VERIFIED: 'verified',
}

export function joinTierNote(tier: CubeEdgeTier | undefined | null): string | undefined {
  return tier ? JOIN_TIER_NOTE[tier] : undefined
}
