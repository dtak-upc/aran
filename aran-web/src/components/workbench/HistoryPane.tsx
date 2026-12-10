import { formatCount, formatMs, formatRelative } from '@/lib/format';
import type { HistoryEntry } from '@/lib/workbenchStorage';

/**
 * The workbench side panel's History (audit §4.3 S9): this user's runs in this browser, newest
 * first, each with how it ended; an entry opens in a new tab and replaces nothing typed.
 */
export function HistoryPane(props: { history: HistoryEntry[]; onOpen: (entry: HistoryEntry) => void }) {
  return (
    <div className="wb-list" data-testid="wb-history">
      {props.history.length === 0 ? (
        <p className="wb-side-hint">No history yet — a query is kept here after it runs, in this browser, for you alone.</p>
      ) : (
        <ul>
          {props.history.map((h, i) => (
            <li key={i}>
              <button type="button" className="wb-list-item wb-hist-item" title={h.query} onClick={() => props.onOpen(h)}
                data-testid="wb-history-entry" data-status={h.status ?? undefined} data-lang={h.lang ?? 'oql'}>
                <span className="wb-hist-top">
                  <span className={`wb-tab-lang is-${h.lang ?? 'oql'}`}>{(h.lang ?? 'oql').toUpperCase()}</span>
                  <span className="wb-list-title">{h.label}</span>
                </span>
                <span className="wb-hist-meta">{historyMeta(h)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="wb-side-hint">A history entry opens in a new tab; nothing you typed is replaced.</p>
    </div>
  );
}

/**
 * One history entry's facts, in the list's words (§4.3 S9): how it ended, rows, timings, the
 * schema version, when. An entry from before the worksheet kept none of them and says only when.
 */
function historyMeta(h: HistoryEntry): string {
  const parts: string[] = [];
  if (h.status === 'error') parts.push(`failed${h.error ? ` · ${h.error}` : ''}`);
  if (h.status === 'ok' && typeof h.rowCount === 'number') {
    parts.push(`${formatCount(h.rowCount)}${h.hasMore ? '+' : ''} row${h.rowCount === 1 && !h.hasMore ? '' : 's'}`);
  }
  if (typeof h.ranMs === 'number') {
    parts.push(typeof h.plannedMs === 'number' ? `planned ${formatMs(h.plannedMs)} · ran ${formatMs(h.ranMs)}` : `ran ${formatMs(h.ranMs)}`);
  }
  if (typeof h.schemaVersion === 'number') parts.push(`v${h.schemaVersion}`);
  parts.push(formatRelative(h.ts));
  return parts.join(' · ');
}
