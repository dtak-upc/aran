import type { QueryLang } from './workbenchRun';
import { readStoredJson, writeStored } from './browserStorage';

/**
 * The pre-worksheet history: one list for the whole browser, whoever was signed in. Read once —
 * moved under the signed-in user's own key and removed — so it is migrated exactly once and never
 * handed to a second account on the same machine.
 */
const LEGACY_HISTORY_KEY = 'aran:qhist';
const HISTORY_PREFIX = 'aran:wb:history';
const HISTORY_CAP = 20;

/**
 * One run, as History lists it (audit §4.3 S9, J5-F18): the text and its tier, how it ended, how
 * many rows came back (and whether there were more), the two timings and the schema version it
 * ran on. Never a row of the result — a worksheet keeps text and run metadata only.
 *
 * Every field after `lang` is absent on an entry written before the worksheet (they were all OQL
 * successes, with no counts kept); the list then says only what it knows.
 */
export interface HistoryEntry {
  query: string;
  ts: number;
  label: string;
  lang?: QueryLang;
  status?: 'ok' | 'error';
  rowCount?: number;
  hasMore?: boolean;
  plannedMs?: number | null;
  ranMs?: number;
  schemaVersion?: number | null;
  /** A failed run's heading ("Syntax error", "Unknown name"…). */
  error?: string;
}

export type HistoryInput = Omit<HistoryEntry, 'ts' | 'label'>;

/** Whose history (and worksheet tabs): per user AND tenant, under the frozen `aran:` prefix. */
export interface HistoryOwner {
  tenantId?: string | null;
  userId?: string | null;
}

/**
 * `<prefix>:<tenant>:<user>`, or null while the user or the tenant is not known. There is no
 * browser-wide fallback: what is kept under one would be handed to whoever signs in next on the
 * same machine — the very thing per-owner keys exist to stop. History and the worksheet's tabs
 * both take their key from here, so they cannot disagree about whose they are.
 */
export function ownerKey(prefix: string, owner?: HistoryOwner | null): string | null {
  return owner?.tenantId && owner?.userId ? `${prefix}:${owner.tenantId}:${owner.userId}` : null;
}

/** The owner's history key, or null while the owner is not known ({@link ownerKey}). */
export function historyKey(owner?: HistoryOwner): string | null {
  return ownerKey(HISTORY_PREFIX, owner);
}

function firstLine(q: string): string {
  const line = q.split('\n')[0].trim();
  return line.length > 72 ? line.slice(0, 69) + '…' : line;
}

function encodeQuery(q: string): string {
  try {
    const bytes = new TextEncoder().encode(q);
    const binary = Array.from(bytes, b => String.fromCharCode(b)).join('');
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  } catch { return ''; }
}

function decodeQuery(s: string): string {
  try {
    const pad = s.length % 4 ? s + '='.repeat(4 - s.length % 4) : s;
    const binary = atob(pad.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch { return ''; }
}

function readList(raw: string | null): HistoryEntry[] {
  if (!raw) return [];
  const v: unknown = JSON.parse(raw);
  if (!Array.isArray(v)) return [];
  return v.filter((e): e is HistoryEntry => !!e && typeof e === 'object' && typeof (e as HistoryEntry).query === 'string');
}

/**
 * This user's history, newest first. The first read under a user's key with nothing there yet
 * takes the legacy browser-wide list (`aran:qhist`) — once: it is moved, then removed. Storage
 * that is blocked or corrupt is an empty history, never an error: history is a convenience. With
 * no known owner it is empty and nothing is migrated — the legacy list waits for its owner.
 */
export function loadHistory(owner?: HistoryOwner): HistoryEntry[] {
  try {
    const key = historyKey(owner);
    if (key === null) return [];
    const own = localStorage.getItem(key);
    if (own !== null) return readList(own);
    const legacy = localStorage.getItem(LEGACY_HISTORY_KEY);
    if (legacy === null) return [];
    const moved = readList(legacy).map((e) => ({ ...e, lang: e.lang ?? 'oql' as QueryLang }));
    localStorage.setItem(key, JSON.stringify(moved));
    localStorage.removeItem(LEGACY_HISTORY_KEY);
    return moved;
  } catch {
    return [];
  }
}

/**
 * Record a run at the top of the history; the same text in the same tier moves up, not twice.
 * Nothing is written while the owner is not known (see {@link historyKey}).
 */
export function saveHistory(entry: HistoryInput, owner?: HistoryOwner): void {
  const key = historyKey(owner);
  if (!entry.query.trim() || key === null) return;
  try {
    const lang = entry.lang ?? 'oql';
    const prev = loadHistory(owner);
    const deduped = prev.filter((e) => !(e.query === entry.query && (e.lang ?? 'oql') === lang));
    const next: HistoryEntry[] = [{ ...entry, lang, ts: Date.now(), label: firstLine(entry.query) }, ...deduped].slice(0, HISTORY_CAP);
    localStorage.setItem(key, JSON.stringify(next));
  } catch {
    // localStorage is unavailable or full; history is a convenience, not state we owe the user.
  }
}

/**
 * A shared link's query, its tier and the schema version it was shared from (`?q=`, `&lang=`,
 * `&v=` — audit §4.3 S9). A link without `lang` is OQL, as every link was before the SQL tier had
 * its own buffer (J5-F18's "reopens in OQL mode" was a SQL link opened as OQL); a link without
 * `v` says nothing about its version, and nothing is warned.
 */
export function getSharedQuery(search: string = window.location.search): { text: string; lang: QueryLang; version: number | null; title?: string } | null {
  try {
    const params = new URLSearchParams(search);
    const q = params.get('q');
    if (!q) return null;
    const text = decodeQuery(q);
    if (!text) return null;
    const v = Number(params.get('v'));
    // `t` names the tab a link opens — "Open in workbench" from a data product sends its name.
    const title = params.get('t')?.trim().slice(0, 200) || undefined;
    return {
      text, lang: params.get('lang') === 'sql' ? 'sql' : 'oql', version: Number.isInteger(v) && v > 0 ? v : null,
      ...(title ? { title } : {}),
    };
  } catch { return null; }
}

/**
 * Drop `?q=` (with its `lang` and `v`) from the address once it has been read, without a
 * navigation, so a reload does not open the shared query again (J5-F7). The rest of the URL is kept.
 */
export function clearShareParam(): void {
  dropParams('q', ['q', 'lang', 'v', 't']);
}

/** Drop `keys` from the address, without a navigation, when `guard` is among them. */
function dropParams(guard: string, keys: string[]): void {
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has(guard)) return;
    for (const k of keys) url.searchParams.delete(k);
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  } catch {
    // No history API (an embedded or test context): the link simply stays in the address.
  }
}

/** A link to `query` in its tier, stamped with the schema version it ran on when known. */
export function buildShareUrl(query: string, lang: QueryLang = 'oql', version: number | null = null): string {
  const url = new URL(window.location.href);
  url.search = shareSearch(query, lang, version);
  return url.toString();
}

function shareSearch(query: string, lang: QueryLang, version: number | null, title?: string): string {
  const params = new URLSearchParams();
  params.set('q', encodeQuery(query));
  if (lang === 'sql') params.set('lang', 'sql');
  if (version !== null) params.set('v', String(version));
  if (title) params.set('t', title);
  return `?${params.toString()}`;
}

/**
 * The workbench path that opens `query` in a new tab named `title` (R2: a gesture from outside the
 * editor opens a tab) — a data product's "Open in workbench" (§4.3 S10). The share-link machinery,
 * so the link is consumed once and warns when `version` is not the ACTIVE one.
 */
export function workbenchQueryPath(query: string, title: string, version: number | null = null): string {
  return `/oql${shareSearch(query, 'oql', version, title)}`;
}

/** The workbench path that opens a saved worksheet on one of its tabs — "From worksheet X" (W-B10). */
export function worksheetPath(projectId: string, worksheetId: string, tabId?: string | null): string {
  const params = new URLSearchParams({ worksheet: worksheetId, project: projectId });
  if (tabId) params.set('tab', tabId);
  return `/oql?${params.toString()}`;
}

/** A saved worksheet the address asks the workbench to open (`?worksheet=&project=&tab=`). */
export function getWorksheetLink(search: string = window.location.search): { worksheetId: string; projectId: string; tabId: string | null } | null {
  try {
    const params = new URLSearchParams(search);
    const worksheetId = params.get('worksheet');
    const projectId = params.get('project');
    if (!worksheetId || !projectId) return null;
    return { worksheetId, projectId, tabId: params.get('tab') };
  } catch { return null; }
}

/** Drop the worksheet link from the address once read, so a reload does not reopen it over later work. */
export function clearWorksheetLink(): void {
  dropParams('worksheet', ['worksheet', 'project', 'tab']);
}

/** Unavailable or full storage only means the node positions fall back to the computed layout. */
export function savePositions(key: string, pos: Record<string, { x: number; y: number }>): void {
  writeStored('aran:pos:' + key, JSON.stringify(pos));
}

export function loadPositions(key: string): Record<string, { x: number; y: number }> | null {
  return readStoredJson('aran:pos:' + key) as Record<string, { x: number; y: number }> | null;
}

