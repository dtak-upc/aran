import type {
  EngineAccessMode, PlanScan, SaveWorksheetBody, Worksheet as SavedWorksheet, WorksheetRunMetaDto,
  WorksheetSummary, WorksheetTabDto,
} from '../services/types';
import {
  hasUnsavedChanges, readOnly, savedTabText, tabsSignature, type RunMeta, type Worksheet, type WorksheetBinding, type WorksheetTab,
} from './worksheetTabs';
import { editorDiverged, type LastRun } from './workbenchRun';
import { errorCodeOf } from './errors';

/** The run a product publishes, as far as its lineage cares: what ran, in which tier, of what scope. */
export type PublishedRun = Pick<LastRun, 'text' | 'lang' | 'scope'>;

/**
 * Whether the bound worksheet's saved version of the tab holds the query `ran` — the same test the
 * result pane's "the editor changed since this run" makes against the editor, made against the
 * saved text: the whole tab for a full run, the statement or selection somewhere in it otherwise.
 */
function savedTabHolds(b: WorksheetBinding, tabId: string, ran: PublishedRun): boolean {
  const saved = savedTabText(b, tabId, ran.lang);
  return saved !== null && !editorDiverged(ran, saved, ran.lang);
}

/**
 * Between the browser's worksheet and the server's saved one (W-B9): the shapes each side keeps,
 * and the decisions that sit between them — what a save sends, what a load opens, what a product's
 * lineage may name. Pure, so every rule is tested without a server or a DOM.
 *
 * Text and run metadata cross the wire; result rows never do (§4.3 S9). A tab's last-run TEXT is
 * not sent either: the server keeps when it ran and what came back, and the text that ran is, for
 * any saved tab, the tab's own.
 */

/** The longest worksheet name the store keeps (`Worksheet.MAX_TITLE`). */
export const MAX_TITLE = 200;

function runToDto(run: RunMeta): WorksheetRunMetaDto {
  return {
    ranAt: new Date(run.ranAt).toISOString(),
    lang: run.lang,
    rowCount: run.rowCount,
    hasMore: run.hasMore,
    plannedMs: run.plannedMs ?? null,
    ranMs: run.ranMs ?? null,
    schemaVersion: run.schemaVersion,
    access: run.access ?? null,
  };
}

function runFromDto(run: WorksheetRunMetaDto): RunMeta {
  return {
    text: '',
    lang: run.lang,
    schemaVersion: run.schemaVersion ?? null,
    ranAt: Date.parse(run.ranAt),
    rowCount: run.rowCount,
    hasMore: run.hasMore,
    plannedMs: run.plannedMs ?? null,
    ranMs: run.ranMs ?? null,
    access: run.access ?? null,
  };
}

/** What a save sends for these tabs: ids, titles, tiers, both buffers and run metadata. */
export function saveBody(title: string, tabs: WorksheetTab[]): SaveWorksheetBody {
  return {
    title: title.trim(),
    tabs: tabs.map((t): WorksheetTabDto => ({
      id: t.id,
      title: t.title,
      lang: t.lang,
      oql: t.buffers.oql,
      sql: t.buffers.sql,
      lastRun: t.lastRun ? runToDto(t.lastRun) : null,
    })),
  };
}

/** The binding a successful save or load leaves: the server's facts, and the tabs as they were SENT. */
export function bindingOf(saved: WorksheetSummary, sentTabs: WorksheetTab[]): WorksheetBinding {
  return {
    id: saved.id,
    projectId: saved.projectId,
    title: saved.title,
    version: saved.version,
    ownedByCaller: saved.ownedByCaller,
    ownerName: saved.ownerName,
    savedSignature: tabsSignature(sentTabs),
    savedTabIds: sentTabs.map((t) => t.id),
  };
}

/**
 * A saved worksheet as the workbench opens it: its tabs, bound to it, on the tab asked for (a
 * product's "From worksheet X" names one) or else the first.
 */
export function openedWorksheet(saved: SavedWorksheet, tabId?: string | null): Worksheet {
  const tabs: WorksheetTab[] = saved.tabs.map((t) => ({
    id: t.id,
    title: t.title,
    lang: t.lang,
    buffers: { oql: t.oql, sql: t.sql },
    lastRun: t.lastRun ? runFromDto(t.lastRun) : null,
  }));
  const activeId = tabId && tabs.some((t) => t.id === tabId) ? tabId : tabs[0]?.id ?? '';
  return { tabs, activeId, binding: bindingOf(saved, tabs) };
}

/**
 * The lineage a product created from this tab may record (W-B10): the bound worksheet, and the tab
 * only if the saved version holds it WITH the query the product publishes — the server refuses a
 * tab it cannot find, and a tab saved with other text (edited and run since, or "Load theirs"'d)
 * would send "Open in workbench" to a query that is not the product's definition. Nothing for a
 * worksheet that was never saved, or one read from another project than the product's.
 */
export function productOrigin(
  ws: Worksheet,
  tabId: string,
  productProjectId: string,
  ran: PublishedRun | null,
): { originWorksheetId: string; originTabId?: string } | null {
  const b = ws.binding;
  if (!b || b.projectId !== productProjectId) return null;
  return ran && b.savedTabIds.includes(tabId) && savedTabHolds(b, tabId, ran)
    ? { originWorksheetId: b.id, originTabId: tabId }
    : { originWorksheetId: b.id };
}

/**
 * What the save-as-product dialog says about the product's origin (W-B10): the worksheet and tab
 * it will record — or, when it records nothing or less, why, and what would change that.
 */
export function originNote(ws: Worksheet, tabId: string, productProjectId: string, ran: PublishedRun | null): string {
  const b = ws.binding;
  if (!b) {
    return 'This worksheet is not saved, so the product will not record where it came from. Save the worksheet first to link them.';
  }
  if (productProjectId && b.projectId !== productProjectId) {
    return `The product goes to another project than “${b.title}”, so it will not record the worksheet.`;
  }
  const tab = ws.tabs.find((t) => t.id === tabId);
  const saved = b.savedTabIds.includes(tabId);
  if (saved && ran && savedTabHolds(b, tabId, ran)) {
    return `It will record that it came from worksheet “${b.title}”${tab ? `, tab “${tab.title}”` : ''}.`;
  }
  // Only the worksheet is recorded, and the database nulls that link if the worksheet is deleted:
  // with no tab id left beside it, nothing then says the product had an origin at all.
  const why = saved
    ? `This tab is saved there with a different query than the one this product publishes, so the tab is not recorded — opening it would show other text`
    : 'This tab is not saved in it yet, so the tab is not recorded';
  return `It will record that it came from worksheet “${b.title}”. ${why} — and if the worksheet is deleted later, the product will no longer say where it came from. Save the worksheet first to include the tab.`;
}

/**
 * How a run read its sources, in one word for the tab's metadata: every scan from a lake copy, every
 * scan live, or both. Null when the run said nothing (the SQL tier, an older server).
 */
export function accessSummary(scans: PlanScan[] | undefined): EngineAccessMode | null {
  const modes = new Set((scans ?? []).map((s) => s.access).filter((a): a is EngineAccessMode => !!a && a !== 'UNKNOWN'));
  if (modes.size === 0) return null;
  if (modes.size === 1) return [...modes][0];
  return 'MIXED';
}

/** Where the project list stands (projectsStore): a failed load is said, never shown as no projects. */
export interface ProjectsLoad {
  status: 'idle' | 'loading' | 'ready' | 'error';
  error: string | null;
  onRetry: () => void;
}

/** The sentence a failed project load is said in — in the Worksheets pane and in the save dialog. */
export function projectsLoadProblem(load: Pick<ProjectsLoad, 'error'>): string {
  return `The projects could not be loaded, so worksheets cannot be listed or saved yet: ${load.error ?? 'the request failed.'}`;
}

/** "Copy of X", within the store's title cap — a duplicate made to edit another member's worksheet. */
export function copyTitle(title: string): string {
  return `Copy of ${title}`.slice(0, MAX_TITLE);
}

/** "X (my copy)" — what "Save mine as a copy" names the losing side of a conflict. */
export function conflictCopyTitle(title: string): string {
  const suffix = ' (my copy)';
  return `${title.slice(0, MAX_TITLE - suffix.length)}${suffix}`;
}

/** A save the server refused because it was saved elsewhere since the version edited. */
export function isVersionConflict(e: unknown): boolean {
  return errorCodeOf(e) === 'VERSION_CONFLICT';
}

/** The worksheet's state in one word, for `data-state` and the status line. */
export type WorksheetState = 'scratch' | 'saved' | 'changed' | 'readonly';

export function worksheetState(ws: Worksheet): WorksheetState {
  if (readOnly(ws)) return 'readonly';
  if (!ws.binding) return 'scratch';
  return hasUnsavedChanges(ws) ? 'changed' : 'saved';
}

/** The status line under the worksheet's name: whose it is, which version, what is unsaved. */
export function worksheetStatus(ws: Worksheet): string {
  const b = ws.binding;
  switch (worksheetState(ws)) {
    case 'readonly':
      return `Read-only — ${b?.ownerName ?? 'another member'}'s worksheet, v${b?.version}. Duplicate it to edit.`;
    case 'scratch':
      return hasUnsavedChanges(ws)
        ? 'Not saved — kept in this browser only. Save it to keep it in a project.'
        : 'Not saved yet.';
    case 'changed':
      return `Unsaved changes since v${b?.version}.`;
    case 'saved':
      return `Saved · v${b?.version}.`;
  }
}
