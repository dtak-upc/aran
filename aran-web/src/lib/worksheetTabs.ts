import type { QueryLang } from './workbenchRun';
import type { EngineAccessMode } from '../services/types';
import { ownerKey, type HistoryOwner } from './workbenchStorage';
import { storageOrNull, type KeyValueStore } from './browserStorage';

/**
 * The worksheet's tabs (audit §4.3 S1): each is `{lang, text, lastRun meta}`, and the text is two
 * buffers — one per tier — because an OQL query and the SQL written to debug it are different
 * texts, and switching the tier used to run one as the other (J5-F5).
 *
 * Kept in this browser (try/catch localStorage under an `aran:wb:` key per user and tenant, like
 * the history) as the working copy, and
 * saved to a project on the server when the user saves it (UI-OD5, W-B9): a worksheet then carries
 * its {@link WorksheetBinding} — which saved worksheet these tabs are, at which version — so a reload
 * keeps both the unsaved edits and what they were edits of. What is kept, here and there, is text
 * and run metadata — never result rows (§4.3 S9).
 *
 * Rule R2 lives here: a gesture from outside the editor (a share link, a history entry, an
 * example) OPENS A TAB; nothing in this module ever replaces text a tab already holds, except
 * `setText`, which is the editor reporting what the user typed.
 */

/** What a tab remembers about its last run — enough to say "ran 3 min ago · 1,000 rows", no rows. */
export interface RunMeta {
  text: string;
  lang: QueryLang;
  schemaVersion: number | null;
  ranAt: number;
  rowCount: number;
  hasMore: boolean;
  /** The engine's planning and execution times, when it reported them. */
  plannedMs?: number | null;
  ranMs?: number | null;
  /** How the run read its sources, summarised from its scans (live, a copy, or both). */
  access?: EngineAccessMode | null;
}

/**
 * Which saved worksheet the tabs are (W-B9), as of the last load or save. Absent for a worksheet
 * that has never been saved — the browser's own scratch tabs.
 */
export interface WorksheetBinding {
  id: string;
  projectId: string;
  title: string;
  /** The version the tabs were loaded or saved at — what the next save names in `If-Match`. */
  version: number;
  /** Whether this user may save over it; otherwise it is read-only here ("Duplicate to edit"). */
  ownedByCaller: boolean;
  ownerName: string | null;
  /** {@link tabsSignature} of the tabs as saved — what "unsaved changes" compares with. */
  savedSignature: string;
  /** The tab ids the saved version holds: a product may record only one of these as its origin. */
  savedTabIds: string[];
}

export interface WorksheetTab {
  id: string;
  title: string;
  lang: QueryLang;
  buffers: Record<QueryLang, string>;
  lastRun: RunMeta | null;
  /** The blank tab closing the last one left behind — replaced, not kept, if that close is undone. */
  placeholder?: boolean;
  /**
   * The builder wrote this tab. It may keep rewriting it only until the first keystroke there
   * (`touched`): after that the text is the user's, and the builder opens a new tab instead (R2).
   */
  origin?: 'builder';
  touched?: boolean;
}

export interface Worksheet {
  tabs: WorksheetTab[];
  activeId: string;
  /** The saved worksheet these tabs are, or none for unsaved scratch tabs (W-B9). */
  binding?: WorksheetBinding | null;
}

/**
 * Signatures by identity. The reducer never mutates a tab or a tabs array — every change is a new
 * object — so an object's signature is fixed for its life. The page asks for the signature several
 * times a render (the chip, the save button, the Worksheets pane, `hasUnsavedChanges`), and with
 * 50 tabs of 64 KB each, serializing every buffer each time was megabytes per keystroke; now a
 * keystroke serializes the one tab it changed, once.
 */
const tabRows = new WeakMap<WorksheetTab, string>();
const signatures = new WeakMap<WorksheetTab[], string>();

/**
 * The part of the tabs a save keeps that a person edits: ids, titles, tiers and text. Run metadata
 * is left out — running a query is not an unsaved change, the way it is not in Snowsight. The same
 * text as `JSON.stringify(tabs.map(row))`, assembled from each tab's cached row.
 */
export function tabsSignature(tabs: WorksheetTab[]): string {
  const known = signatures.get(tabs);
  if (known !== undefined) return known;
  const rows = tabs.map((t) => {
    let row = tabRows.get(t);
    if (row === undefined) {
      row = JSON.stringify([t.id, t.title, t.lang, t.buffers.oql, t.buffers.sql]);
      tabRows.set(t, row);
    }
    return row;
  });
  const signature = `[${rows.join(',')}]`;
  signatures.set(tabs, signature);
  return signature;
}

/** A binding's saved signature, parsed once per binding (it never changes; a save makes a new one). */
const savedRows = new WeakMap<WorksheetBinding, unknown[] | null>();

function savedRowsOf(binding: WorksheetBinding): unknown[] | null {
  if (savedRows.has(binding)) return savedRows.get(binding) ?? null;
  let rows: unknown[] | null = null;
  try {
    const parsed = JSON.parse(binding.savedSignature) as unknown;
    rows = Array.isArray(parsed) ? parsed : null;
  } catch {
    rows = null;
  }
  savedRows.set(binding, rows);
  return rows;
}

/**
 * A tab's text in one tier as the bound worksheet's saved version holds it, read back from
 * {@link tabsSignature} (one format, written above): null when that version has no such tab.
 */
export function savedTabText(binding: WorksheetBinding, tabId: string, lang: QueryLang): string | null {
  const row = savedRowsOf(binding)?.find((r): r is unknown[] => Array.isArray(r) && r[0] === tabId);
  const text = row?.[lang === 'oql' ? 3 : 4];
  return typeof text === 'string' ? text : null;
}

/**
 * Another member's saved worksheet, open here to read and run (§4.3 S9): its tabs' text and set
 * cannot change — the owner's is the only version, and this user duplicates it to edit.
 */
export function readOnly(ws: Worksheet): boolean {
  return !!ws.binding && !ws.binding.ownedByCaller;
}

/**
 * Whether the tabs hold work that is not saved anywhere: edits since the bound worksheet's last
 * load or save, or — with nothing bound — any text at all.
 */
export function hasUnsavedChanges(ws: Worksheet): boolean {
  // Another member's worksheet holds nothing of this user's: its text cannot be edited here.
  if (readOnly(ws)) return false;
  if (ws.binding) {
    // One comparison of two long strings per tabs array and saved version, however often asked.
    const known = unsaved.get(ws.tabs);
    if (known && known.against === ws.binding.savedSignature) return known.changed;
    const changed = tabsSignature(ws.tabs) !== ws.binding.savedSignature;
    unsaved.set(ws.tabs, { against: ws.binding.savedSignature, changed });
    return changed;
  }
  return ws.tabs.some((t) => !isBlankTab(t));
}

const unsaved = new WeakMap<WorksheetTab[], { against: string; changed: boolean }>();

/**
 * The W-B9 caps, applied here already so a local worksheet never outgrows the server store.
 *
 * MAX_TEXT is a cap on what is KEPT, never on what the editor holds: cutting the live buffer
 * would silently drop the tail of a paste the user can still see being made (R2), and Run would
 * then send the cut text (R1). A tab over the cap stays whole in memory and is refused only by
 * {@link saveWorksheet}, which says so through {@link tooLargeToKeep}. It is 64 KB of UTF-8
 * ({@link utf8Length}), not 64 K characters.
 */
export const MAX_TABS = 50;
export const MAX_TEXT = 64 * 1024;

const WORKSHEET_PREFIX = 'aran:wb:tabs';
/**
 * The tabs before they were kept per user and tenant: one browser-wide entry under the bare prefix.
 * Migrated once, to the first owner known here, then removed — as the legacy history is.
 */
export const LEGACY_WORKSHEET_KEY = WORKSHEET_PREFIX;
/** The pre-worksheet single draft (`{ query }`), migrated once the same way. */
export const LEGACY_WORKSPACE_KEY = 'aran:ws';

/** Whose tabs these are, as the history's owner ({@link ownerKey}): null while either is unknown. */
export function worksheetKey(owner: HistoryOwner | null | undefined): string | null {
  return ownerKey(WORKSHEET_PREFIX, owner);
}

export function newTabId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/** "Query N" with N one past the highest already used, so a closed tab's number is not reused while its neighbours stay. */
export function nextTitle(tabs: WorksheetTab[]): string {
  let max = 0;
  for (const t of tabs) {
    const m = /^Query (\d+)$/.exec(t.title);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `Query ${max + 1}`;
}

export function makeTab(title: string, lang: QueryLang = 'oql', text = ''): WorksheetTab {
  const buffers: Record<QueryLang, string> = { oql: '', sql: '' };
  buffers[lang] = text;
  return { id: newTabId(), title, lang, buffers, lastRun: null };
}

/** A worksheet of one tab, open on it. */
function soleTab(tab: WorksheetTab): Worksheet {
  return { tabs: [tab], activeId: tab.id };
}

/** Neither tier's buffer holds more than whitespace. */
function isBlankTab(t: WorksheetTab): boolean {
  return !t.buffers.oql.trim() && !t.buffers.sql.trim();
}

export function activeTab(ws: Worksheet): WorksheetTab {
  return ws.tabs.find((t) => t.id === ws.activeId) ?? ws.tabs[0];
}

/** The text the tab shows now — its buffer for the tier it is on. */
export function tabText(tab: WorksheetTab): string {
  return tab.buffers[tab.lang];
}

/** The tab already showing `query` in its tier, if any — a link opened twice selects it. */
export function tabHolding(ws: Worksheet, query: { text: string; lang: QueryLang }): WorksheetTab | undefined {
  return ws.tabs.find((t) => t.lang === query.lang && tabText(t).trim() === query.text.trim());
}

export type WorksheetAction =
  | { type: 'new'; lang?: QueryLang }
  /** `id` names the new tab up front, so the caller can keep a handle on it (the builder does). */
  | { type: 'open'; title: string; lang: QueryLang; text: string; origin?: 'builder'; id?: string }
  | { type: 'builderWrite'; id: string; text: string }
  | { type: 'close'; id: string }
  | { type: 'restore'; tab: WorksheetTab; index: number }
  | { type: 'select'; id: string }
  | { type: 'setText'; id: string; lang: QueryLang; text: string }
  | { type: 'setLang'; id: string; lang: QueryLang }
  | { type: 'ran'; id: string; meta: RunMeta }
  /** Replace the whole worksheet — a saved one opened, or "Load theirs" after a conflict. */
  | { type: 'load'; worksheet: Worksheet }
  /** The tabs were saved: record what, and at which version (W-B9). */
  | { type: 'bind'; binding: WorksheetBinding }
  /** Forget which saved worksheet these were (it was deleted): the tabs stay, unsaved. */
  | { type: 'unbind' };

/** The tab an `open` asks for: its own id when it names one, and its origin. */
function openedTab(action: Extract<WorksheetAction, { type: 'open' }>): WorksheetTab {
  return {
    ...makeTab(action.title, action.lang, action.text),
    ...(action.id ? { id: action.id } : {}),
    ...(action.origin ? { origin: action.origin } : {}),
  };
}

function updateTab(ws: Worksheet, id: string, fn: (t: WorksheetTab) => WorksheetTab): Worksheet {
  let changed = false;
  const tabs = ws.tabs.map((t) => {
    if (t.id !== id) return t;
    const next = fn(t);
    changed = changed || next !== t;
    return next;
  });
  return changed ? { ...ws, tabs } : ws;
}

/**
 * The worksheet after one action. Pure: the view owns undo (a closed tab's Undo re-inserts it
 * with `restore`), persistence and everything that runs.
 */
export function worksheetReducer(ws: Worksheet, action: WorksheetAction): Worksheet {
  if (readOnly(ws)) {
    switch (action.type) {
      // Nothing changes another member's worksheet here: its text, its builder tab, its tab set.
      case 'setText': case 'builderWrite': case 'close': case 'restore':
        return ws;
      // A tab opened from outside (a link, history, the builder) or a new one starts a worksheet
      // of this user's own, unsaved — the one being read is left as it is on the server (R2).
      case 'new':
        return { ...soleTab(makeTab('Query 1', action.lang ?? 'oql')), binding: null };
      case 'open':
        return { ...soleTab(openedTab(action)), binding: null };
      default:
        break;
    }
  }
  switch (action.type) {
    case 'new': {
      if (ws.tabs.length >= MAX_TABS) return ws;
      const tab = makeTab(nextTitle(ws.tabs), action.lang ?? 'oql');
      return { ...ws, tabs: [...ws.tabs, tab], activeId: tab.id };
    }
    case 'open': {
      if (ws.tabs.length >= MAX_TABS) return ws;
      const tab = openedTab(action);
      return { ...ws, tabs: [...ws.tabs, tab], activeId: tab.id };
    }
    case 'builderWrite':
      // Only a tab the builder owns and nobody has typed into; anything else is the user's text.
      return updateTab(ws, action.id, (t) =>
        t.origin !== 'builder' || t.touched || t.buffers.oql === action.text
          ? t
          : { ...t, buffers: { ...t.buffers, oql: action.text } });
    case 'close': {
      const idx = ws.tabs.findIndex((t) => t.id === action.id);
      if (idx < 0) return ws;
      const rest = ws.tabs.filter((t) => t.id !== action.id);
      // The worksheet is never empty: closing the last tab leaves a blank one to type in.
      if (rest.length === 0) return { ...ws, ...soleTab({ ...makeTab('Query 1'), placeholder: true }) };
      const activeId = ws.activeId === action.id ? rest[Math.min(idx, rest.length - 1)].id : ws.activeId;
      return { ...ws, tabs: rest, activeId };
    }
    case 'restore': {
      if (ws.tabs.some((t) => t.id === action.tab.id)) return ws;
      // A full worksheet takes no tab back: past MAX_TABS the store refuses the save and a reload
      // cuts the stored tabs back to the cap, dropping one silently. The view says why (canRestore).
      if (!canRestore(ws)) return ws;
      const tabs = ws.tabs.filter((t) => !removablePlaceholder(t));
      tabs.splice(Math.min(action.index, tabs.length), 0, action.tab);
      return { ...ws, tabs, activeId: action.tab.id };
    }
    case 'select':
      return ws.tabs.some((t) => t.id === action.id) && ws.activeId !== action.id ? { ...ws, activeId: action.id } : ws;
    case 'setText':
      return updateTab(ws, action.id, (t) =>
        t.buffers[action.lang] === action.text
          ? t
          : {
            ...t,
            placeholder: undefined,
            ...(t.origin ? { touched: true } : {}),
            buffers: { ...t.buffers, [action.lang]: action.text },
          });
    case 'setLang':
      return updateTab(ws, action.id, (t) => (t.lang === action.lang ? t : { ...t, lang: action.lang }));
    case 'ran':
      return updateTab(ws, action.id, (t) => ({ ...t, lastRun: action.meta }));
    case 'load':
      return action.worksheet.tabs.length > 0 ? action.worksheet : ws;
    case 'bind':
      return { ...ws, binding: action.binding };
    case 'unbind':
      return ws.binding ? { ...ws, binding: null } : ws;
  }
}

/** The editor's buffer this instant: which tab, which tier, what text. */
export type LiveText = () => { tabId: string; lang: QueryLang; text: string } | null;

/**
 * The worksheet with the editor's buffer laid over it: a keystroke reaches the worksheet one render
 * later, so a save or a write that leaves the page reads through this. `ws` itself — the same
 * object — when there is no buffer or its tab is gone, so a caller can compare by identity.
 */
export function withLiveText(ws: Worksheet, live: ReturnType<LiveText> | undefined): Worksheet {
  if (!live || !ws.tabs.some((t) => t.id === live.tabId)) return ws;
  return worksheetReducer(ws, { type: 'setText', id: live.tabId, lang: live.lang, text: live.text });
}

/**
 * Closing the last tab left one blank tab behind; it is not worth keeping next to the one that
 * comes back, unless it has been typed into since. Any other blank tab is the user's.
 */
function removablePlaceholder(t: WorksheetTab): boolean {
  return !!t.placeholder && isBlankTab(t);
}

/**
 * Whether a closed tab can come back (Undo): not into a worksheet already at {@link MAX_TABS} — a
 * tab opened since the close filled the place it left. The placeholder a restore replaces does
 * not count.
 */
export function canRestore(ws: Worksheet): boolean {
  return ws.tabs.filter((t) => !removablePlaceholder(t)).length < MAX_TABS;
}

function isLang(v: unknown): v is QueryLang {
  return v === 'oql' || v === 'sql';
}

/** A stored worksheet, or null when what is stored is not one — a corrupt entry is dropped, not trusted. */
function parseWorksheet(raw: string | null): Worksheet | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { version?: number; tabs?: unknown; activeId?: unknown };
    if (v.version !== 1 || !Array.isArray(v.tabs)) return null;
    const tabs: WorksheetTab[] = [];
    for (const t of v.tabs as Array<Partial<WorksheetTab>>) {
      if (!t || typeof t.id !== 'string' || typeof t.title !== 'string' || !isLang(t.lang)) continue;
      const b = (t.buffers ?? {}) as Partial<Record<QueryLang, unknown>>;
      tabs.push({
        id: t.id,
        title: t.title,
        lang: t.lang,
        buffers: { oql: typeof b.oql === 'string' ? b.oql : '', sql: typeof b.sql === 'string' ? b.sql : '' },
        lastRun: parseRunMeta(t.lastRun),
        ...(t.origin === 'builder' ? { origin: 'builder' as const, touched: t.touched === true } : {}),
      });
    }
    if (tabs.length === 0) return null;
    const activeId = typeof v.activeId === 'string' && tabs.some((t) => t.id === v.activeId) ? v.activeId : tabs[0].id;
    const binding = parseBinding((v as { binding?: unknown }).binding);
    return { tabs: tabs.slice(0, MAX_TABS), activeId, ...(binding ? { binding } : {}) };
  } catch {
    return null;
  }
}

const ACCESS_MODES: ReadonlySet<unknown> = new Set<EngineAccessMode>(['MATERIALIZED', 'FEDERATED', 'MIXED', 'UNKNOWN']);

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * A stored tab's last run, or null when it is not one. A malformed run is dropped and its tab kept:
 * trusted as it was, a `{}` crashed the tab strip (`rowCount.toLocaleString`) on every reload until
 * the browser's storage was cleared. The optional timings and access fall back to "not reported".
 */
function parseRunMeta(raw: unknown): RunMeta | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!isLang(r.lang) || !finite(r.ranAt) || !finite(r.rowCount) || r.rowCount < 0 || typeof r.hasMore !== 'boolean'
    || !(r.schemaVersion === null || finite(r.schemaVersion))) {
    return null;
  }
  return {
    text: typeof r.text === 'string' ? r.text : '',
    lang: r.lang,
    schemaVersion: r.schemaVersion,
    ranAt: r.ranAt,
    rowCount: r.rowCount,
    hasMore: r.hasMore,
    plannedMs: finite(r.plannedMs) ? r.plannedMs : null,
    ranMs: finite(r.ranMs) ? r.ranMs : null,
    access: ACCESS_MODES.has(r.access) ? (r.access as EngineAccessMode) : null,
  };
}

/** A stored binding, or null when it is not one — a malformed binding leaves the tabs unsaved, never misbound. */
function parseBinding(raw: unknown): WorksheetBinding | null {
  if (!raw || typeof raw !== 'object') return null;
  const b = raw as Partial<WorksheetBinding>;
  if (typeof b.id !== 'string' || typeof b.projectId !== 'string' || typeof b.title !== 'string'
    || typeof b.version !== 'number' || typeof b.savedSignature !== 'string' || !Array.isArray(b.savedTabIds)) {
    return null;
  }
  return {
    id: b.id, projectId: b.projectId, title: b.title, version: b.version,
    ownedByCaller: b.ownedByCaller === true, ownerName: typeof b.ownerName === 'string' ? b.ownerName : null,
    savedSignature: b.savedSignature, savedTabIds: b.savedTabIds.filter((x): x is string => typeof x === 'string'),
  };
}

/**
 * The first read of an owner's key that finds nothing takes what this browser kept before tabs
 * were per user and tenant: the browser-wide tabs, else the old single draft (`aran:ws`) as one
 * tab. Moved under the owner's key at once and removed, so it is taken exactly once and never
 * handed to a second account on the same machine. Null when there was nothing to take.
 */
function migrateLegacy(storage: KeyValueStore, owner: HistoryOwner): Worksheet | null {
  const tabsRaw = storage.getItem(LEGACY_WORKSHEET_KEY);
  const draftRaw = storage.getItem(LEGACY_WORKSPACE_KEY);
  if (tabsRaw === null && draftRaw === null) return null;
  let ws = parseWorksheet(tabsRaw);
  if (!ws) {
    let draft = '';
    try {
      const legacy = JSON.parse(draftRaw ?? 'null') as { query?: unknown } | null;
      draft = legacy && typeof legacy.query === 'string' ? legacy.query : '';
    } catch {
      // A corrupt draft is no draft.
    }
    ws = soleTab(makeTab('Query 1', 'oql', draft));
  }
  saveWorksheet(ws, owner, storage);
  storage.removeItem(LEGACY_WORKSHEET_KEY);
  storage.removeItem(LEGACY_WORKSPACE_KEY);
  return ws;
}

/**
 * The worksheet this browser kept for `owner`, else what it kept before tabs were per user and
 * tenant (migrated once, see migrateLegacy), else one blank tab. With the owner not known nothing is
 * read: the tabs on screen are a blank one, and {@link saveWorksheet} keeps nothing either.
 * A shared link then opens as a tab of its own beside whatever was there (R2, J5-F7): a
 * reload or a link can no longer put different text in front of a draft. With {@link MAX_TABS}
 * already open the link does not open; the caller checks {@link tabHolding} and says so.
 */
export function initialWorksheet(
  shared: { text: string; lang: QueryLang; title?: string } | null,
  owner: HistoryOwner | null | undefined,
  storage: KeyValueStore | null = storageOrNull(),
): Worksheet {
  let ws: Worksheet | null = null;
  try {
    const key = worksheetKey(owner);
    if (key && storage && owner) {
      const own = storage.getItem(key);
      ws = own !== null ? parseWorksheet(own) : migrateLegacy(storage, owner);
    }
  } catch {
    // Storage blocked or corrupt: start clean; the worksheet is a convenience, not a record.
  }
  if (!ws) ws = soleTab(makeTab('Query 1'));
  if (shared && shared.text.trim()) {
    const same = tabHolding(ws, shared);
    if (same) return { ...ws, activeId: same.id };
    const blank = activeTab(ws);
    // A link opened into a fresh browser replaces nothing: use the blank tab rather than add one.
    // Not a saved worksheet's blank tab, though: that one is part of what was saved.
    const title = shared.title ?? 'Shared query';
    if (ws.tabs.length === 1 && !ws.binding && isBlankTab(blank)) return soleTab(makeTab(title, shared.lang, shared.text));
    return worksheetReducer(ws, { type: 'open', title, lang: shared.lang, text: shared.text });
  }
  return ws;
}

/**
 * The length of `text` in UTF-8 bytes, without encoding it — the unit of the store's 64 KB cap
 * (W-B9). One byte below U+0080, two below U+0800, four for a surrogate pair, three otherwise, a
 * lone surrogate included (the U+FFFD an encoder writes for it): `WorksheetTabs.utf8Length` on the
 * server is the same rule, so this browser refuses to keep exactly what the store refuses to save.
 */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

/** Over the cap in UTF-8 bytes; counted only when the length alone cannot decide (every unit is 1–3 bytes). */
function overCap(text: string): boolean {
  if (text.length > MAX_TEXT) return true;
  if (text.length * 3 <= MAX_TEXT) return false;
  return utf8Length(text) > MAX_TEXT;
}

/** A tab whose text is over the store's cap: it runs as usual, but {@link saveWorksheet} will not keep it. */
export function tooLargeToKeep(tab: WorksheetTab): boolean {
  return overCap(tab.buffers.oql) || overCap(tab.buffers.sql);
}

/**
 * A tab as it is stored. The last run's text — run metadata nothing displays — is not stored when
 * it is over the cap (a tab trimmed back under it after running something larger): its time and
 * row count are kept, so the tab still says when it ran, and its text is left empty rather than cut.
 */
function storedTab(tab: WorksheetTab): WorksheetTab {
  return tab.lastRun && overCap(tab.lastRun.text) ? { ...tab, lastRun: { ...tab.lastRun, text: '' } } : tab;
}

/**
 * Keep the worksheet in this browser, under `owner`'s key — nothing while the owner is not known.
 * A tab over {@link MAX_TEXT} is refused the way the server store will refuse it (W-B9): what is
 * kept for it is its last version that fitted — read back from the store — or nothing if it never
 * fitted. Never a cut copy, which would come back after a reload as text nobody wrote.
 */
export function saveWorksheet(
  ws: Worksheet,
  owner: HistoryOwner | null | undefined,
  storage: KeyValueStore | null = storageOrNull(),
): void {
  try {
    const key = worksheetKey(owner);
    if (!storage || !key) return;
    let tabs = ws.tabs.map(storedTab);
    if (tabs.some(tooLargeToKeep)) {
      const before = new Map((parseWorksheet(storage.getItem(key))?.tabs ?? []).map((t) => [t.id, t]));
      tabs = tabs.flatMap((t) => {
        if (!tooLargeToKeep(t)) return [t];
        const kept = before.get(t.id);
        return kept && !tooLargeToKeep(kept) ? [kept] : [];
      });
      // Never an empty entry: it would read as "no worksheet" and bring the pre-worksheet draft back.
      if (tabs.length === 0) tabs = [makeTab('Query 1')];
    }
    const activeId = tabs.some((t) => t.id === ws.activeId) ? ws.activeId : tabs[0].id;
    storage.setItem(key, JSON.stringify({ version: 1, tabs, activeId, binding: ws.binding ?? null }));
  } catch {
    // Unavailable or full: the tabs are kept best-effort, like the history.
  }
}
