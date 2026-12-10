import type { OqlRewriteResult } from '../services/types';
import type { QueryFailure } from './queryFailure';
import type { LastRun } from './workbenchRun';
import { without } from './records';

/**
 * What each worksheet tab's result pane shows (audit §4.3 S5 and the state matrix), kept in memory
 * per tab — a run started in one tab lands in that tab, whichever is on screen when it answers.
 * Never persisted: a worksheet stores text and run metadata, never result rows (§4.3 S9).
 *
 * Pure, so the lifecycle rules are tested without a DOM: R4 (a failure replaces the result; a
 * running query shows neither), R3 (the result actions read `lastRun`, which a failure or a stopped
 * run clears so nothing can act on a result that is not on screen), and "a response nobody is waiting
 * for any more is dropped" (a newer run, or Stop waiting — D7: nothing is cancelled server-side).
 * What the pane shows for these fields — its `data-state` — is decided in one place,
 * `workbenchRun.resultState`, called by `ResultPanel`; the DOM tests assert it on the pane.
 */

export type RunKind = 'run' | 'page' | 'explain';

/**
 * The result pane's tabs (audit §4.3 S4): Results | Chart | Plan | Sources read. Held per tab
 * run, not inside the pane, because what a new answer shows is the run's decision: a Run or a page
 * lands on Results, an Explain on Plan — whichever tab the user was reading. A pane that kept its
 * own tab would leave a fresh result behind the Plan tab, and `WorkbenchPage.run` settles on
 * `oql-results` or `oql-error`, never on a plan.
 */
export type ResultView = 'results' | 'chart' | 'plan' | 'sources';

export interface TabRun {
  running: { kind: RunKind; since: number; seq: number } | null;
  /**
   * What the user stopped waiting for, or null; the server may still be executing it (J5-F11). A
   * stopped run or page took the result with it; a stopped Explain left the result where it was —
   * only the Plan tab is the stopped one (`ResultPanel` decides that from this kind).
   */
  stopped: RunKind | null;
  /** The run whose result is on screen — what every result action executes (R3). */
  lastRun: LastRun | null;
  failure: QueryFailure | null;
  /** Where the failed statement started in the buffer when it was sent, to move the caret. */
  failedFrom: number;
  explain: OqlRewriteResult | null;
  /** The SQL tier's Explain: the view stack its statements query, as DDL. */
  explainDdl: string | null;
  /** Which result tab is showing — set by the last answer, or by the user picking one. */
  view: ResultView;
}

export const IDLE_RUN: TabRun = {
  running: null,
  stopped: null,
  lastRun: null,
  failure: null,
  failedFrom: 0,
  explain: null,
  explainDdl: null,
  view: 'results',
};

export type TabRuns = Record<string, TabRun>;

export type TabRunAction =
  | { type: 'start'; tabId: string; kind: RunKind; seq: number; at: number }
  | { type: 'ran'; tabId: string; seq: number; lastRun: LastRun; sql: string }
  | { type: 'explained'; tabId: string; seq: number; explain?: OqlRewriteResult; ddl?: string }
  | { type: 'failed'; tabId: string; seq: number; failure: QueryFailure; from: number }
  | { type: 'stopped'; tabId: string }
  | { type: 'view'; tabId: string; view: ResultView }
  | { type: 'clear'; tabId: string }
  | { type: 'forget'; tabId: string };

export function runOf(runs: TabRuns, tabId: string): TabRun {
  return runs[tabId] ?? IDLE_RUN;
}

function awaited(run: TabRun, seq: number): boolean {
  return run.running !== null && run.running.seq === seq;
}

export function tabRunsReducer(runs: TabRuns, action: TabRunAction): TabRuns {
  const run = runOf(runs, action.tabId);
  const put = (next: TabRun) => ({ ...runs, [action.tabId]: next });
  switch (action.type) {
    case 'start':
      return put({
        ...run,
        running: { kind: action.kind, since: action.at, seq: action.seq },
        stopped: null,
        failure: null,
        // A run (or a page of one) replaces the plan on screen; an Explain keeps the result.
        ...(action.kind === 'explain' ? {} : { explain: null, explainDdl: null }),
      });
    case 'ran':
      if (!awaited(run, action.seq)) return runs;
      // The SQL a run generated is that run's, kept on it (R3): an Explain's SQL is the Explain's
      // own (`explain.sql`), so the plan of the run on screen never shows another query's SQL.
      return put({ ...run, running: null, lastRun: { ...action.lastRun, sql: action.sql }, failure: null, view: 'results' });
    case 'explained':
      if (!awaited(run, action.seq)) return runs;
      return put({
        ...run,
        running: null,
        explain: action.explain ?? null,
        explainDdl: action.ddl ?? null,
        view: 'plan',
      });
    case 'failed':
      if (!awaited(run, action.seq)) return runs;
      // R4: the failure replaces the result — and with it every action on that result (R3).
      return put({ ...run, running: null, failure: action.failure, failedFrom: action.from, lastRun: null, view: 'results' });
    case 'stopped':
      if (!run.running) return runs;
      if (run.running.kind === 'explain') {
        // An Explain never replaced the result ('start' kept it), so stopping one leaves it too.
        // What goes is any plan: the previous Explain's, kept through 'start', would read on the
        // Plan tab as the answer to the query just stopped (R3). The Plan tab says it was stopped.
        return put({ ...run, running: null, stopped: 'explain', explain: null, explainDdl: null, failure: null, view: 'plan' });
      }
      // No result is shown after Stop waiting: none belongs to the query that was stopped.
      return put({ ...run, running: null, stopped: run.running.kind, lastRun: null, failure: null });
    case 'view':
      return run.view === action.view ? runs : put({ ...run, view: action.view });
    case 'clear':
      return put({ ...IDLE_RUN, running: run.running });
    case 'forget':
      return without(runs, action.tabId);
  }
}
