/**
 * The object-page anatomy (UI Tier C1, audit J8-P6): the standard sections, in the one order every
 * object page shows them — Catalog Explorer's table page and Snowsight's object pages keep one
 * order for every object, so a reader who learned it on a dataset finds "Used by" in the same place
 * on a product.
 *
 * An object shows only the sections it has something true to say in, and may add its own between
 * them (a dataset's Profile, Constraints and Wrapper sit after Preview). What it may not do is
 * reorder the standard ones: {@link followsAnatomy} is the check each page's tab list is held to.
 */
export const ANATOMY = ['overview', 'schema', 'preview', 'used-by', 'access', 'history'] as const;

export type AnatomySection = (typeof ANATOMY)[number];

/**
 * Whether the standard sections in `ids` appear in the anatomy's order. Ids that are not standard
 * (an object's own sections) are ignored; `aliases` maps an id a page keeps for its address (the
 * dataset page's `metadata`, which `?tab=` links already carry) to the section it is.
 */
export function followsAnatomy(ids: readonly string[], aliases: Record<string, AnatomySection> = {}): boolean {
  const ranks = ids
    .map((id) => aliases[id] ?? id)
    .map((id) => (ANATOMY as readonly string[]).indexOf(id))
    .filter((rank) => rank >= 0);
  return ranks.every((rank, i) => i === 0 || ranks[i - 1] < rank);
}
