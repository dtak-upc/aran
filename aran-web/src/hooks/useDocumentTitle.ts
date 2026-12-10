import { useEffect } from 'react';

/**
 * The browser tab's title for whatever screen is showing (UI audit J8-F10: every route was titled
 * "Aran"). The workspace shell titles its routes from `lib/routes.ts`; a screen outside it — the
 * administration area, the sign-in page, the Offline page — calls this itself, or it keeps the
 * title of the page before it ("Datasets · Aran" over an outage, C4 review).
 */
export function useDocumentTitle(title: string): void {
  useEffect(() => {
    document.title = title;
  }, [title]);
}
