import { useEffect } from 'react';
import { create } from 'zustand';

/**
 * Navigation facts the shell shows but no route parameter carries (UI audit J8-F16):
 * - the name of the object a page has open — the crumb and the tab title say "acm_papers.csv",
 *   not the UUID in the address;
 * - how many route chunks are loading — a rail click on a slow link used to show nothing for a
 *   second (the old page, the old highlight) while the next page's code arrived, because the
 *   router keeps the old page on screen during the transition;
 * - whether the navigation drawer is open (D1): below 768 px the rail is a sheet that the top bar's
 *   menu button opens and that the rail itself renders, so the two share this one flag.
 */
interface NavigationState {
  objectName: string | null;
  pendingLoads: number;
  navDrawerOpen: boolean;
  setObjectName: (name: string | null) => void;
  setNavDrawerOpen: (open: boolean) => void;
}

export const useNavigationStore = create<NavigationState>((set) => ({
  objectName: null,
  pendingLoads: 0,
  navDrawerOpen: false,
  setObjectName: (objectName) => set({ objectName }),
  setNavDrawerOpen: (navDrawerOpen) => set({ navDrawerOpen }),
}));

/** Counts a route chunk's import while it is in flight; the top bar's progress bar reads the count. */
export function trackRouteLoad<T>(load: Promise<T>): Promise<T> {
  useNavigationStore.setState((s) => ({ pendingLoads: s.pendingLoads + 1 }));
  const done = () => useNavigationStore.setState((s) => ({ pendingLoads: Math.max(0, s.pendingLoads - 1) }));
  load.then(done, done);
  return load;
}

/** Names the object this page has open, for the crumbs and the tab title; cleared when it closes. */
export function usePageObject(name: string | null | undefined): void {
  const set = useNavigationStore((s) => s.setObjectName);
  useEffect(() => {
    set(name ?? null);
    return () => set(null);
  }, [name, set]);
}
