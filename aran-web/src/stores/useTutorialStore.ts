import { create } from 'zustand';
import { readStoredJson, writeStored } from '@/lib/browserStorage';

/**
 * One key holds every tour's seen-flag as a JSON object. The previous shape was
 * one localStorage key per tour, which does not survive a registry that grows a
 * page at a time. The old `aran.tutorial.dashboard` / `.projects` keys are
 * abandoned deliberately — re-showing two tours once is cheaper than migration
 * code that outlives its usefulness.
 */
const STORAGE_KEY = 'aran.tutorial.seen';

/**
 * Guarded on every path: vitest runs in the node environment, where there is no
 * `localStorage` at all, and a browser in private mode can throw on write. The
 * tour is cosmetic — it must never be the reason the app fails to boot.
 */
function readSeen(): Record<string, boolean> {
  const parsed = readStoredJson(STORAGE_KEY);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  return parsed as Record<string, boolean>;
}

function writeSeen(seen: Record<string, boolean>): void {
  // Quota or private mode — losing the flag only re-shows a tour.
  writeStored(STORAGE_KEY, JSON.stringify(seen));
}

interface TutorialState {
  /** tourId → true once the tour has been completed or dismissed. */
  seenTours: Record<string, boolean>;
  /** tourId the user explicitly asked to replay, or null. */
  manualTrigger: string | null;
  markTourSeen: (tourId: string) => void;
  triggerTour: (tourId: string) => void;
  clearManualTrigger: () => void;
}

export const useTutorialStore = create<TutorialState>((set) => ({
  seenTours: readSeen(),
  manualTrigger: null,

  markTourSeen: (tourId) =>
    set((state) => {
      if (state.seenTours[tourId]) return state;
      const seenTours = { ...state.seenTours, [tourId]: true };
      writeSeen(seenTours);
      return { seenTours };
    }),

  triggerTour: (tourId) => set({ manualTrigger: tourId }),
  clearManualTrigger: () => set({ manualTrigger: null }),
}));
