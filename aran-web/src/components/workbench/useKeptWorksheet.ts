import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { saveWorksheet, withLiveText, type LiveText, type Worksheet } from '@/lib/worksheetTabs';
import type { HistoryOwner } from '@/lib/workbenchStorage';

/** How long typing may go on before the tabs are written to this browser. */
export const KEEP_DEBOUNCE_MS = 400;

function keep(kept: RefObject<Worksheet | null>, next: Worksheet, owner: HistoryOwner | null) {
  kept.current = next;
  saveWorksheet(next, owner);
}

/**
 * Keep the worksheet in this browser (`aran:wb:tabs:<tenant>:<user>`, under `owner` — the user and
 * tenant the tabs were read for, fixed for the hook's life, so a session that changed hands could
 * never write one account's tabs under another's key): text on a debounce, so a keystroke is not a
 * synchronous multi-kilobyte write, but the BINDING — which saved worksheet these tabs are, at
 * which version (W-B9) — at once, before the screen says "saved". A binding that waited for the
 * debounce was lost to a reload, a closed tab or a route change in that window, and what came back
 * was worse than nothing: scratch tabs whose next save created a duplicate, or tabs bound one
 * version behind whose next save met a 409 against the user's own save.
 *
 * Whatever is not written yet is written when the page is hidden or left (`pagehide`, and
 * `visibilitychange` to hidden — the one a mobile browser fires before it discards a tab) and when
 * the workbench unmounts, so the debounce never decides what survives. `liveText` is the editor's
 * own buffer, laid over the last render: a keystroke React has not rendered yet is kept too.
 */
export function useKeptWorksheet(ws: Worksheet, owner: HistoryOwner | null, liveText?: LiveText): void {
  const whose = useRef(owner);
  const latest = useRef(ws);
  const live = useRef(liveText);
  /** The worksheet last written, or null before the first write. */
  const kept = useRef<Worksheet | null>(null);
  const keptBinding = useRef(ws.binding ?? null);

  useLayoutEffect(() => {
    latest.current = ws;
    live.current = liveText;
  });

  // A layout effect, so the write is done before the commit that shows the new binding is painted.
  useLayoutEffect(() => {
    const binding = ws.binding ?? null;
    if (binding !== keptBinding.current) {
      keptBinding.current = binding;
      keep(kept, ws, whose.current);
      return;
    }
    const t = setTimeout(() => keep(kept, latest.current, whose.current), KEEP_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [ws]);

  useEffect(() => {
    // Whatever differs from the last write: a render the debounce has not reached, or a keystroke
    // the editor holds that React has not rendered (the event that leaves can come between them).
    const flush = () => {
      const now = withLiveText(latest.current, live.current?.());
      if (now !== kept.current) keep(kept, now, whose.current);
    };
    const onHidden = () => { if (document.visibilityState === 'hidden') flush(); };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onHidden);
      flush();
    };
  }, []);
}
