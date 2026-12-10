import type { QueryRunResult } from '../services/types';

import { formatCount, formatDuration } from './format';
export type QueryLang = 'oql' | 'sql';

/**
 * The run whose result is on screen.
 *
 * Every action on a result — the pager, page CSV, export-all, save as data product, the chart —
 * reads this, never the editor (rule R3 of the 2026-09-24 UI audit). The editor is where the
 * NEXT question is typed; the result belongs to the question that produced it. J5-F1 was the
 * difference: an analyst edited the WHERE, clicked "next →", and got rows 1,001–2,000 of a query
 * that had never been run from row 1.
 */
export interface LastRun {
  text: string;
  lang: QueryLang;
  /** The ACTIVE schema version the run executed against, when the catalog knew it. */
  schemaVersion: number | null;
  result: QueryRunResult;
  /**
   * The SQL this run executed: what the engine generated from an OQL run, or the statement itself
   * in the SQL tier. Kept on the run, never beside it, so the plan of the result on screen cannot
   * be shown with an Explain's SQL (R3).
   */
  sql?: string;
  /**
   * What of the editor ran: all of it (Run), the statement at the caret, or the selection. A
   * part of the buffer is still "this result's query" while the buffer contains it.
   */
  scope?: RunScope;
  /** When the answer arrived (epoch ms) — the save dialog's "what produced this result (14 min ago)". */
  ranAt?: number;
  /**
   * Milliseconds from sending the request to holding the answer, measured here — the meta line's
   * "round trip", which is what the user waited and includes what the server's own timings do not
   * (the network, the queue, parsing the payload).
   */
  roundTripMs?: number;
}

export type RunScope = 'all' | 'statement' | 'selection';

export type RunAction = 'run' | 'page' | 'export' | 'save';

/**
 * The statement an action executes.
 *
 * `run` executes the editor — the text is the query of record (R1). Every other action executes
 * the run on screen, and has nothing to execute when no run is on screen. This is the whole
 * binding rule in one place, so the view's handlers cannot each re-decide it.
 */
export function statementFor(
  action: RunAction,
  editor: { text: string; lang: QueryLang },
  lastRun: LastRun | null,
): { text: string; lang: QueryLang } | null {
  if (action === 'run') return { text: editor.text, lang: editor.lang };
  return lastRun ? { text: lastRun.text, lang: lastRun.lang } : null;
}

/**
 * Whether the editor no longer holds the query that produced the result on screen.
 *
 * Whitespace at either end is not a change — a trailing newline typed before re-reading a
 * result must not flag it stale. Anything else is: a result pane cannot know which edits are
 * cosmetic, and saying "changed" when it did not matter costs a glance, while saying nothing
 * when it did is J5-F1.
 */
export function editorDiverged(lastRun: Pick<LastRun, 'text' | 'lang' | 'scope'> | null, text: string, lang: QueryLang): boolean {
  if (!lastRun) return false;
  if (lastRun.lang !== lang) return true;
  // A statement or a selection ran: the result still answers the buffer while the buffer still
  // holds that text — the rest of the worksheet is other questions, not an edit of this one.
  if (lastRun.scope === 'statement' || lastRun.scope === 'selection') return !text.includes(lastRun.text.trim());
  return lastRun.text.trim() !== text.trim();
}

/**
 * The schema version a share link names (`&v=`, audit §4.3 S9): the one the run on screen ran on
 * while the editor still holds that run's query — what the link's reader is warned against when
 * theirs differs. A text that never ran (no run, or the editor moved on since) was written against
 * the ACTIVE version, so it names that. Null — no `v` — when the run's version was never known.
 */
export function shareVersion(
  lastRun: Pick<LastRun, 'text' | 'lang' | 'scope' | 'schemaVersion'> | null,
  text: string,
  lang: QueryLang,
  active: number | null,
): number | null {
  return lastRun && !editorDiverged(lastRun, text, lang) ? lastRun.schemaVersion : active;
}

/** What the result pane is showing — carried as `data-state` so a test reads the lifecycle, not copy. */
export type ResultState = 'idle' | 'running' | 'ok' | 'error' | 'stale' | 'stopped';

export function resultState(s: {
  running: boolean;
  stopped: boolean;
  error: string | null;
  hasResult: boolean;
  /** {@link editorDiverged} for the run on screen. */
  stale: boolean;
}): ResultState {
  if (s.running) return 'running';
  if (s.error) return 'error';
  if (s.stopped) return 'stopped';
  if (!s.hasResult) return 'idle';
  return s.stale ? 'stale' : 'ok';
}

export type ExportFormat = 'csv' | 'parquet';

/** What the save dialog offers for each export format (File System Access API, D5). */
export const EXPORT_FILE_TYPES: Record<ExportFormat, { suggestedName: string; description: string; mime: string; extension: string }> = {
  csv: { suggestedName: 'aran-export.csv', description: 'CSV file', mime: 'text/csv', extension: '.csv' },
  parquet: { suggestedName: 'aran-export.parquet', description: 'Parquet file', mime: 'application/vnd.apache.parquet', extension: '.parquet' },
};

/** "412 ms round trip", or "1.2 s round trip" from a second up. */
export function roundTripLabel(ms: number): string {
  return `${formatDuration(ms, { fine: true })} round trip`;
}

/**
 * The query's own trailing LIMIT, when the rows on screen reached it: the answer stopped at the
 * user's cap, so it may not be every matching row (§4.3 S4's "LIMIT applied" banner). Null when
 * there is no LIMIT or the result ended before it.
 */
export function limitReached(text: string, result: { offset?: number; rowCount: number }): number | null {
  const limit = limitOf(text);
  if (limit === null) return null;
  return (result.offset ?? 0) + result.rowCount >= limit ? limit : null;
}

/**
 * The row cap a query sets with its own trailing `LIMIT`, or null.
 *
 * A hint, not a parse — there is no TypeScript OQL parser (D6): it reads only a final
 * `LIMIT <n>`, which is the one place the grammar allows it, so a "LIMIT 5" inside a string
 * literal (followed by its closing quote) is not mistaken for one. Export and save honour the
 * query's LIMIT. Until Tier B's builder sheet (S8) the builder appended one of its own, which is how
 * "every row" silently became 100 (J5-F14); the Start-from examples are the only generated LIMITs now.
 */
export function limitOf(text: string): number | null {
  const m = /\bLIMIT\s+(\d+)\s*;?\s*$/i.exec(text);
  return m ? Number(m[1]) : null;
}

/**
 * What a finished export says: how many rows the file holds (the server's `X-Aran-Row-Count`),
 * and — only when it actually cut the file — that the query's own LIMIT did.
 *
 * `rowCount` is null when the response carried no count (a proxy stripped the header, or an older
 * backend never sent it): the notice then says the file downloaded and states no number, rather
 * than "0 rows" for a file that may hold millions.
 */
export function exportNotice(
  rowCount: number | null, format: ExportFormat, limit: number | null, savedAs: string | null = null,
): string {
  const as = `as ${format === 'csv' ? 'CSV' : 'Parquet'}`;
  // "Downloaded" is the browser's own download (the e2e contract's words); "Saved … to <file>" is the
  // file the person chose in the save dialog, written as the bytes arrived (D5).
  const verb = savedAs === null ? 'Downloaded' : 'Saved';
  const to = savedAs === null ? '' : ` to ${savedAs}`;
  if (rowCount === null) {
    const base = `${verb} the file ${as}${to}; the server did not report its row count.`;
    return limit !== null
      ? `${base} Your query ends in LIMIT ${limit}, so it holds at most ${formatCount(limit)} rows.`
      : base;
  }
  const rows = `${formatCount(rowCount)} row${rowCount === 1 ? '' : 's'}`;
  const base = `${verb} ${rows} ${as}${to}.`;
  return limit !== null && rowCount >= limit
    ? `${base} Your query's LIMIT ${limit} applied — remove it to export every row.`
    : base;
}
