import { Suspense, lazy, useEffect, useEffectEvent, useMemo, useReducer, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { api, DEADLINES } from '../services/api';
import type { QueryCatalog } from '../services/types';
import { CATALOG_STALE_MS } from '../services/queries';
import { useQueryClient } from '@tanstack/react-query';
import { useDashboardSummary, useQueryCatalog } from '../hooks/queries';
import { queryKeys } from '../services/queryKeys';
import { getCatalogData } from '../lib/workbenchModel';
import { SchemaList } from '../components/workbench/SchemaList';
import { SchemaMap } from '../components/workbench/SchemaMap';
import { ResultPanel } from '../components/workbench/ResultPane';
import { SaveAsProductDialog } from '../components/SaveAsProductDialog';
import { NoSchemaNotice } from '../components/workbench/NoSchemaNotice';
import { InfoTip } from '../components/InfoTip';
import { CONCEPTS } from '../lib/concepts';
import {
  saveHistory, loadHistory, getSharedQuery, buildShareUrl, clearShareParam, getWorksheetLink, clearWorksheetLink, worksheetPath,
  type HistoryEntry, type HistoryInput,
} from '../lib/workbenchStorage';
import './workbench.css';
import { errorMessage, isCancelled } from '@/lib/errors';
import { copyText } from '@/lib/clipboard';
import { canSaveToFile, chooseSaveFile, leftoverFileNote, type SaveTarget, type TransferProgress } from '@/lib/transfer';
import { ShareLinkFallback } from '../components/workbench/ShareLinkFallback';
import { statementFor, editorDiverged, limitOf, exportNotice, shareVersion, EXPORT_FILE_TYPES, type ExportFormat, type QueryLang, type RunScope } from '@/lib/workbenchRun';
import { CHOOSE_PROJECT_SENTENCE, NO_PROJECT_SENTENCE, useProjectsStore, useSchemaProject } from '@/stores/projectsStore';
import { SchemaProjectNotice } from '../components/SchemaProjectNotice';
import { useAuthStore } from '@/stores/authStore';
import {
  MAX_TABS, MAX_TEXT, activeTab, canRestore, initialWorksheet, newTabId, readOnly, savedTabText, tabHolding, tabText, tooLargeToKeep,
  worksheetReducer, type LiveText, type Worksheet, type WorksheetTab,
} from '@/lib/worksheetTabs';
import { runOf, tabRunsReducer, type RunKind } from '@/lib/worksheetRuns';
import { queryFailureOf } from '@/lib/queryFailure';
import { formatOql, jdbcGraphStatement, pythonSnippet, statementAt } from '@/lib/oqlText';
import { oqlName } from '@/lib/oqlFindings';
import { startExamples } from '@/lib/workbenchExamples';
import { DRAWER_BELOW, EDITOR_MIN, clampEditor, loadLayout, saveLayout } from '@/lib/workbenchLayout';
import { isApple, isShortcutLetter, shortcut } from '@/lib/shortcuts';
import { docsUrl } from '@/lib/docsLinks';
import { useToast } from '@/hooks/useToast';
import { Toast } from '../components/ui/Toast';
import { WorksheetTabStrip } from '../components/workbench/WorksheetTabStrip';
import { WorkbenchSidePanel, type SidePanelTab } from '../components/workbench/WorkbenchSidePanel';
import { WorkbenchStatusBar, CHECK_SUMMARY_ID } from '../components/workbench/WorkbenchStatusBar';
import { WbMenu } from '../components/workbench/WbMenu';
import { WbSplitter } from '../components/workbench/WbSplitter';
import { BuilderSheet } from '../components/workbench/BuilderSheet';
import { useCheckOql } from '../components/workbench/useCheckOql';
import { WorksheetsPane } from '../components/workbench/WorksheetsPane';
import { SaveWorksheetDialog } from '../components/workbench/SaveWorksheetDialog';
import { WorksheetConflictDialog } from '../components/workbench/WorksheetConflictDialog';
import { useSavedWorksheets } from '../components/workbench/useSavedWorksheets';
import { useSaveAsProduct } from '../components/workbench/useSaveAsProduct';
import { HistoryPane } from '../components/workbench/HistoryPane';
import { StartFrom } from '../components/workbench/StartFrom';
import { useKeptWorksheet } from '../components/workbench/useKeptWorksheet';
import { useConfirm } from '../components/ui/useConfirm';
import { accessSummary, worksheetState } from '@/lib/worksheetStore';
import { wallClock } from '@/lib/clock';
import type { CursorInfo, WorksheetEditorHandle } from '../components/workbench/WorksheetEditor';

/**
 * The query workbench as a worksheet (audit §4.3 S1, S3, S5; owner ruling UI-OD4): tabs of
 * `{lang, text, lastRun meta}`, one editor, the result below, the schema beside. It replaced the
 * Explore / Visual Builder split; the builder lives on in a sheet that writes its own tabs.
 *
 * The rules it keeps (§4.2):
 * - R1 the text is the query of record: Run sends what the editor holds; check-oql is advice and
 *   never blocks Run.
 * - R2 nothing overwrites text the user typed: a share link, a history entry or the builder opens a
 *   tab; a catalog click, a completion, a did-you-mean or Format is one undoable editor edit.
 * - R3 every result action (pager, export, save) runs `lastRun`, never the editor.
 * - R4 a failure replaces the result; a running query shows neither.
 *
 * The editor is CodeMirror 6 (UI Tier B0's GO), loaded as its own chunk (B0 condition 1). Nothing
 * here may import it statically — `oqlName` and the check findings live in `lib/` for that reason.
 */
const WorksheetEditor = lazy(() => import('../components/workbench/WorksheetEditor'));

/** How long a Run, a page or an Explain may take before the page stops waiting (http.ts `long`). */
const RUN_DEADLINE_S = Math.round(DEADLINES.long / 1000);
/** The SQL tier's Explain lists view definitions — a catalog-sized read (http.ts `catalog`). */
const DDL_DEADLINE_S = Math.round(DEADLINES.catalog / 1000);
/** The side panel's width while the schema map shows — the panel's own maximum (S7: "≥ 480 px"). */
const MAP_MIN_WIDTH = 480;
/** Why an edit is not offered in another member's worksheet. */
const READ_ONLY_REASON = 'This worksheet is read-only — duplicate it to edit';

interface Sent {
  text: string;
  lang: QueryLang;
  scope: RunScope;
  /** Where the text starts in the buffer — to map a failure's position back onto the editor. */
  from: number;
}

/** Whole seconds since `since`, ticking once a second while it is set (the Stop waiting counter). */
function useElapsed(since: number | null): number {
  const [now, setNow] = useState(wallClock);
  useEffect(() => {
    if (since === null) return;
    const t = setInterval(() => setNow(wallClock()), 1000);
    return () => clearInterval(t);
  }, [since]);
  return since === null ? 0 : Math.max(0, Math.floor((now - since) / 1000));
}

export function OqlPlanView() {
  // ── worksheet ────────────────────────────────────────────────────────────
  const [boot] = useState(() => {
    const shared = getSharedQuery();
    // The tabs are kept per user and tenant, like the history (§4.3 S9): read for the session
    // RequireAuth resolved before this page rendered, and written back under that owner only.
    const auth = useAuthStore.getState();
    const tabsOwner = { userId: auth.me?.userId ?? null, tenantId: auth.activeTenantId };
    const first = initialWorksheet(shared, tabsOwner);
    // With MAX_TABS already open a shared link cannot open (worksheetReducer refuses the tab).
    return {
      ws: first,
      tabsOwner,
      shareRefused: !!shared?.text.trim() && !tabHolding(first, shared!),
      /** The schema version the link was shared from (`&v=`), to compare with ACTIVE once known. */
      sharedVersion: shared?.text.trim() ? shared.version : null,
    };
  });
  const [ws, dispatchWs] = useReducer(worksheetReducer, boot.ws);
  /**
   * A shared link is consumed once: a reload must not open it again (J5-F7). Unless it could not
   * open — and then it is not consumed: it stays in the address bar for a reload after closing a
   * tab, and the toast below says so, instead of the link vanishing with nothing opened.
   */
  useEffect(() => { if (!boot.shareRefused) clearShareParam(); }, [boot]);
  const tab = activeTab(ws);
  const text = tabText(tab);
  const lang = tab.lang;

  // ── runs, per tab ───────────────────────────────────────────────────────
  const [runs, dispatchRun] = useReducer(tabRunsReducer, {});
  const run = runOf(runs, tab.id);
  const seq = useRef(0);
  /** The one request each tab waits for; a response for any other is nobody's (D7: no cancel). */
  const awaited = useRef(new Map<string, { seq: number; ctrl: AbortController }>());

  // ── layout ──────────────────────────────────────────────────────────────
  const [layout, setLayout] = useState(() => loadLayout(typeof window === 'undefined' ? 1440 : window.innerWidth));
  const [viewport, setViewport] = useState(() => (typeof window === 'undefined' ? 1440 : window.innerWidth));
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [sideTab, setSideTab] = useState<SidePanelTab>('schema');
  /** The schema panel's view (§4.3 S7): the list is always mounted; the map draws over it. */
  const [schemaView, setSchemaView] = useState<'list' | 'map'>('list');
  useEffect(() => {
    const onResize = () => setViewport(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  /**
   * Only a layout the user chose is remembered: saving the viewport's default would turn "a narrow
   * window starts with a rail" into a stored choice that a wide window then obeys.
   */
  const layoutChosen = useRef(false);
  function chooseLayout(change: (l: typeof layout) => typeof layout) {
    layoutChosen.current = true;
    setLayout(change);
  }
  useEffect(() => { if (layoutChosen.current) saveLayout(layout); }, [layout]);
  const overlay = viewport < DRAWER_BELOW;
  const collapsed = overlay ? !drawerOpen : layout.collapsed;
  function setCollapsed(c: boolean) {
    if (overlay) setDrawerOpen(!c);
    else chooseLayout((l) => ({ ...l, collapsed: c }));
  }
  // Ctrl/⌘+B shows or hides the side panel from the worksheet (§4.3 S1) — captured first, so the
  // editor's contenteditable never takes it as "bold"; but not from a dialog over the worksheet
  // or a form field, where it would act on a panel behind what the user is typing in.
  const onPanelKey = useEffectEvent((e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && isShortcutLetter(e, 'b') && panelKeyApplies(e.target)) {
      e.preventDefault();
      setCollapsed(!collapsed);
    }
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => onPanelKey(e);
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  const apple = useMemo(() => isApple(), []);

  // ── catalog ─────────────────────────────────────────────────────────────
  // Server state in the query cache (UI Tier C7): a return to the workbench paints the schema it
  // last read and re-reads it once older than CATALOG_STALE_MS, and a promote or rollback anywhere
  // — this tab, or another tab of this browser — invalidates it at once (J8-F18), so the editor
  // never offers the previous version's classes for longer than that re-read takes.
  // Each project has a live schema of its own: the workbench reads, checks and runs against the
  // active project's, and reads nothing until one is chosen (the only project of someone in one
  // is chosen for them when the list loads). With no project at all, or several and none chosen,
  // there is no catalog to wait for: the page says which, instead of "Loading the schema…".
  const schemaProject = useSchemaProject();
  const workbenchProjectId = schemaProject.state === 'chosen' ? schemaProject.projectId : null;
  const noProjectToRead = schemaProject.state === 'none' || schemaProject.state === 'unchosen' || schemaProject.state === 'error';
  const catalogQuery = useQueryCatalog(workbenchProjectId);
  // A cached catalog a promote or rollback invalidated is known to be the previous version's: it
  // is not painted as current, nor its classes offered, while the re-read is out or after it
  // failed — a workbench opened after a promote elsewhere in the app used to show "schema v3 ·
  // active" and v3's classes, then warn "v4 is now active" about the user's own promote (review 2
  // of C7). Read off the cache, since the observer's result does not say "invalidated".
  const catalogInvalidated = !!useQueryClient()
    .getQueryState(queryKeys.projectQueryCatalog(workbenchProjectId ?? ''))?.isInvalidated
    && (catalogQuery.isFetching || catalogQuery.error != null);
  const catalog: QueryCatalog | null = catalogInvalidated ? null : catalogQuery.data ?? null;
  // A re-read that fails keeps the catalog it has (the query keeps its data); only a first load
  // or a retry shows the card, and a retry in flight shows the skeleton, so it is seen to happen.
  const catalogError = catalogQuery.error != null && !catalogQuery.isFetching
    ? errorMessage(catalogQuery.error, 'Failed to load the query catalog.')
    : null;
  const retryCatalog = () => void catalogQuery.refetch();
  /** The ACTIVE version the page first saw, so a promote elsewhere shows as "v4 is now active". */
  const [seenVersion, setSeenVersion] = useState<number | null | undefined>(undefined);
  if (seenVersion === undefined && catalog !== null) setSeenVersion(catalog.versionNumber);
  /** The catalog this instant, for a run that settles after a re-read. */
  const catalogRef = useRef<QueryCatalog | null>(null);
  useEffect(() => { catalogRef.current = catalog; }, [catalog]);
  // Returning to the window re-reads a catalog older than its stale time, so a promote made in
  // another browser is noticed (J5-F20). TanStack's own refetch-on-focus is the tab becoming
  // visible again; a window regaining focus while both stayed visible is this listener's.
  const refetchOnFocus = useEffectEvent(() => {
    if (document.visibilityState === 'hidden') return;
    const readAt = Math.max(catalogQuery.dataUpdatedAt, catalogQuery.errorUpdatedAt);
    if (wallClock() - readAt < CATALOG_STALE_MS) return;
    void catalogQuery.refetch();
  });
  useEffect(() => {
    const onFocus = () => refetchOnFocus();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);
  /**
   * What the no-schema guide counts (§4.3 S2): read only while nothing is promoted. Null when it
   * could not be read — the guide then names no number. The dashboard's own cached answer.
   */
  const catalogEmpty = !!catalog?.empty;
  const summaryQuery = useDashboardSummary({ enabled: catalogEmpty });
  const summary = summaryQuery.data ?? (summaryQuery.isError ? null : undefined);
  const catalogData = useMemo(() => getCatalogData(catalog), [catalog]);
  const versionMoved = seenVersion !== undefined && catalog !== null && catalog.versionNumber !== seenVersion;

  // ── editor ──────────────────────────────────────────────────────────────
  const editor = useRef<WorksheetEditorHandle>(null);
  const [cursor, setCursor] = useState<CursorInfo>({ line: 1, column: 1, selected: 0 });
  const check = useCheckOql(workbenchProjectId, text, lang === 'oql' && catalog !== null && !catalog.empty);
  const findings = useMemo(
    () => (check.status === 'refused' ? { text: check.text, items: check.findings } : null),
    // `check` is the hook's stored result object while it stays the same answer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [check.status === 'refused' ? check : null],
  );
  const onType = (t: string) => dispatchWs({ type: 'setText', id: tab.id, lang, text: t });

  // ── notices ─────────────────────────────────────────────────────────────
  const { toast, set: setToast } = useToast(() => (boot.shareRefused ? {
    type: 'error',
    message: `This link opens a shared query, but a worksheet holds at most ${MAX_TABS} tabs. Close one and reload — the link stays in the address bar.`,
  } : null));
  /**
   * One step of undo for closing or clearing a tab — offered for ten seconds (§6.3's UNDO pill).
   * `refused` says why it cannot be taken right now (a closed tab, into a full worksheet): the pill
   * says so instead of applying an undo that would drop something else.
   */
  const [undo, setUndo] = useState<{ label: string; apply: () => void; refused?: (now: Worksheet) => string | null } | null>(null);
  useEffect(() => {
    if (!undo) return;
    const t = setTimeout(() => setUndo(null), 10_000);
    return () => clearTimeout(t);
  }, [undo]);
  const [copyFallback, setCopyFallback] = useState<{ text: string; noun: string } | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);
  /** A shared link from another schema version, warned once the ACTIVE version is known (§4.3 S9). */
  const [sharedVersionSeen, setSharedVersionSeen] = useState(false);
  /** The version the last link that opened was shared from — the mount's, or one followed later. */
  const [sharedVersion, setSharedVersion] = useState<number | null>(boot.shareRefused ? null : boot.sharedVersion);
  /** A blank Run is answered here, client-side (§4.3 S2), not sent. */
  const [blankRunTab, setBlankRunTab] = useState<string | null>(null);

  // ── history ─────────────────────────────────────────────────────────────
  // Per user and tenant (§4.3 S9): a shared browser does not hand one account's queries to another.
  const userId = useAuthStore((st) => st.me?.userId ?? null);
  const tenantId = useAuthStore((st) => st.activeTenantId);
  const owner = useMemo(() => ({ userId, tenantId }), [userId, tenantId]);
  const [history, setHistory] = useState<HistoryEntry[]>(() => loadHistory(owner));
  const [historyOwner, setHistoryOwner] = useState(owner);
  if (historyOwner !== owner) {
    // The session resolved after the page did: read that user's own list.
    setHistoryOwner(owner);
    setHistory(loadHistory(owner));
  }
  function remember(entry: HistoryInput) {
    saveHistory(entry, owner);
    setHistory(loadHistory(owner));
  }

  // ── saved worksheets (W-B9): the project's list, open, save, read-only, conflicts ──
  const projects = useProjectsStore((s) => s.projects);
  const projectsStatus = useProjectsStore((s) => s.status);
  const projectsError = useProjectsStore((s) => s.error);
  const loadProjects = useProjectsStore((s) => s.load);
  const activeProjectId = useProjectsStore((s) => s.activeProjectId);
  const setActiveProject = useProjectsStore((s) => s.setActiveProject);
  const worksheetsVisible = sideTab === 'worksheets' && !collapsed;
  // The shell's top bar loads the projects; a workbench reached first, or after a failure, asks
  // once its Worksheets tab is shown — the only place here that names a project. A failed load is
  // asked again there, and said with a retry until it answers: never an empty picker.
  const loadProjectsIfNeeded = useEffectEvent(() => {
    if (projectsStatus === 'idle' || projectsStatus === 'error') void loadProjects();
  });
  const projectsLoad = { status: projectsStatus, error: projectsError, onRetry: () => void loadProjects() };
  useEffect(() => { if (worksheetsVisible) loadProjectsIfNeeded(); }, [worksheetsVisible]);
  const [confirm, confirmElement] = useConfirm();
  /** The editor's buffer this instant — a keystroke reaches the worksheet one render later. */
  const liveText: LiveText = () => {
    const live = editor.current?.current();
    if (!live) return null;
    // docKey is `${tab.id}:${lang}` (the editor's one state per buffer).
    const at = live.docKey.lastIndexOf(':');
    const tier = live.docKey.slice(at + 1);
    return tier === 'oql' || tier === 'sql' ? { tabId: live.docKey.slice(0, at), lang: tier, text: live.text } : null;
  };
  const saved = useSavedWorksheets({
    ws,
    dispatch: dispatchWs,
    projectId: activeProjectId,
    listVisible: worksheetsVisible,
    confirm,
    toast: setToast,
    onTabsReplaced: (ids) => ids.forEach((id) => { stopWaiting(id); dispatchRun({ type: 'forget', tabId: id }); }),
    liveText,
  });
  // The tabs in this browser: the binding at once, text on a debounce flushed on leaving (W-B9).
  useKeptWorksheet(ws, boot.tabsOwner, liveText);
  // Ctrl/⌘+S saves the worksheet (§4.3 S9) — from the editor as from anywhere on the page, and
  // never the browser's "save page", which would download the app's HTML. Not under a dialog,
  // which owns its own Enter and has nothing to do with this save. Captured first, like Ctrl/⌘+B.
  const onSaveKey = useEffectEvent((e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && isShortcutLetter(e, 's')) {
      e.preventDefault();
      if (!modalOpen()) void saved.save();
    }
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => onSaveKey(e);
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  const saveDialogOpen = !!saved.dialog;
  useEffect(() => { if (saveDialogOpen) loadProjectsIfNeeded(); }, [saveDialogOpen]);
  const sheetReadOnly = readOnly(ws);
  // "From worksheet X" on a product (W-B10) links here with the worksheet, its project and the
  // tab; consumed once, like a share link, so a reload does not reopen it over later work.
  const openLinkedWorksheet = useEffectEvent((search?: string) => {
    const link = getWorksheetLink(search);
    if (!link) return;
    clearWorksheetLink();
    if (link.projectId !== activeProjectId) setActiveProject(link.projectId);
    void saved.open(link.projectId, link.worksheetId, link.tabId);
  });
  useEffect(() => { openLinkedWorksheet(); }, []);

  // A link followed while the workbench is already open — the ⌘K palette's integrated class or
  // saved worksheet — changes only the query string, and the page stays mounted: the mount's reads
  // above (`boot`, openLinkedWorksheet) never saw it, so the pick opened nothing while the palette
  // closed as if it had worked (C4 review). Each later location on this page is read as a mount
  // reads one: a shared query opens a tab (or selects the tab already holding it), a worksheet link
  // opens the worksheet, and either is consumed so a reload does not reopen it.
  const location = useLocation();
  const mountedAt = useRef(location.key);
  const followLink = useEffectEvent((search: string) => {
    const shared = getSharedQuery(search);
    if (shared) {
      const title = shared.title ?? 'Shared query';
      const same = tabHolding(ws, shared);
      if (same) dispatchWs({ type: 'select', id: same.id });
      else if (ws.tabs.length >= MAX_TABS) {
        setToast({ type: 'error', message: `A worksheet holds at most ${MAX_TABS} tabs, so “${title}” did not open. Close one and choose it again.` });
      } else openTab(title, shared.lang, shared.text);
      clearShareParam();
      setSharedVersion(same || ws.tabs.length < MAX_TABS ? shared.version : null);
      setSharedVersionSeen(false);
    }
    openLinkedWorksheet(search);
  });
  useEffect(() => {
    if (location.key !== mountedAt.current) followLink(location.search);
  }, [location.key, location.search]);

  // ── running ─────────────────────────────────────────────────────────────
  function begin(tabId: string, kind: RunKind): { seq: number; ctrl: AbortController } {
    awaited.current.get(tabId)?.ctrl.abort();
    const next = { seq: ++seq.current, ctrl: new AbortController() };
    awaited.current.set(tabId, next);
    dispatchRun({ type: 'start', tabId, kind, seq: next.seq, at: wallClock() });
    // An export notice is about the result it exported (R3): whatever this starts — a run, a page,
    // an Explain — replaces that result or the pane over it, so "Downloaded N rows" goes with it.
    setExportResult((r) => (r && r.tabId === tabId ? null : r));
    return next;
  }

  function isAwaited(tabId: string, s: number): boolean {
    return awaited.current.get(tabId)?.seq === s;
  }

  function settled(tabId: string, s: number) {
    if (isAwaited(tabId, s)) awaited.current.delete(tabId);
  }

  /**
   * The project a run, an explain or an export goes to; refused in words when none is chosen. A
   * Run pressed before the project list has loaded waits for it: loading it chooses the only
   * project of someone in one, and refusing that first Run would be a race the user cannot see.
   */
  async function runProject(): Promise<string> {
    const projects = useProjectsStore.getState();
    if (!projects.activeProjectId && projects.status !== 'ready') await loadProjects();
    const after = useProjectsStore.getState();
    if (after.activeProjectId) return after.activeProjectId;
    // No server can be asked which schema a person with no project means, so the client answers
    // as the engine does for a project with nothing promoted: the no-schema card, its link to
    // Versions kept, with a sentence that is true for this person.
    if (after.status === 'ready' && after.projects.length === 0) {
      throw Object.assign(new Error(NO_PROJECT_SENTENCE), { errorCode: 'NO_SCHEMA' });
    }
    // A list that could not be read says nothing about how many projects there are: answering
    // "choose a project" would contradict the page's own notice, which names the failure.
    if (after.status === 'error') throw after.loadError ?? new Error(after.error ?? 'Failed to load projects');
    throw Object.assign(new Error(CHOOSE_PROJECT_SENTENCE), { kind: 'no-project' });
  }

  /** Execute one statement at one offset in one tab, and make it that tab's result. */
  async function execute(tabId: string, stmt: Sent, offset: number) {
    const sentAt = wallClock();
    const { seq: s, ctrl } = begin(tabId, offset > 0 ? 'page' : 'run');
    try {
      let result;
      let sql: string;
      if (stmt.lang === 'sql') {
        result = await api.runQuery(await runProject(), stmt.text, { signal: ctrl.signal, offset });
        sql = stmt.text;
      } else {
        const res = await api.runOql(await runProject(), stmt.text, { signal: ctrl.signal, offset });
        result = res.result;
        sql = res.sql;
      }
      if (!isAwaited(tabId, s)) return;
      const schemaVersion = catalogRef.current?.versionNumber ?? null;
      const roundTripMs = wallClock() - sentAt;
      dispatchRun({ type: 'ran', tabId, seq: s, lastRun: { text: stmt.text, lang: stmt.lang, schemaVersion, result, scope: stmt.scope, roundTripMs, ranAt: wallClock() }, sql });
      // History records the query, not the page — paging through one result must not fill it.
      if (offset === 0) {
        remember({
          query: stmt.text, lang: stmt.lang, status: 'ok', rowCount: result.rowCount,
          hasMore: !!(result.hasMore ?? result.truncated), plannedMs: result.planning?.elapsedMillis ?? null,
          ranMs: result.elapsedMs, schemaVersion,
        });
        dispatchWs({
          type: 'ran', id: tabId,
          meta: {
            text: stmt.text, lang: stmt.lang, schemaVersion, ranAt: wallClock(), rowCount: result.rowCount,
            hasMore: !!(result.hasMore ?? result.truncated), plannedMs: result.planning?.elapsedMillis ?? null,
            ranMs: result.elapsedMs ?? null, access: accessSummary(result.scans),
          },
        });
      }
    } catch (e: unknown) {
      if (!isAwaited(tabId, s) || isCancelled(e)) return;
      const failure = queryFailureOf(e, stmt, RUN_DEADLINE_S);
      dispatchRun({ type: 'failed', tabId, seq: s, failure, from: stmt.from });
      // A failed run is history too — "what did I try" includes what did not work (§4.3 S9).
      if (offset === 0) {
        remember({ query: stmt.text, lang: stmt.lang, status: 'error', error: failure.heading, schemaVersion: catalogRef.current?.versionNumber ?? null });
      }
    } finally {
      settled(tabId, s);
    }
  }

  /** "Stop waiting", not cancel (D7): the server may still finish; no result is shown (J5-F11). */
  function stopWaiting(tabId: string) {
    const current = awaited.current.get(tabId);
    if (!current) return;
    awaited.current.delete(tabId);
    current.ctrl.abort();
    dispatchRun({ type: 'stopped', tabId });
  }

  function send(stmt: Sent | null) {
    if (!stmt || !stmt.text.trim()) {
      setBlankRunTab(tab.id);
      return;
    }
    setBlankRunTab(null);
    void execute(tab.id, stmt, 0);
  }

  /**
   * While this tab waits for an answer, Run, Run at cursor, Run selection and Explain do nothing —
   * the toolbar shows Stop waiting in their place, and the editor's shortcuts must not get around
   * it: starting another request would drop the one in flight without the "stopped waiting" card
   * that says the server may still be running it (D7).
   */
  const busy = () => run.running !== null;

  /** Run executes the editor text — the text is the query of record (R1). */
  function runAll() {
    if (busy()) return;
    const stmt = statementFor('run', { text, lang }, run.lastRun);
    send(stmt && { ...stmt, scope: 'all', from: 0 });
  }

  function runSelection() {
    if (busy()) return;
    const sel = editor.current?.selection();
    if (!sel || sel.to <= sel.from) return;
    send({ text: text.slice(sel.from, sel.to), lang, scope: 'selection', from: sel.from });
  }

  /**
   * The statement at the caret (split on `;` outside strings — §4.6); a selection wins. In the SQL
   * tier the whole buffer is the statement unless something is selected.
   */
  function runAtCursor() {
    if (busy()) return;
    const sel = editor.current?.selection() ?? { from: 0, to: 0, head: 0 };
    if (sel.to > sel.from) {
      runSelection();
      return;
    }
    if (lang === 'sql') {
      send({ text, lang, scope: 'all', from: 0 });
      return;
    }
    const st = statementAt(text, sel.head);
    send(st && { text: st.text, lang, scope: st.text === text.trim() ? 'all' : 'statement', from: st.from });
  }

  /** The pager re-runs the query on screen at another offset, never the edited editor (R3, J5-F1). */
  function page(offset: number) {
    const lr = run.lastRun;
    const stmt = statementFor('page', { text, lang }, lr);
    if (stmt && lr) void execute(tab.id, { ...stmt, scope: lr.scope ?? 'all', from: 0 }, offset);
  }

  async function explain() {
    if (busy()) return;
    const tabId = tab.id;
    if (lang === 'oql' && !text.trim()) {
      setBlankRunTab(tabId);
      return;
    }
    setBlankRunTab(null);
    const sent: Sent = { text, lang, scope: 'all', from: 0 };
    const { seq: s, ctrl } = begin(tabId, 'explain');
    try {
      if (lang === 'sql') {
        // A hand-written statement has no plan here; what its author needs is the view stack it
        // queries — the real view and column names — which is what `explain` returns (J5-F6).
        const ddl = (await api.explainQuery(await runProject())).join(';\n\n');
        if (isAwaited(tabId, s)) dispatchRun({ type: 'explained', tabId, seq: s, ddl });
      } else {
        const res = await api.rewriteOql(await runProject(), text, { signal: ctrl.signal });
        if (isAwaited(tabId, s)) dispatchRun({ type: 'explained', tabId, seq: s, explain: res });
      }
    } catch (e: unknown) {
      if (!isAwaited(tabId, s) || isCancelled(e)) return;
      dispatchRun({ type: 'failed', tabId, seq: s, failure: queryFailureOf(e, sent, lang === 'sql' ? DDL_DEADLINE_S : RUN_DEADLINE_S), from: 0 });
    } finally {
      settled(tabId, s);
    }
  }

  // ── export and save: both execute lastRun (R3) ──────────────────────────
  const [exporting, setExporting] = useState(false);
  /** What the last export did (J5-F14). An export failure is not a query failure: the result stays. */
  const [exportResult, setExportResult] = useState<{ tabId: string; tone: 'ok' | 'error'; text: string } | null>(null);
  /** How far the export in flight has got (D5), with the tab it belongs to — a result pane shows only its own. */
  const [exportProgress, setExportProgress] = useState<{ tabId: string; label: string; progress: TransferProgress; toFile: string | null } | null>(null);
  /** The wait on the export in flight: aborting it ends the wait, never the query on the server (D7). */
  const exportAbort = useRef<AbortController | null>(null);
  const canExportToFile = canSaveToFile();

  /**
   * Export every row of the run on screen (R3). `toFile` streams the bytes into a file the person
   * picks as they arrive — nothing is held in the tab — and is only offered where the browser has a
   * save picker. The picker is asked for FIRST: it needs this click's user activation, which a
   * query that runs for minutes would have outlived.
   */
  async function exportAll(format: ExportFormat, toFile = false) {
    const stmt = statementFor('export', { text, lang }, run.lastRun);
    if (!stmt || stmt.lang !== 'oql') return;
    const tabId = tab.id;
    let target: SaveTarget | null = null;
    if (toFile) {
      try {
        target = await chooseSaveFile(EXPORT_FILE_TYPES[format]);
      } catch (e: unknown) {
        setExportResult({ tabId, tone: 'error', text: `Could not open the save dialog: ${errorMessage(e, 'the browser refused')}` });
        return;
      }
      if (!target) return; // closed the picker: a choice, not a failure
    }
    const label = `Exporting every row as ${format === 'csv' ? 'CSV' : 'Parquet'}${target ? ` to ${target.name}` : ''}`;
    const abort = new AbortController();
    exportAbort.current = abort;
    setExporting(true);
    setExportResult(null);
    setExportProgress({ tabId, label, progress: { phase: 'preparing', loaded: 0, total: null }, toFile: target?.name ?? null });
    try {
      const rows = await api.exportOql(await runProject(), stmt.text, format, {
        signal: abort.signal,
        saveTo: target ?? undefined,
        onProgress: (progress) => setExportProgress((cur) => (cur && cur.tabId === tabId ? { ...cur, progress } : cur)),
      });
      setExportResult({ tabId, tone: 'ok', text: exportNotice(rows, format, limitOf(stmt.text), target?.name ?? null) });
    } catch (e: unknown) {
      // Stopping the wait is the person's own act: said plainly, not as a failure. A picked file
      // was created by the picker, so whatever ended the export says what is left of it.
      const stopped = isCancelled(e);
      const text = stopped ? errorMessage(e, 'Stopped waiting for the export.') : `Export failed: ${errorMessage(e, 'the request failed')}`;
      const left = target ? `${/[.!?]$/.test(text) ? '' : '.'} ${leftoverFileNote(target.name)}` : '';
      setExportResult({ tabId, tone: stopped ? 'ok' : 'error', text: `${text}${left}` });
    } finally {
      exportAbort.current = null;
      setExportProgress(null);
      setExporting(false);
    }
  }

  const product = useSaveAsProduct({ ws, text, lang, activeSchemaVersion: catalog?.versionNumber ?? null });

  // ── tabs ────────────────────────────────────────────────────────────────
  /** Open `body` in a new tab (R2: a gesture from outside the editor never replaces its text). */
  function openTab(title: string, tabLang: QueryLang, body: string, origin?: 'builder'): string | null {
    if (ws.tabs.length >= MAX_TABS) {
      setToast({ type: 'error', message: `A worksheet holds at most ${MAX_TABS} tabs. Close one to open another.` });
      return null;
    }
    const id = newTabId();
    dispatchWs({ type: 'open', id, title, lang: tabLang, text: body, origin });
    return id;
  }

  function closeTab(id: string) {
    const index = ws.tabs.findIndex((t) => t.id === id);
    const closing = ws.tabs[index];
    if (!closing) return;
    stopWaiting(id);
    dispatchWs({ type: 'close', id });
    dispatchRun({ type: 'forget', tabId: id });
    if (closing.buffers.oql.trim() || closing.buffers.sql.trim()) {
      setUndo({
        label: `Closed “${closing.title}”.`,
        apply: () => dispatchWs({ type: 'restore', tab: closing, index }),
        refused: (now) => (canRestore(now) ? null
          : `Closed “${closing.title}”. The worksheet is full — it holds at most ${MAX_TABS} tabs; close one, then Undo.`),
      });
    }
  }

  function clearTab() {
    const before = text;
    if (!before) return;
    editor.current?.rewrite('');
    dispatchRun({ type: 'clear', tabId: tab.id });
    const id = tab.id;
    const tier = lang;
    // Restored as the tab's own text again; on screen it lands as one undoable edit.
    setUndo({ label: 'Tab cleared.', apply: () => dispatchWs({ type: 'setText', id, lang: tier, text: before }) });
  }

  function openHistory(entry: HistoryEntry) {
    const tier = entry.lang ?? 'oql';
    const same = ws.tabs.find((t) => t.lang === tier && tabText(t).trim() === entry.query.trim());
    if (same) dispatchWs({ type: 'select', id: same.id });
    else openTab('From history', tier, entry.query);
    if (overlay) setDrawerOpen(false);
  }

  // ── catalog gestures: inside the editor, one undoable edit each (R2) ─────
  // Another member's worksheet takes none of them (the editor drops the change, R1); a gesture that
  // visibly did nothing is one the user repeats, so the read-only banner says why instead.
  const [readOnlyRefusal, setReadOnlyRefusal] = useState<string | null>(null);
  function writable(): boolean {
    if (!sheetReadOnly) return true;
    setReadOnlyRefusal(ws.binding?.id ?? '');
    return false;
  }
  function insertName(name: string) {
    if (writable()) editor.current?.insertAtCaret(name);
  }
  function fixRange(from: number, to: number, insert: string) {
    if (writable()) editor.current?.replaceRange(from, to, insert);
  }

  // ── builder ─────────────────────────────────────────────────────────────
  const [builderOpen, setBuilderOpen] = useState(false);
  const [builderTabId, setBuilderTabId] = useState<string | null>(null);
  /** The tab the builder last opened, while it is still the builder's to update (R2). */
  const builderTab: WorksheetTab | undefined = ws.tabs.find((t) => t.id === builderTabId && t.origin === 'builder' && !t.touched);
  /** The builder's last tab, when someone has typed there since — it is theirs now, and the sheet says so. */
  const detachedBuilderTab = ws.tabs.find((t) => t.id === builderTabId && t.origin === 'builder' && t.touched);

  // ── share and copy ──────────────────────────────────────────────────────
  async function copySnippet(snippet: string, what: string) {
    if (await copyText(snippet)) {
      setCopyFallback(null);
      setToast({ type: 'success', message: `Copied ${what} to the clipboard.` });
    } else {
      setCopyFallback({ text: snippet, noun: 'snippet' });
    }
  }

  // A tab whose text is the saved worksheet's shares the worksheet, open on that tab, so a colleague
  // gets every tab; an unsaved worksheet, or a tab edited since the save, shares its query alone.
  const savedShare = ws.binding && savedTabText(ws.binding, ws.activeId, lang) === text ? ws.binding : null;
  const shareTitle = savedShare
    ? 'Copy a link to this saved worksheet, open on this tab'
    : ws.binding
      ? 'Copy a link to this query: its edits are not saved, so the worksheet would not show them'
      : 'Copy a link to this query: the worksheet is not saved';

  // J5-F17: "copied" only when the write resolved; otherwise hand the link over to copy by hand.
  async function copyShareLink() {
    // `v`: the version a reader is warned about when theirs differs (§4.3 S9) — the one this text
    // ran on, when the run on screen is this text's; else the active one it was written against.
    const url = savedShare
      ? new URL(worksheetPath(savedShare.projectId, savedShare.id, ws.activeId), window.location.href).toString()
      : buildShareUrl(text, lang, shareVersion(run.lastRun, text, lang, catalog?.versionNumber ?? null));
    if (await copyText(url)) {
      setCopyFallback(null);
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 2000);
    } else {
      setCopyFallback({ text: url, noun: 'link' });
    }
  }

  // ── editor splitter ─────────────────────────────────────────────────────
  const mainRef = useRef<HTMLDivElement>(null);
  const setEditorHeight = (h: number) => {
    const available = mainRef.current?.clientHeight || Number.POSITIVE_INFINITY;
    chooseLayout((l) => ({ ...l, editor: clampEditor(h, available) }));
  };

  // ── derived ─────────────────────────────────────────────────────────────
  const stale = editorDiverged(run.lastRun, text, lang);
  const runningTabs = useMemo(() => new Set(Object.entries(runs).filter(([, r]) => r.running).map(([id]) => id)), [runs]);
  const elapsed = useElapsed(run.running?.since ?? null);
  const failure = run.failure;
  // The failure's location points into the text that was sent; it still points into the editor
  // while the editor holds that text at the same place.
  const failureLocatable = !!failure && text.slice(run.failedFrom, run.failedFrom + failure.text.length) === failure.text;
  const examples = startExamples(catalog, lang);
  const sourceTables = lang === 'sql' ? sourceTablesOf(catalog) : undefined;

  const idleMessage = schemaProject.state === 'none' ? (
    <NoSchemaNotice noProject />
  ) : schemaProject.state === 'unchosen' || schemaProject.state === 'error' ? (
    <SchemaProjectNotice project={schemaProject} testId="wb-no-project" className="wb-guide-p" />
  ) : catalog?.empty ? (
    <NoSchemaNotice summary={summary} projectId={workbenchProjectId} />
  ) : !text.trim() && catalog === null && !catalogError ? (
    // The state matrix's "catalog loading": a skeleton, not a Start-from card with no examples
    // that reads as a schema with nothing to start from. The editor and Run stay usable.
    <div className="wb-skeleton" role="status" data-testid="wb-start-loading">Loading the schema…</div>
  ) : !text.trim() ? (
    <StartFrom
      examples={examples}
      history={history.filter((h) => (h.lang ?? 'oql') === lang).slice(0, 5)}
      lang={lang}
      onBuild={() => setBuilderOpen(true)}
      // The card shows only on a blank tab, so a pick lands in it — §4.2 R2's "reuse the blank
      // tab" for an outside gesture — at the caret, as one undoable edit; nothing is replaced.
      onPick={(t) => { insertName(t); setBlankRunTab(null); }}
    />
  ) : 'Run the query to see its result here.';

  // ── panes ───────────────────────────────────────────────────────────────
  const schemaPane = (
    <div className="wb-schema" id="tour-oql-schema">
      {catalogError && !catalog ? (
        <div className="panel" data-testid="catalog-error" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="result-error" role="alert"><span className="result-error-icon">⚠</span>{catalogError}</div>
          <button type="button" className="btn btn-ghost sm" onClick={retryCatalog} style={{ alignSelf: 'flex-start' }}>↻ retry</button>
        </div>
      ) : (
        <>
          {!catalog && (noProjectToRead
            ? <p className="wb-side-hint" data-testid="catalog-no-project">
                {schemaProject.state === 'none' ? 'No schema to list: you have no project yet.'
                  : schemaProject.state === 'unchosen' ? 'No schema to list: no project is chosen.'
                  : 'No schema to list: your projects could not be read.'}
              </p>
            : <div className="wb-skeleton" role="status" data-testid="catalog-loading">Loading the schema…</div>)}
          <div className="seg schema-views" role="group" aria-label="Schema view">
            {(['list', 'map'] as const).map((v) => (
              <button key={v} type="button" className={`seg-btn${schemaView === v ? ' is-on' : ''}`} aria-pressed={schemaView === v}
                data-testid={`schema-view-${v}`} onClick={() => setSchemaView(v)}>{v === 'list' ? 'List' : 'Map'}</button>
            ))}
          </div>
          {/* Hidden, never unmounted, under the map: the e2e page object reads its ids with
              evaluateAll whichever view is showing (§4.3 S7). */}
          <div hidden={schemaView === 'map'} className="schema-list-wrap">
            <SchemaList
              catalog={catalog}
              lang={lang}
              sourceTables={sourceTables}
              onInsert={insertName}
              onCopy={(t, what) => void copySnippet(t, what)}
            />
          </div>
          {schemaView === 'map' && (
            <SchemaMap catalog={catalog} lang={lang} onInsert={insertName} onOpenTab={(title, body) => openTab(title, 'oql', body)} />
          )}
        </>
      )}
      <p className="wb-side-hint">
        {sheetReadOnly
          ? 'This worksheet is read-only, so a name is not written into it — duplicate it to edit, or copy a name.'
          : schemaView === 'list'
          ? 'Click a name to write it at the caret; a class row opens its properties.'
          : lang === 'sql'
          ? 'Double-click a class (or Shift+Enter) to write its int_ view at the caret; click two to find a path.'
          : 'Double-click a class (or Shift+Enter) to write its name at the caret; click two to find a path.'}
      </p>
    </div>
  );

  const worksheetsPane = (
    <WorksheetsPane
      ws={ws}
      projects={projects}
      projectsLoad={projectsLoad}
      projectId={activeProjectId}
      onProjectChange={setActiveProject}
      list={saved.list}
      busy={saved.busy}
      onRetry={() => saved.refreshList()}
      onOpen={(w) => { void saved.open(w.projectId, w.id, null, w.version).then((ok) => { if (ok && overlay) setDrawerOpen(false); }); }}
      onSave={() => void saved.save()}
      onSaveAs={() => saved.openDialog('new')}
      onRename={() => saved.openDialog('rename')}
      onDuplicate={() => saved.openDialog('copy')}
      onDelete={() => void saved.remove()}
      onNewWorksheet={() => void saved.startNew()}
      onSelectTab={(id) => { dispatchWs({ type: 'select', id }); if (overlay) setDrawerOpen(false); }}
      onNewTab={() => dispatchWs({ type: 'new' })}
      saveShortcut={apple ? 'Meta+S' : 'Control+S'}
    />
  );

  const historyPane = <HistoryPane history={history} onOpen={openHistory} />;

  const running = run.running !== null;
  const hasSelection = cursor.selected > 0;
  const runMenuItems = [
    { id: 'statement', label: 'Run statement at cursor', hint: shortcut('runStatement', apple), onSelect: runAtCursor, testId: 'oql-run-statement' },
    {
      id: 'selection', label: 'Run selection', onSelect: runSelection, testId: 'oql-run-selection',
      disabled: !hasSelection, reason: 'Select some text first',
    },
  ];
  const moreMenuItems = [
    {
      id: 'python', label: 'Copy as Python (aran_client)', testId: 'wb-copy-python',
      disabled: lang !== 'oql' || !text.trim(), reason: lang !== 'oql' ? 'The SDK sends OQL' : 'Write a query first',
      onSelect: () => void copySnippet(
        pythonSnippet(text, projects.find((p) => p.id === activeProjectId) ?? null), 'the Python snippet',
      ),
    },
    {
      id: 'jdbc', label: 'Copy as JDBC graph statement', testId: 'wb-copy-jdbc',
      disabled: lang !== 'oql' || !text.trim(), reason: lang !== 'oql' ? 'The graph schema takes OQL' : 'Write a query first',
      onSelect: () => void copySnippet(jdbcGraphStatement(text), 'the JDBC statement'),
    },
    {
      id: 'clear', label: 'Clear tab', testId: 'wb-clear-tab',
      disabled: !text || sheetReadOnly, reason: sheetReadOnly ? READ_ONLY_REASON : 'The tab is already empty', onSelect: clearTab,
    },
    {
      id: 'close', label: 'Close tab', testId: 'wb-close-tab', onSelect: () => closeTab(tab.id),
      disabled: sheetReadOnly, reason: READ_ONLY_REASON,
    },
  ];

  const editorHeight = Math.max(EDITOR_MIN, layout.editor);
  /** Once per render: the chip, its label and the save button all read it. */
  const sheetState = worksheetState(ws);

  return (
    <div className="workbench-app">
      <div className="workbench">
        <div className="wb-head">
          <div className="wb-title">
            <h1 className="wb-name">Query workbench</h1>
            <span className="wb-sub" style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              {lang === 'sql' ? 'read-only SQL' : <>schema-aware OQL<InfoTip text={CONCEPTS.oql} label="OQL" /></>}
            </span>
          </div>
          <span className="wb-ws-chip" data-testid="wb-ws-chip" data-state={sheetState}
            title={ws.binding ? `${ws.binding.title} — v${ws.binding.version}` : 'This worksheet is not saved to a project'}>
            <span className="wb-ws-chip-title">{ws.binding?.title ?? 'Unsaved worksheet'}</span>
            <span className="wb-ws-chip-state">
              {{ scratch: 'not saved', saved: 'saved', changed: 'unsaved changes', readonly: 'read-only' }[sheetState]}
            </span>
          </span>
          {sheetReadOnly ? (
            <button type="button" className="btn btn-ghost sm" data-testid="wb-head-duplicate" onClick={() => saved.openDialog('copy')}>
              duplicate to edit
            </button>
          ) : (
            <button type="button" className="btn btn-ghost sm" data-testid="wb-head-save" aria-label="Save worksheet" onClick={() => void saved.save()}
              disabled={saved.busy || sheetState === 'saved'} aria-keyshortcuts={apple ? 'Meta+S' : 'Control+S'}
              title={`Save the worksheet (${shortcut('save', apple)})`}>
              {saved.busy ? 'saving…' : 'save'}
            </button>
          )}
          <div style={{ flex: 1 }} />
          {versionMoved ? (
            <span className="wb-stat is-moved" data-testid="wb-schema-chip" role="status">
              <span className="dot dot-warn" />
              {catalog?.versionNumber !== null ? `v${catalog?.versionNumber} is now active` : 'no schema is active now'}
              <button type="button" className="wb-link" onClick={() => setSeenVersion(catalog?.versionNumber ?? null)}>ok</button>
            </span>
          ) : (
            <span className="wb-stat" data-testid="wb-schema-chip">
              <span className={`dot ${catalog && catalog.versionNumber !== null ? 'dot-ok' : 'dot-warn'}`} />
              {catalog
                ? catalog.versionNumber !== null
                  ? `schema v${catalog.versionNumber} · active`
                  : 'schema — · none promoted'
                : catalogInvalidated && catalogQuery.isFetching ? 'schema — · re-reading after a schema change'
                : schemaProject.state === 'none' ? 'schema — · no project yet'
                : schemaProject.state === 'unchosen' ? 'schema — · no project chosen'
                : schemaProject.state === 'error' ? 'schema — · projects not read'
                : 'schema — · loading'}
            </span>
          )}
          <button type="button" className="btn btn-ghost sm" data-testid="wb-share" title={shareTitle} onClick={() => void copyShareLink()} disabled={!text.trim()}>
            {linkCopied ? '✓ copied' : '⎘ share'}
          </button>
          <WbMenu ariaLabel="More workbench actions" label="⋯" triggerTestId="wb-head-more" items={[
            { id: 'builder', label: 'Open the visual builder', testId: 'wb-open-builder', onSelect: () => setBuilderOpen(true) },
            { id: 'docs', label: 'OQL cheat sheet', onSelect: () => window.open(docsUrl('oql/cheat-sheet'), '_blank', 'noopener') },
          ]} />
        </div>
        {copyFallback && (
          <div className="wb-notice">
            <ShareLinkFallback url={copyFallback.text} noun={copyFallback.noun}
              testId={copyFallback.noun === 'link' ? 'oql-share-fallback' : 'wb-copy-fallback'}
              onDismiss={() => setCopyFallback(null)} />
          </div>
        )}
        <div className={`wb-body${overlay ? ' is-narrow' : ''}`}>
          <WorkbenchSidePanel
            tab={sideTab} onTab={setSideTab}
            collapsed={collapsed} onCollapsedChange={setCollapsed}
            // The map needs room to be read (§4.3 S7): at least 480 px while it shows, without
            // storing that as the width the user chose for the list.
            width={sideTab === 'schema' && schemaView === 'map' && !overlay ? Math.max(layout.left, MAP_MIN_WIDTH) : layout.left}
            onWidthChange={(w) => chooseLayout((l) => ({ ...l, left: w }))}
            overlay={overlay}
            shortcutHint={shortcut('panel', apple)}
            panes={{ schema: schemaPane, worksheets: worksheetsPane, history: historyPane }}
          />
          <div className="wb-main" ref={mainRef}>
            <WorksheetTabStrip
              tabs={ws.tabs} activeId={ws.activeId} running={runningTabs}
              onSelect={(id) => dispatchWs({ type: 'select', id })}
              onClose={closeTab}
              onNew={() => dispatchWs({ type: 'new', lang })}
              panelId="wb-sheet"
              readOnly={sheetReadOnly}
            />
            <div id="wb-sheet" role="tabpanel" aria-labelledby={`wb-tab-${tab.id}`} className="wb-sheet">
              {/* A group, not an ARIA toolbar: every control is its own Tab stop, so no roving focus is promised. */}
              <div className="wb-toolbar" role="group" aria-label="Query">
                <div className="seg seg-lang" role="group" aria-label="Query language" data-testid="wb-lang">
                  {(['oql', 'sql'] as const).map((l) => (
                    <button
                      key={l}
                      type="button"
                      aria-pressed={lang === l}
                      className={`lay-btn${lang === l ? ' is-on' : ''}`}
                      data-testid={`wb-lang-${l}`}
                      title={l === 'oql' ? 'Schema-aware OQL over integrated classes' : 'Raw read-only DuckDB SQL over the source tables and int_ views'}
                      onClick={() => dispatchWs({ type: 'setLang', id: tab.id, lang: l })}
                    >{l.toUpperCase()}</button>
                  ))}
                </div>
                <span className="wb-tier-label">{lang === 'oql' ? 'OQL · integrated classes' : 'SQL · sources & int_ views'}</span>
                <div style={{ flex: 1 }} />
                <div className="wb-run">
                  {running ? (
                    // D7: there is no server-side cancel, so the button promises only what it does.
                    <button type="button" className="btn btn-cancel" data-testid="oql-stop-waiting"
                      title="Stop waiting for this answer. Aran cannot cancel a query already running on the server; it may keep running for up to about four minutes."
                      onClick={() => stopWaiting(tab.id)}>
                      <span className="btn-i">■</span>stop waiting · {elapsed} s
                    </button>
                  ) : (
                    <>
                      <button type="button" className="btn btn-primary wb-run-main" id="tour-oql-run" data-testid="oql-run"
                        aria-keyshortcuts={apple ? 'Meta+Enter' : 'Control+Enter'} onClick={runAll}>
                        <span className="btn-i">▶</span>run
                      </button>
                      <WbMenu ariaLabel="More ways to run" label="▾" triggerTestId="oql-run-menu"
                        triggerClassName="btn btn-primary wb-run-more" items={runMenuItems} />
                    </>
                  )}
                </div>
                <button type="button" className="btn btn-ghost" data-testid="oql-explain-button" onClick={() => void explain()} disabled={running}
                  aria-keyshortcuts={apple ? 'Meta+Shift+Enter' : 'Control+Shift+Enter'}
                  title={lang === 'oql' ? 'Plan the query without running it' : 'Show the view definitions a SQL statement here reads'}>
                  <span className="btn-i">▥</span>explain
                </button>
                <button type="button" className="btn btn-ghost" data-testid="wb-format"
                  disabled={lang !== 'oql' || !text.trim() || sheetReadOnly}
                  title={lang === 'oql' ? 'Lay the query out one clause per line — whitespace only' : 'Format is for OQL; SQL is sent as written'}
                  onClick={() => editor.current?.rewrite(formatOql(text))}>format</button>
                <button type="button" className="btn btn-ghost" data-testid="wb-build-visually"
                  title="Pick classes, joins and conditions; the builder writes the OQL into a tab of its own"
                  onClick={() => setBuilderOpen(true)}>build visually</button>
                <WbMenu ariaLabel="More tab actions" label="⋯" triggerTestId="wb-more" items={moreMenuItems} />
              </div>
              {sheetReadOnly && (
                <div className="wb-notice is-strong" role="status" data-testid="wb-ws-readonly">
                  <span>
                    {readOnlyRefusal === (ws.binding?.id ?? '') && (
                      <strong data-testid="wb-ws-readonly-refused">Nothing was written into it. </strong>
                    )}
                    Read-only — this is {ws.binding?.ownerName ?? 'another member'}&apos;s worksheet. You can run its queries;
                    to change them, duplicate it. Opening anything else starts a worksheet of your own.
                  </span>
                  <button type="button" className="btn btn-ghost sm" onClick={() => saved.openDialog('copy')}>Duplicate to edit</button>
                </div>
              )}
              {undo && (
                <div className="wb-notice" role="status" data-testid="wb-undo">
                  <span>{undo.label}</span>
                  <button type="button" className="btn btn-ghost sm" data-testid="wb-undo-button"
                    onClick={() => {
                      const why = undo.refused?.(ws) ?? null;
                      if (why) setUndo({ ...undo, label: why });
                      else { undo.apply(); setUndo(null); }
                    }}>Undo</button>
                </div>
              )}
              {!sharedVersionSeen && sharedVersion !== null && catalog && !catalog.empty
                && catalog.versionNumber !== null && catalog.versionNumber !== sharedVersion && (
                <div className="wb-notice" role="status" data-testid="wb-shared-version">
                  <span>
                    This shared query was written against schema v{sharedVersion}; v{catalog.versionNumber} is active now,
                    so a name it uses may have changed or gone.
                  </span>
                  <button type="button" className="btn btn-ghost sm" onClick={() => setSharedVersionSeen(true)}>OK</button>
                </div>
              )}
              {blankRunTab === tab.id && !text.trim() && (
                // Here, not in the idle card: with a previous result still on screen the card is
                // not shown, and a Run that visibly did nothing is a Run the user presses again.
                <div className="wb-notice is-strong" role="status" data-testid="wb-blank-run">
                  <span>Write or pick a query first — there is nothing to run.</span>
                </div>
              )}
              {tooLargeToKeep(tab) && (
                // The cap is the store's (W-B9), not the editor's: the text stays whole and runs.
                <div className="wb-notice" role="status" data-testid="wb-too-large">
                  <span>
                    This tab holds more than {MAX_TEXT / 1024} KB of text. It runs as usual, but this browser does not
                    keep it: after a reload it comes back as it last was under {MAX_TEXT / 1024} KB, or not at all.
                  </span>
                </div>
              )}
              <div className="wb-editor" id="tour-oql-editor" style={{ height: editorHeight }}>
                <Suspense fallback={<div className="wb-skeleton" role="status">Loading the editor…</div>}>
                  <WorksheetEditor
                    ref={editor}
                    docKey={`${tab.id}:${lang}`}
                    value={text}
                    onChange={onType}
                    lang={lang}
                    catalog={catalog}
                    findings={findings}
                    onRun={runAll}
                    onRunAtCursor={runAtCursor}
                    onExplain={() => void explain()}
                    onCursor={setCursor}
                    describedBy={CHECK_SUMMARY_ID}
                    readOnly={sheetReadOnly}
                  />
                </Suspense>
              </div>
              <WorkbenchStatusBar
                check={check} lang={lang} cursor={cursor} catalog={catalog} apple={apple}
                schemaProject={schemaProject.state}
                onLocate={(from, to) => editor.current?.select(from, to)}
                onFix={fixRange}
              />
              <WbSplitter orientation="horizontal" label="Resize the editor" className="wb-hsplit" testId="wb-editor-resize"
                value={editorHeight} min={EDITOR_MIN} onChange={setEditorHeight} />
              <ResultPanel
                key={tab.id}
                result={run.lastRun?.result ?? null}
                running={running}
                runningKind={run.running?.kind}
                generatedSql={run.lastRun?.sql}
                explainResult={run.explain}
                explainDdl={run.explainDdl}
                failure={failure}
                failureLocatable={failureLocatable}
                onLocateFailure={(from, to) => editor.current?.select(run.failedFrom + from, run.failedFrom + to)}
                onFixFailure={(from, to, insert) => fixRange(run.failedFrom + from, run.failedFrom + to, insert)}
                quoteName={oqlName}
                view={run.view}
                onView={(v) => dispatchRun({ type: 'view', tabId: tab.id, view: v })}
                stale={stale} ranText={run.lastRun?.text} onRunCurrent={runAll} stopped={run.stopped}
                ranLang={run.lastRun?.lang}
                ranSchemaVersion={run.lastRun?.schemaVersion ?? null}
                activeSchemaVersion={catalog?.versionNumber ?? null}
                roundTripMs={run.lastRun?.roundTripMs}
                catalog={catalog}
                namedClasses={check.status === 'ok' && run.lastRun && check.text === run.lastRun.text ? check.check.classes.map((c) => c.name) : null}
                onOpenSql={(sql) => openTab('Generated SQL', 'sql', sql)}
                onOpenSqlTab={() => dispatchWs({ type: 'new', lang: 'sql' })}
                sqlTabRefusal={ws.tabs.length >= MAX_TABS ? `A worksheet holds at most ${MAX_TABS} tabs. Close one to open another.` : null}
                idleMessage={idleMessage}
                // Both are OQL-only paths: /api/query/export takes `oql`, and a data product is
                // materialised by `materialize-oql`. They key off the language of the run on
                // screen, not the editor's tier: the actions execute that run (R3).
                onSaveAsProduct={run.lastRun?.lang === 'oql' ? () => product.open(run.lastRun, tab.id) : undefined}
                saveAsProductBlocked={product.blockedReason}
                onPage={page}
                onExportAll={run.lastRun?.lang === 'oql' ? (format) => void exportAll(format) : undefined}
                onExportToFile={run.lastRun?.lang === 'oql' && canExportToFile ? (format) => void exportAll(format, true) : undefined}
                exportProgress={exportProgress && exportProgress.tabId === tab.id ? exportProgress : null}
                onStopExport={() => exportAbort.current?.abort()}
                exporting={exporting}
                exportLimit={run.lastRun ? limitOf(run.lastRun.text) : null}
                exportNotice={exportResult && exportResult.tabId === tab.id ? exportResult : null}
              />
            </div>
          </div>
        </div>
        {product.dialogProps && (
          <SaveAsProductDialog
            {...product.dialogProps}
            onRunCurrent={() => { product.close(); runAll(); }}
          />
        )}
        <BuilderSheet
          open={builderOpen}
          onClose={() => setBuilderOpen(false)}
          catalog={catalog}
          catalogData={catalogData}
          catalogError={catalogError}
          onRetryCatalog={retryCatalog}
          confirm={confirm}
          target={builderTab ? { title: builderTab.title, position: ws.tabs.indexOf(builderTab) + 1 } : null}
          detached={detachedBuilderTab
            ? `Tab ${ws.tabs.indexOf(detachedBuilderTab) + 1} (“${detachedBuilderTab.title}”) was typed into, so it is yours now — the builder opens a new tab instead.`
            : null}
          onInsert={(oql) => {
            const id = openTab('Builder query', 'oql', oql, 'builder');
            if (id) setBuilderTabId(id);
            setBuilderOpen(false);
          }}
          onUpdate={(oql) => {
            if (!builderTab) return;
            const { id } = builderTab;
            const before = builderTab.buffers.oql;
            const position = ws.tabs.indexOf(builderTab) + 1;
            dispatchWs({ type: 'builderWrite', id, text: oql });
            dispatchWs({ type: 'select', id });
            setBuilderOpen(false);
            // §6.3's pill: the update replaced text — the builder's own, but text on screen — so it
            // can be taken back for ten seconds. Through `builderWrite`, which refuses a tab typed
            // into since: the undo can never overwrite what the user typed (R2).
            setUndo({ label: `The builder updated tab ${position}.`, apply: () => dispatchWs({ type: 'builderWrite', id, text: before }) });
          }}
        />
        {saved.dialog && (
          <SaveWorksheetDialog
            key={`${saved.dialog.mode}:${saved.dialog.title}`}
            mode={saved.dialog.mode}
            initialTitle={saved.dialog.title}
            initialProjectId={saved.dialog.projectId}
            projects={projects}
            projectsLoad={projectsLoad}
            busy={saved.busy}
            error={saved.dialogError}
            onSave={(title, pid) => void saved.submitDialog(title, pid)}
            onClose={saved.closeDialog}
          />
        )}
        {saved.conflict && (
          <WorksheetConflictDialog
            conflict={saved.conflict}
            busy={saved.busy}
            error={saved.conflictError}
            onLoadTheirs={() => void saved.loadTheirs()}
            onSaveCopy={() => void saved.saveMineAsCopy()}
            onCancel={saved.dismissConflict}
          />
        )}
        {confirmElement}
        <Toast toast={toast} onDismiss={() => setToast(null)} testId="wb-toast" />
      </div>
    </div>
  );
}

/** A dialog over the worksheet — not the side drawer, which is the worksheet's own panel. */
function modalOpen(): boolean {
  return !!document.querySelector('[aria-modal="true"]:not([data-testid="wb-side"])');
}

/**
 * Whether Ctrl/⌘+B is the workbench's here. Not while a modal other than the side drawer itself is
 * open (the save-as-product dialog, the builder sheet: the panel is behind them), and not in a
 * form field other than the worksheet editor (a product name, the schema filter).
 */
function panelKeyApplies(target: EventTarget | null): boolean {
  if (modalOpen()) return false;
  if (!(target instanceof Element) || target.closest('.cm-editor')) return true;
  return !target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
}

/**
 * The sources tier's tables, shown in the SQL tier: the names a statement actually types. Deduped
 * by table name — a source class feeding several integrated classes is one table.
 */
function sourceTablesOf(catalog: QueryCatalog | null): Array<{ name: string; datasetId: string; columns: string[] }> | undefined {
  if (!catalog) return undefined;
  const byName = new Map<string, { name: string; datasetId: string; columns: string[] }>();
  for (const cls of catalog.classes) {
    for (const src of cls.sources) {
      if (src.sourceTable && !byName.has(src.sourceTable)) {
        byName.set(src.sourceTable, { name: src.sourceTable, datasetId: src.datasetId, columns: src.sourceColumns ?? [] });
      }
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}


