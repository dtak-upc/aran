import { useUrlChoice } from '@/hooks/useUrlState';

/**
 * An object page's open tab, kept in the address (`?tab=`, UI Tier C1): the first tab is the
 * default and leaves no parameter, and a value naming no tab reads as the first — a stale link
 * still opens the page rather than a blank panel.
 */
export function useObjectTab(ids: readonly string[]): [string, (id: string) => void] {
  return useUrlChoice('tab', ids, ids[0] ?? '');
}
