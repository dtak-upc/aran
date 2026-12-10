import React, { useState } from 'react';
import type { OqlRewriteResult, PlacementDecision, PlanScan, PlanningReport, QueryCatalog, QueryRunResult } from '../../services/types';
import { PlanTree, type ScanDescriber } from './PlanTree';
import { ResultTable } from '../ResultTable';
import { ResultChart } from './ResultChart';
import { SimulationBadge } from '../SimulationBadge';
import { QueryErrorCard } from './QueryErrorCard';
import { WbMenu } from './WbMenu';
import { TabList } from '../ui/Tabs';
import { TransferBar } from '../ui/TransferBar';
import { leftoverFileNote, type TransferProgress } from '@/lib/transfer';
import { panelDomId, tabDomId } from '../ui/tabIds';
import { pageStateOf, showPager, prevOffset, nextOffset, pageRangeLabel } from '@/lib/resultPaging';
import { limitReached, resultState, roundTripLabel, type ExportFormat, type QueryLang } from '@/lib/workbenchRun';
import { runTiming } from '@/lib/runTiming';
import { downloadResultCsv } from '@/lib/resultCsv';
import { pageToTsv } from '@/lib/resultTsv';
import { copyText } from '@/lib/clipboard';
import type { QueryFailure } from '@/lib/queryFailure';
import type { ResultView } from '@/lib/worksheetRuns';
import {
  VIA_LABEL, accessLabel, copyAgeLabel, costsLabel, onePathText, placementReasonText, rowsLabel, sourcesRead, viaOf, type SourceReadRow,
} from '@/lib/sourcesRead';
import { wireList, wireValue } from '@/lib/wireJson';

import { formatCount, formatMs } from '@/lib/format';
import { wallClock } from '@/lib/clock';
/**
 * The worksheet's result pane (audit §4.3 S4 and S6): Results | Chart | Plan | Sources read, a meta
 * line, the stacked banners, the grid, the pager and the export menu — every one of them about the
 * run on screen (R3), never the editor.
 *
 * The state matrix lives here, decided once (`workbenchRun.resultState`) and carried as
 * `data-state` = idle | running | ok | error | stale | stopped (a Notebooks graft), so a test reads
 * the lifecycle without reading copy. R4: a running query shows a spinner and nothing else, and a
 * failure is one card in the place of whatever tab was showing — `WorkbenchPage.run` settles on
 * `oql-results` OR `oql-error` and must never find both, or neither once settled.
 *
 * Plan is never the default tab, and only the active tab's content is mounted: `planNodes()` clicks
 * the Plan tab (`oql-profiler`) to reach the tree, and `rows()`/`column()`/`records()` click the
 * Results tab (`oql-tab-results`) when the grid is not on screen (§4.5's page-object change).
 */

/** The result tabs' DOM-id prefix: tabs `wb-result-tab-<view>`, the one panel `wb-result-panel`. */
const RESULT_TABS_ID = 'wb-result';

const TABS: Array<{ id: ResultView; label: string; testId: string }> = [
  { id: 'results', label: 'Results', testId: 'oql-tab-results' },
  { id: 'chart', label: 'Chart', testId: 'oql-tab-chart' },
  // The Plan tab button keeps the old profiler toggle's id — the e2e contract (§4.5).
  { id: 'plan', label: 'Plan', testId: 'oql-profiler' },
  { id: 'sources', label: 'Sources read', testId: 'oql-tab-sources' },
];

/**
 * Says when the plan on screen is not the plan the optimizer would have chosen (D3): the production
 * budget or the wall-clock guard cut planning short. Silent on NONE, which is every plan a person
 * should normally see. In the user's words, with the server setting behind "For admins" (J8-F22):
 * the analyst reading it cannot set an environment variable.
 */
export function PlanningNotice({ planning }: { planning?: PlanningReport | string | null }) {
  const report = wireValue<PlanningReport>(planning);
  if (!report || report.degradation === 'NONE') return null;
  const what = report.degradation === 'STRUCTURAL_FALLBACK'
    ? 'the structural plan — correct, but never costed'
    : 'the best plan found so far — correct, possibly not the cheapest';
  const timed = report.tripped === 'WALL_CLOCK';
  const why = timed
    ? `the ${Math.round(report.elapsedMillis / 1000)}s wall-clock guard`
    : `the ${formatCount(report.budget)}-production budget`;
  return (
    <div className="plan-block result-banner is-warn" data-testid="planning-notice" data-degradation={report.degradation} role="status">
      <div className="plan-head">
        <span className="ochip ochip-int sm">planning cut short</span>
        <span className="plan-sub">
          {why} ended planning after {formatCount(report.productions)} rule productions; this is {what}.
          An administrator can raise the planner’s {timed ? 'time limit' : 'budget'} to plan it fully.
        </span>
        {/* The payload carries the budget but not the time limit, so only the default is named. */}
        <details className="plan-sub">
          <summary>For admins</summary>
          {timed
            ? 'ARAN_PLANNER_WALL_CLOCK_GUARD on the Aran server sets the time limit (20s by default).'
            : <>ARAN_PLANNER_PRODUCTION_BUDGET on the Aran server sets the budget
              (currently {formatCount(report.budget)} productions).</>}
        </details>
      </div>
    </div>
  );
}

/** "planned in 412 ms · 12,340 of 50,000 rule productions" — always present on the Plan tab (S6). */
function PlanningLine({ planning, sqlTier }: { planning: PlanningReport | null; sqlTier: boolean }) {
  return (
    <p className="plan-line" data-testid="oql-planning-line">
      {planning
        ? <>planned in {formatMs(planning.elapsedMillis)} · {formatCount(planning.productions)} of {formatCount(planning.budget)} rule productions</>
        : sqlTier
          ? 'A SQL statement is not planned by Aran — DuckDB runs it as written.'
          : 'The server did not report how this plan was reached.'}
    </p>
  );
}

/**
 * Prev/next over the server's pages. Renders nothing on a single-page result. There is no page
 * COUNT because there is no total: the engine fetches one row past the cap and infers only "there
 * is more" — "page 3 of 47" would be inventing a number.
 */
function ResultPager(props: { result: QueryRunResult; onPage?: (offset: number) => void }) {
  const state = pageStateOf(props.result);
  if (!props.onPage || !showPager(state)) return null;
  return (
    <div className="result-pager" data-testid="oql-pager">
      <button type="button" className="btn btn-ghost sm" data-testid="oql-page-prev"
        disabled={state.offset === 0}
        onClick={() => props.onPage?.(prevOffset(state))}>← prev</button>
      <span className="result-pager-at">rows {pageRangeLabel(state)}</span>
      <button type="button" className="btn btn-ghost sm" data-testid="oql-page-next"
        disabled={!state.hasMore}
        onClick={() => props.onPage?.(nextOffset(state))}>next →</button>
      {/* A page is a new run at another offset, not a cursor over one result: without this a
          user reads pages 1 and 2 as one consistent result when the rows can shift between them. */}
      <p className="result-pager-note" data-testid="oql-pager-note">
        Each page runs the query again. Without ORDER BY on a unique column, pages can repeat or
        skip rows. Export for every row.
      </p>
    </div>
  );
}

/**
 * The editor no longer holds the query that produced this result (J5-F1). "Show it" reveals that
 * query read-only rather than writing it back into the editor (R2).
 */
function StaleBanner(props: { ranText?: string; onRunCurrent?: () => void }) {
  const [shown, setShown] = useState(false);
  return (
    <div className="result-stale" data-testid="oql-stale" role="status">
      <div className="result-stale-row">
        <span className="result-error-icon" aria-hidden="true">⚠</span>
        <span className="result-stale-msg">
          Editor changed since this run — paging, export and save use the query that produced this result.
        </span>
        {props.ranText && (
          <button type="button" className="btn btn-ghost sm" data-testid="oql-stale-show"
            aria-expanded={shown} onClick={() => setShown(v => !v)}>
            {shown ? 'Hide it' : 'Show it'}
          </button>
        )}
        {props.onRunCurrent && (
          <button type="button" className="btn btn-ghost sm" data-testid="oql-stale-run"
            onClick={props.onRunCurrent}>Run current</button>
        )}
      </div>
      {shown && props.ranText && <pre className="result-stale-pre">{props.ranText}</pre>}
    </div>
  );
}

/** D7: stopping the wait is not cancelling the query; the card says what is true (J5-F11). */
function StoppedCard({ explain }: { explain: boolean }) {
  return (
    <div className="result-mid" data-testid="oql-stopped" role="status">
      {explain
        ? 'Stopped waiting for the plan. Aran may still be planning this query on the server. No plan is shown because none belongs to this query.'
        : <>Stopped waiting. Aran may still be finishing this query on the server (up to about four
          minutes). No result is shown because none belongs to this query.</>}
    </div>
  );
}

interface ResultPanelProps {
  running?: boolean;
  /** What is running — an Explain plans, a page fetches, a run runs; the spinner says which. */
  runningKind?: 'run' | 'page' | 'explain';
  result?: QueryRunResult | null;
  /** The SQL of the run on screen (`lastRun.sql`) — shown under that run's plan, never an Explain's. */
  generatedSql?: string;
  explainResult?: OqlRewriteResult | null;
  /** The SQL tier's Explain: the view definitions its statements query (J5-F6). */
  explainDdl?: string | null;
  /**
   * The failed Run or Explain, shown as the error card IN PLACE of the result (R4, §4.3 S5). A
   * check-oql finding never comes here — that is advice in the status bar (`oql-diagnostic`).
   */
  failure?: QueryFailure | null;
  failureLocatable?: boolean;
  onLocateFailure?: (from: number, to: number) => void;
  onFixFailure?: (from: number, to: number, insert: string) => void;
  /** Open a new, empty SQL tab, from a failure whose hint points at SQL mode. */
  onOpenSqlTab?: () => void;
  /** Why a SQL tab cannot open now; the card disables its button and shows this. */
  sqlTabRefusal?: string | null;
  quoteName?: (name: string) => string;
  /** The tab on screen. Controlled when `onView` is given (the worksheet keeps it per run). */
  view?: ResultView;
  onView?: (view: ResultView) => void;
  /** When set, the footer offers "save as data product" (M8). OQL runs only. */
  onSaveAsProduct?: () => void;
  /**
   * Why saving a product is refused to this person (a viewer's sentence): the action stays on
   * screen, disabled, with the sentence beside it. Queries and exports stay theirs.
   */
  saveAsProductBlocked?: string | null;
  /** Re-run the run on screen at another offset (R3). */
  onPage?: (offset: number) => void;
  /**
   * Run the run on screen without the page cap and download it (R3). OQL runs only. The browser's
   * own download: the bytes show as they arrive, but the whole file is held in the tab until the
   * last one, and only then handed to the downloads — J8-F21 is not closed for this path, and the
   * menu says "downloads when complete".
   */
  onExportAll?: (format: ExportFormat) => void;
  /**
   * Offered where the browser can stream a download straight into a file the person picks (the File
   * System Access API — Chromium only): the menu then lists the two "to a file…" items, when the
   * result has more rows than the page, the only
   * export that holds nothing in the tab (UI Tier D5, J8-F21). Absent: only the browser's own
   * download is offered.
   */
  onExportToFile?: (format: ExportFormat) => void;
  /** The run's own trailing LIMIT, said in the menu before the click (J5-F14). */
  exportLimit?: number | null;
  exportNotice?: { tone: 'ok' | 'error'; text: string } | null;
  /**
   * How far the export in flight has got, and what it is (D5); null when none is running. `toFile`
   * names the file the person picked, which already exists: stopping leaves it behind.
   */
  exportProgress?: { progress: TransferProgress; label: string; toFile?: string | null } | null;
  /** The person stops waiting for the export in flight. Never cancels the query on the server (D7). */
  onStopExport?: () => void;
  exporting?: boolean;
  /** The editor no longer holds the run's text (J5-F1): the grid stays, the banner says so. */
  stale?: boolean;
  /** The text of the run on screen — revealed while stale, read for its LIMIT. */
  ranText?: string;
  /** The tier the run on screen ran in. */
  ranLang?: QueryLang;
  /** The ACTIVE schema version the run executed against, and the one active now. */
  ranSchemaVersion?: number | null;
  activeSchemaVersion?: number | null;
  /** What the user waited, send to answer (the meta line's "round trip"). */
  roundTripMs?: number;
  onRunCurrent?: () => void;
  /**
   * The user stopped waiting — `true`, or what for. A stopped Explain left the result it kept on
   * screen, so only the Plan tab shows the stopped card; any other stop replaces every tab.
   */
  stopped?: boolean | 'run' | 'page' | 'explain' | null;
  /** What the idle Results tab says — the blank-tab card and the no-schema guide live in the shell. */
  idleMessage?: React.ReactNode;
  /** The active catalog: names the datasets a plan reads (Sources read, scan labels). */
  catalog?: QueryCatalog | null;
  /** Class names the run's text named (check-oql on that exact text), for "not read — eliminated". */
  namedClasses?: string[] | null;
  /** Open the generated SQL in a new SQL-tier tab (R2: a new tab, never this one's text). */
  onOpenSql?: (sql: string) => void;
}

/** What a copy of the page said once the clipboard took it — from the button and from Ctrl+C alike. */
const copiedNote = (rows: number) => `Copied ${formatCount(rows)} row${rows === 1 ? '' : 's'} of this page as TSV.`;

export function ResultPanel(props: ResultPanelProps) {
  const [localView, setLocalView] = useState<ResultView>(props.view ?? 'results');
  const view: ResultView = props.onView ? (props.view ?? 'results') : localView;
  const setView = (v: ResultView) => (props.onView ? props.onView(v) : setLocalView(v));
  const [prevView, setPrevView] = useState(props.view);
  if (props.view !== prevView) {
    setPrevView(props.view);
    if (props.view !== undefined && !props.onView) setLocalView(props.view);
  }
  const [copyNote, setCopyNote] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  // A copy notice is about one result: a new answer (a run, a page) takes it away.
  const [noteFor, setNoteFor] = useState(props.result);
  if (props.result !== noteFor) {
    setNoteFor(props.result);
    setCopyNote(null);
  }

  const failure = props.failure ?? null;
  const stoppedExplain = props.stopped === 'explain';
  const state = resultState({
    running: !!props.running,
    stopped: !!props.stopped && (!stoppedExplain || view === 'plan'),
    error: failure ? failure.message : null,
    hasResult: !!props.result,
    stale: !!props.stale,
  });
  // R4: a failure replaces the result and a running query shows neither. The result object may
  // still be held by the caller; it is simply not this pane's answer while another state holds.
  const r = state === 'ok' || state === 'stale' ? props.result ?? null : null;
  const paged = !!r && showPager(pageStateOf(r));
  const schemaMoved = props.ranSchemaVersion != null && props.activeSchemaVersion != null
    && props.ranSchemaVersion !== props.activeSchemaVersion;

  async function copyPage() {
    if (!r) return;
    const ok = await copyText(pageToTsv(r));
    // "Copied" only once the clipboard said so (J5-F17); otherwise say how to copy by hand.
    setCopyNote(ok
      ? { tone: 'ok', text: copiedNote(r.rowCount) }
      : { tone: 'error', text: 'Couldn’t reach the clipboard here — select the cells and press Ctrl+C (⌘C) instead.' });
  }

  async function copyIri(iri: string) {
    const ok = await copyText(iri);
    setCopyNote(ok ? { tone: 'ok', text: `Copied ${iri}` } : { tone: 'error', text: `Couldn’t reach the clipboard — the IRI is ${iri}` });
  }

  return (
    <div className="panel result" data-state={state} id="tour-oql-results">
      <div className="result-tabs">
        <div className="rt-lead">
          {/* The one tab strip (components/ui/Tabs), in the workbench's skin (review of C1). */}
          <TabList ariaLabel="Result" tabs={TABS} active={view} onSelect={(id) => setView(id as ResultView)}
            idPrefix={RESULT_TABS_ID} className="rt-list" tabClassName={(on) => `rt${on ? ' is-on' : ''}`} />
          {/* UI-OD6: on every tab, so the result and plan panes both carry it in demo mode — beside
              the tablist, not in it: a tablist owns only tabs (axe aria-required-children). */}
          <SimulationBadge className="ml-2 self-center" />
        </div>
        {r && (
          <div className="rt-meta">
            <span data-testid="oql-meta">
              <b>{formatCount(r.rowCount)}</b> row{r.rowCount === 1 ? '' : 's'}
              {(r.hasMore ?? r.truncated) ? ' · more available' : ''}
              {' · '}{runTiming(r)}
              {props.roundTripMs !== undefined ? ` · ${roundTripLabel(props.roundTripMs)}` : ''}
            </span>
            <button type="button" className="rt-csv" data-testid="oql-copy-tsv"
              title="Copy the rows on this page as tab-separated text — pastes into a spreadsheet as a grid"
              onClick={() => void copyPage()}>⧉ copy TSV</button>
            <WbMenu
              ariaLabel="Export the result"
              label={props.exporting ? '⋯ exporting' : '⤓ export'}
              triggerTestId="oql-export"
              triggerClassName="rt-csv"
              disabled={props.exporting}
              items={[
                {
                  id: 'page', label: 'This page (CSV)', testId: 'oql-export-page',
                  hint: `${formatCount(r.rowCount)} rows`,
                  onSelect: () => downloadResultCsv(r, 'aran-query-page.csv'),
                },
                ...(props.onExportAll ? [
                  // How each one lands is said in the item (J8-F21 is only partly closed): the
                  // browser's own download holds the whole file until its last byte; only the
                  // "to a file…" items, Chromium's, stream to disk as the bytes arrive.
                  {
                    id: 'all-csv', label: 'Every row (CSV)', testId: 'oql-export-all',
                    hint: props.exportLimit != null
                      ? `at most ${formatCount(props.exportLimit)} — your LIMIT; downloads when complete`
                      : 'downloads when complete',
                    hintTestId: props.exportLimit != null ? 'oql-export-limit' : undefined,
                    onSelect: () => props.onExportAll?.('csv'),
                  },
                  {
                    id: 'all-parquet', label: 'Every row (Parquet)', testId: 'oql-export-all-parquet',
                    hint: 'column types kept; downloads when complete',
                    onSelect: () => props.onExportAll?.('parquet'),
                  },
                  // Streaming to a file is for a result larger than the page; with every row on
                  // screen it would be two more items that do what the ones above do.
                  ...(props.onExportToFile && (r.hasMore ?? r.truncated) ? [
                    {
                      id: 'file-csv', label: 'Every row (CSV) to a file…', testId: 'oql-export-file-csv',
                      hint: 'streams to a file as it arrives (Chromium) — for a large result',
                      onSelect: () => props.onExportToFile?.('csv'),
                    },
                    {
                      id: 'file-parquet', label: 'Every row (Parquet) to a file…', testId: 'oql-export-file-parquet',
                      hint: 'streams to a file as it arrives (Chromium)',
                      onSelect: () => props.onExportToFile?.('parquet'),
                    },
                  ] : []),
                ] : []),
              ]}
            />
          </div>
        )}
      </div>
      {props.exportProgress && (
        <div className="result-export-progress">
          <TransferBar
            testId="oql-export-progress"
            progress={props.exportProgress.progress}
            label={props.exportProgress.label}
            preparingNote="Aran runs the whole query first, then sends the file. Stopping ends your wait only — the query keeps running on the server."
            onStop={props.onStopExport}
            stopLabel={props.exportProgress.progress.phase === 'preparing' ? 'Stop waiting' : 'Stop download'}
            stopTitle={props.exportProgress.toFile
              ? `${props.exportProgress.progress.phase === 'preparing' ? 'Ends your wait. The query keeps running on the server.' : 'Stops this download.'} ${leftoverFileNote(props.exportProgress.toFile)}`
              : props.exportProgress.progress.phase === 'preparing'
                ? 'Ends your wait. The query keeps running on the server; no file is downloaded.'
                : 'Stops this download. Nothing is saved.'}
          />
        </div>
      )}
      {props.exportNotice && (
        <div
          className={`result-export-notice${props.exportNotice.tone === 'error' ? ' is-error' : ''}`}
          data-testid="oql-export-notice"
          role={props.exportNotice.tone === 'error' ? 'alert' : 'status'}
        >
          {props.exportNotice.text}
        </div>
      )}
      {copyNote && r && (
        <div className={`result-export-notice${copyNote.tone === 'error' ? ' is-error' : ''}`} data-testid="oql-copy-notice" role="status">
          {copyNote.text}
          <button type="button" className="wb-link" onClick={() => setCopyNote(null)} aria-label="Dismiss">×</button>
        </div>
      )}
      {/* About the run on screen, so on every tab that shows it — a chart, a plan or the sources
          read of a run the editor has moved on from are that run's too (R3). */}
      {r && state === 'stale' && <StaleBanner ranText={props.ranText} onRunCurrent={props.onRunCurrent} />}
      {r && schemaMoved && (
        <div className="result-stale" data-testid="oql-schema-changed" role="status">
          <div className="result-stale-row">
            <span className="result-error-icon" aria-hidden="true">⚠</span>
            <span className="result-stale-msg">
              Schema changed since this run — it ran on v{props.ranSchemaVersion}; v{props.activeSchemaVersion} is active now.
              Run again to query v{props.activeSchemaVersion}.
            </span>
          </div>
        </div>
      )}
      <div className="result-body" id={panelDomId(RESULT_TABS_ID)} role="tabpanel" aria-labelledby={tabDomId(RESULT_TABS_ID, view)}>
        {state === 'error' && failure ? (
          <QueryErrorCard failure={failure} locatable={!!props.failureLocatable}
            onLocate={props.onLocateFailure} onFix={props.onFixFailure} quote={props.quoteName}
            onOpenSqlTab={props.onOpenSqlTab} sqlTabRefusal={props.sqlTabRefusal} />
        ) : state === 'running' ? (
          <div className="result-mid" role="status">
            <span className="spin" /> {props.runningKind === 'explain' ? 'Planning…' : props.runningKind === 'page' ? 'Fetching the page…' : 'Running your query…'}
          </div>
        ) : state === 'stopped' ? (
          <StoppedCard explain={stoppedExplain} />
        ) : view === 'results' ? (
          <ResultsTab {...props} r={r} state={state} paged={paged} onCopyIri={copyIri}
            onCopied={(rows) => setCopyNote({ tone: 'ok', text: copiedNote(rows) })} />
        ) : view === 'chart' ? (
          !r ? <div className="result-mid">Run a query to chart its result.</div> : (
            <>
              {(paged || limitReached(props.ranText ?? '', r) !== null) && (
                <div className="result-trunc" data-testid="oql-chart-scope" role="note">
                  <span className="result-error-icon" aria-hidden="true">⚠</span>
                  <span>{chartScope(r, props.ranText ?? '')}</span>
                </div>
              )}
              <ResultChart result={r} />
            </>
          )
        ) : view === 'plan' ? (
          <PlanTab {...props} r={r} />
        ) : (
          <SourcesTab {...props} r={r} />
        )}
      </div>
      {/* Creating a data product mints a durable artifact: it sits apart from the view controls. */}
      {props.onSaveAsProduct && view === 'results' && r && (
        <div className="result-foot">
          {props.saveAsProductBlocked && (
            <span id="oql-save-product-reason" data-testid="oql-save-product-reason" className="result-foot-reason">
              {props.saveAsProductBlocked}
            </span>
          )}
          <button
            type="button"
            className="rt-product"
            data-testid="oql-save-product"
            title={props.saveAsProductBlocked
              ?? 'Save the query that produced this result as a data product, recorded against the schema version it ran on'}
            disabled={!!props.saveAsProductBlocked}
            aria-describedby={props.saveAsProductBlocked ? 'oql-save-product-reason' : undefined}
            onClick={props.onSaveAsProduct}
          >◈ save as data product</button>
        </div>
      )}
    </div>
  );
}

/** R5: a chart of one page says it is one page — never "first 30 of N" with N this page's rows. */
function chartScope(r: QueryRunResult, ranText: string): string {
  const st = pageStateOf(r);
  const range = pageRangeLabel(st);
  const limit = limitReached(ranText, r);
  if (showPager(st)) return `Chart of rows ${range} only — this result has more rows than this page.`;
  return `Chart of rows ${range} — your query's LIMIT ${formatCount(limit)} applies; the query may match more.`;
}

function ResultsTab(props: ResultPanelProps & {
  r: QueryRunResult | null;
  state: ReturnType<typeof resultState>;
  paged: boolean;
  onCopyIri: (iri: string) => void;
  onCopied: (rows: number) => void;
}) {
  const { r } = props;
  if (!r) return <div className="result-mid">{props.idleMessage ?? 'Run a query to see its result here.'}</div>;
  const limit = limitReached(props.ranText ?? '', r);
  return (
    <>
      {(r.hasMore ?? r.truncated) && (
        <div className="result-trunc" data-testid="oql-truncated">
          <span className="result-error-icon" aria-hidden="true">⚠</span>
          {/*
            Not "increase the LIMIT to retrieve more", which cannot work: the server caps every
            page regardless of the query. The banner names the two routes that do. No total is
            invented — the engine never counts the whole result (resultPaging.ts).
          */}
          Showing rows {formatCount((r.offset ?? 0) + 1)}–
          {formatCount((r.offset ?? 0) + r.rowCount)} of a larger result.
          The server caps a page at {formatCount(r.pageSize ?? r.rowCount)} rows.
          {props.onExportAll && <> Use <b>export → every row</b> for the complete result.</>}
        </div>
      )}
      {limit !== null && !(r.hasMore ?? r.truncated) && (
        <div className="result-trunc" data-testid="oql-limit-applied" role="note">
          <span className="result-error-icon" aria-hidden="true">⚠</span>
          Your query&apos;s LIMIT {formatCount(limit)} applied — it may match more rows. Remove the LIMIT to see them all.
        </div>
      )}
      <PlanningNotice planning={r.planning} />
      {/* A scrollable region is a Tab stop so a keyboard user can scroll it (axe's
          scrollable-region-focusable) — and Ctrl/⌘+C there with nothing selected copies the page
          as TSV; a selection across cells copies those cells (ResultTable). */}
      <div
        className={`result-grid${props.state === 'stale' ? ' result-grid-stale' : ''}`}
        role="region"
        aria-label="Result rows — Ctrl+C here with nothing selected copies this page as TSV"
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable region must be focusable
        tabIndex={0}
        onCopy={(e) => {
          if (e.defaultPrevented || !window.getSelection()?.isCollapsed) return;
          e.preventDefault();
          e.clipboardData.setData('text/plain', pageToTsv(r));
          props.onCopied(r.rowCount);
        }}
      >
        <ResultTable result={r} pageOnly={props.paged} onCopyIri={props.onCopyIri} />
        <ResultPager result={r} onPage={props.onPage} />
      </div>
    </>
  );
}

/** The plan on the Plan tab: the Explain the user asked for, else the run on screen's own plan. */
function planSource(props: ResultPanelProps & { r: QueryRunResult | null }) {
  if (props.explainResult) {
    return {
      fromExplain: true as const,
      logicalPlan: props.explainResult.logicalPlan,
      optimizedPlan: props.explainResult.optimizedPlan,
      planShape: props.explainResult.planShape,
      planShapeText: props.explainResult.planShapeText,
      planning: wireValue<PlanningReport>(props.explainResult.planning),
      sql: props.explainResult.sql,
      scans: wireList<PlanScan>(props.explainResult.scans),
      placement: wireList<PlacementDecision>(props.explainResult.placement),
    };
  }
  const r = props.r;
  if (r && (r.logicalPlan || r.optimizedPlan || r.planShape)) {
    return {
      fromExplain: false as const,
      logicalPlan: r.logicalPlan ?? '',
      optimizedPlan: r.optimizedPlan ?? '',
      planShape: r.planShape,
      planShapeText: r.planShapeText,
      planning: wireValue<PlanningReport>(r.planning),
      sql: props.generatedSql ?? '',
      scans: wireList<PlanScan>(r.scans),
      placement: wireList<PlacementDecision>(r.placement),
    };
  }
  return null;
}

function scanDescriber(scans: PlanScan[] | null, catalog: QueryCatalog | null | undefined): ScanDescriber {
  const rows = sourcesRead({ scans, catalog: catalog ?? null }).rows;
  return (view) => {
    const scan = scans?.find((s) => s.view === view);
    const label = VIA_LABEL[viaOf(view)];
    if (!scan) return { label };
    const forView = rows.filter((row) => row.view === view);
    const dataset = scan.datasetId
      ? forView[0]?.datasetName ?? scan.datasetId
      : forView.length > 0 ? `${forView[0].className ?? ''} (${forView.map((row) => row.datasetName).join(', ')})` : null;
    return { label, dataset };
  };
}

function PlanTab(props: ResultPanelProps & { r: QueryRunResult | null }) {
  if (props.explainDdl) {
    return (
      <div className="explain-wrap" data-testid="oql-explain">
        <PlanningLine planning={null} sqlTier />
        <div className="plan-block">
          <div className="plan-head">
            <span className="ochip ochip-int sm">views</span>
            <span className="plan-sub">what a SQL statement here reads — the src_, w_ and int_ view definitions, as DuckDB DDL</span>
          </div>
          <pre className="plan-pre">{props.explainDdl}</pre>
        </div>
      </div>
    );
  }
  const src = planSource(props);
  if (!src) {
    return (
      <div className="result-mid">
        {props.ranLang === 'sql'
          ? 'A SQL statement runs as written — Explain shows the view definitions it reads.'
          : 'Run or Explain a query to see its plan.'}
      </div>
    );
  }
  return (
    <div className="explain-wrap" data-testid={src.fromExplain ? 'oql-explain' : 'oql-plan'}>
      <PlanningLine planning={src.planning} sqlTier={false} />
      <p className="plan-caption">
        {src.fromExplain
          ? 'Explained from the editor’s text — planned, not run.'
          : 'The plan of the run on screen, as the optimizer chose it.'}
      </p>
      <PlanningNotice planning={src.planning} />
      <PlanTree
        logicalPlan={src.logicalPlan}
        optimizedPlan={src.optimizedPlan}
        planShape={src.planShape}
        planShapeText={src.planShapeText}
        describeScan={scanDescriber(src.scans, props.catalog)}
      />
      {src.sql && (
        <div className="plan-block">
          <div className="plan-head">
            <span className="ochip ochip-int sm">sql</span>
            <span className="plan-sub">generated · internal view names{src.fromExplain ? ' · not executed' : ''}</span>
            <div style={{ flex: 1 }} />
            {props.onOpenSql && (
              <button type="button" className="btn btn-ghost sm" data-testid="oql-open-sql"
                title="Open this SQL in a new tab in the SQL tier — this tab's text is left as it is"
                onClick={() => props.onOpenSql?.(src.sql)}>Open in a SQL tab</button>
            )}
          </div>
          <pre className="plan-pre">{src.sql}</pre>
        </div>
      )}
      {(src.optimizedPlan || src.logicalPlan) && (
        <details className="plan-raw" data-testid="oql-plan-raw">
          <summary>Raw optimizer text</summary>
          {src.optimizedPlan && <><h3 className="plan-raw-h">optimized</h3><pre className="plan-pre">{src.optimizedPlan}</pre></>}
          {src.logicalPlan && <><h3 className="plan-raw-h">logical</h3><pre className="plan-pre">{src.logicalPlan}</pre></>}
        </details>
      )}
    </div>
  );
}

function SourcesTab(props: ResultPanelProps & { r: QueryRunResult | null }) {
  // "copy refreshed 3 h ago" is measured from when this tab was opened — a label, not a clock.
  const [now] = useState(wallClock);
  const src = planSource(props);
  if (!src) {
    return (
      <div className="result-mid">
        {props.ranLang === 'sql'
          ? 'A SQL statement names its own tables — Aran does not trace what it reads.'
          : 'Run or Explain a query to see which sources it reads, and how.'}
      </div>
    );
  }
  if (!src.scans) {
    return <div className="result-mid">The server did not report which relations this plan reads.</div>;
  }
  const read = sourcesRead({
    scans: src.scans,
    placement: src.placement,
    catalog: props.catalog ?? null,
    // Only the run's own text is known to be the one the names came from.
    namedClasses: src.fromExplain ? null : props.namedClasses,
  });
  return (
    <div className="sources-wrap" data-testid="oql-sources">
      <p className="plan-caption">
        {src.fromExplain ? 'What the Explain would read — planned, not run.' : 'What the run on screen read, and how.'}
        {' '}Live reads the source in place; Snapshot reads Aran’s lake copy.
      </p>
      {read.provedEmpty && (
        <p className="result-mid" data-testid="oql-sources-none" role="note">
          Nothing was read: the optimizer proved this query&apos;s result is empty, so no source was scanned.
        </p>
      )}
      {!read.provedEmpty && <table className="rtable sources-table">
        <thead>
          <tr><th scope="col">Dataset</th><th scope="col">Class</th><th scope="col">Read</th><th scope="col">Why</th><th scope="col">Rows</th></tr>
        </thead>
        <tbody>
          {read.rows.map((row) => <SourceRow key={row.key} row={row} now={now} />)}
          {read.eliminated.map((name) => (
            <tr key={`elim-${name}`} data-testid="oql-source-eliminated" data-class={name}>
              <td>—</td><td>{name}</td><td><span className="src-chip is-none">not read</span></td>
              <td colSpan={2}>Join eliminated — the optimizer proved this class adds no rows or columns the query needs.</td>
            </tr>
          ))}
        </tbody>
      </table>}
      {read.rows.some((row) => row.costs) && (
        <p className="plan-caption">
          Placement costs are in λ-weighted rows and are <b>uncalibrated</b> — guesses the cost model has not been measured against.
        </p>
      )}
    </div>
  );
}

function SourceRow({ row, now }: { row: SourceReadRow; now: number }) {
  const access = accessLabel(row.access);
  return (
    <tr data-testid="oql-source-row" data-dataset={row.datasetName} data-access={row.access ?? undefined}>
      <td>
        <span className="src-name">{row.datasetName}</span>
        <span className="src-view" title="The relation the generated SQL names">{row.view} · {VIA_LABEL[row.via]}</span>
      </td>
      <td>{row.className ?? '—'}</td>
      <td>
        <span className={`src-chip is-${access.toLowerCase()}`} data-testid="oql-source-access">{access}</span>
        {row.copyRefreshedAt && <span className="src-age">{copyAgeLabel(row.copyRefreshedAt, now)}</span>}
      </td>
      <td>
        {row.reason
          ? <span className="src-reason" data-testid="oql-source-reason" title={row.reason}>{placementReasonText(row.reason)}</span>
          : <span className="src-dim">{row.dualAccess ? 'No placement decision was reported for this dataset.' : onePathText(row.access)}</span>}
      </td>
      <td>
        {row.rows
          ? <span title={row.costs ? costsLabel(row.costs) : undefined} data-testid="oql-source-rows">{rowsLabel(row.rows)} est.</span>
          : <span className="src-dim">—</span>}
      </td>
    </tr>
  );
}
