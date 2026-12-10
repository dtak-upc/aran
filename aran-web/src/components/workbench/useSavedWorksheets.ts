import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { api } from '@/services/api';
import type { WorksheetSummary } from '@/services/types';
import type { ConfirmRequest } from '@/lib/confirm';
import { errorKind, errorMessage } from '@/lib/errors';
import type { ToastMessage } from '@/lib/toast';
import {
  hasUnsavedChanges, makeTab, readOnly, withLiveText, type LiveText, type Worksheet, type WorksheetAction,
  type WorksheetBinding,
} from '@/lib/worksheetTabs';
import { bindingOf, conflictCopyTitle, copyTitle, isVersionConflict, openedWorksheet, saveBody } from '@/lib/worksheetStore';

/**
 * The worksheet store's flows in the workbench (audit §4.3 S9, W-B9): the project's list, open,
 * save, save as new, rename, duplicate, delete, and the two-way choice a concurrent save leaves.
 *
 * Every rule that decides something is in `lib/worksheetStore.ts` and `lib/worksheetTabs.ts` and
 * tested there; this hook sequences requests and asks before anything is discarded. Nothing here
 * overwrites text the user typed without a confirmation that says so (R2): opening another
 * worksheet over unsaved changes, starting a new one, and "Load theirs" each name what is lost.
 */

export type SaveDialogMode = 'new' | 'copy' | 'rename';

interface SaveDialogState {
  mode: SaveDialogMode;
  title: string;
  projectId: string;
}

export interface ConflictState {
  title: string;
  /** The version this browser edited. */
  edited: number;
  /**
   * What "Save mine as a copy" names the new worksheet: the name a rename asked for — the user's
   * latest word on what these tabs are called — or else "X (my copy)".
   */
  copyTitle: string;
}

/** How a save over the bound worksheet ended — `stale`: saved or deleted elsewhere since it was bound. */
type SaveOutcome = 'saved' | 'stale' | 'failed';

export interface ListState {
  projectId: string | null;
  status: 'idle' | 'loading' | 'ok' | 'error';
  items: WorksheetSummary[];
  error: string | null;
}

export function useSavedWorksheets(opts: {
  ws: Worksheet;
  dispatch: (action: WorksheetAction) => void;
  /** The project the list shows and a new worksheet is saved to by default. */
  projectId: string | null;
  /**
   * Whether the list is on screen. It is read only then — and again each time it comes back —
   * so the workbench asks nothing of the store until someone looks.
   */
  listVisible: boolean;
  confirm: (request: ConfirmRequest) => Promise<boolean>;
  toast: (t: ToastMessage) => void;
  /** Tabs that are leaving the worksheet: their runs are forgotten. */
  onTabsReplaced: (oldTabIds: string[]) => void;
  /**
   * The editor's buffer this instant — which tab, which tier, what text. A keystroke reaches the
   * worksheet one render later; a save reads through this so it never sends the text short of it.
   */
  liveText?: LiveText;
}) {
  const { dispatch, projectId, listVisible, confirm, toast, onTabsReplaced } = opts;
  const latest = useRef(opts.ws);
  useEffect(() => { latest.current = opts.ws; });
  const liveText = useRef(opts.liveText);
  useEffect(() => { liveText.current = opts.liveText; });

  /**
   * The worksheet as it is this instant: the last render's, with the editor's own buffer laid over
   * it. `setText` is deterministic, so the state React renders next holds the same tabs.
   */
  function current(): Worksheet {
    return withLiveText(latest.current, liveText.current?.());
  }

  const [list, setList] = useState<ListState>({ projectId: null, status: 'idle', items: [], error: null });
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<SaveDialogState | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);

  const refreshList = useCallback((pid: string | null = projectId) => {
    if (!pid) {
      setList({ projectId: null, status: 'idle', items: [], error: null });
      return;
    }
    setList((l) => ({ projectId: pid, status: 'loading', items: l.projectId === pid ? l.items : [], error: null }));
    api.listWorksheets(pid)
      .then((items) => setList((l) => (l.projectId === pid ? { projectId: pid, status: 'ok', items, error: null } : l)))
      .catch((e: unknown) => setList((l) => (l.projectId === pid
        ? { projectId: pid, status: 'error', items: [], error: errorMessage(e, 'Could not load the worksheets.') }
        : l)));
  }, [projectId]);

  /**
   * After a write, the list the pane shows is refreshed — the pane's project, as it is when the
   * answer arrives, never the project the write went to: a save to another project, or one made
   * after the top bar moved on, would otherwise list that project's worksheets under this one's
   * name.
   */
  const shownProject = useRef(projectId);
  useEffect(() => { shownProject.current = projectId; });
  const refreshShown = () => refreshList(shownProject.current);

  const listOnProject = useEffectEvent(() => refreshList(projectId));
  useEffect(() => {
    // A network read keyed by the project and the pane being shown; no render-time equivalent.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (listVisible) listOnProject();
  }, [projectId, listVisible]);

  function replace(next: Worksheet) {
    onTabsReplaced(latest.current.tabs.map((t) => t.id).filter((id) => !next.tabs.some((t) => t.id === id)));
    dispatch({ type: 'load', worksheet: next });
  }

  /** Discarding unsaved work is a decision the user makes knowing what it is (R2). */
  async function mayDiscard(action: string): Promise<boolean> {
    const ws = current();
    if (!hasUnsavedChanges(ws)) return true;
    const what = ws.binding ? `your unsaved changes to “${ws.binding.title}”` : 'the unsaved tabs in this browser';
    return confirm({
      title: `${action}?`,
      body: `This replaces the tabs on screen, and ${what} would be lost.`,
      consequences: [
        ws.binding
          ? `“${ws.binding.title}” stays as it was last saved (v${ws.binding.version}); your edits since are discarded.`
          : `${ws.tabs.length} unsaved tab${ws.tabs.length === 1 ? '' : 's'} are discarded — save them as a worksheet first to keep them.`,
      ],
      confirmLabel: 'Discard and continue',
      tone: 'danger',
      testId: 'wb-ws-discard',
    });
  }

  /**
   * Open a saved worksheet (from the list, or a product's "From worksheet X"), on a tab if named.
   * `version` is the one the caller saw listed: the worksheet already on screen, unchanged, is only
   * selected — unless the list shows a newer version, saved elsewhere since, which is loaded (with
   * nothing unsaved here, nothing is lost), so the next save does not meet a conflict it could
   * have avoided. The worksheet on screen WITH unsaved edits is only selected too, whatever version
   * is listed: there is nothing to open, and asking "Open another worksheet?" to reload it over the
   * edits named the wrong choice (R2) — a newer version saved elsewhere is met at the next save,
   * whose conflict offers "Load theirs" or "Save mine as a copy".
   */
  async function open(pid: string, id: string, tabId?: string | null, version?: number): Promise<boolean> {
    const now = current();
    if (now.binding?.id === id
      && (hasUnsavedChanges(now) || version === undefined || version === now.binding.version)) {
      if (tabId && now.tabs.some((t) => t.id === tabId)) dispatch({ type: 'select', id: tabId });
      return true;
    }
    if (!(await mayDiscard('Open another worksheet'))) return false;
    setBusy(true);
    try {
      const saved = await api.getWorksheet(pid, id);
      replace(openedWorksheet(saved, tabId));
      return true;
    } catch (e: unknown) {
      toast({ type: 'error', message: `Could not open the worksheet: ${errorMessage(e, 'the request failed')}` });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function startNew() {
    if (!(await mayDiscard('Start a new worksheet'))) return;
    const tab = makeTab('Query 1');
    replace({ tabs: [tab], activeId: tab.id, binding: null });
  }

  /** Save: over the bound worksheet when it is the user's, otherwise ask for a name (or duplicate). */
  async function save() {
    const ws = current();
    if (busy) return;
    if (readOnly(ws)) {
      openDialog('copy');
      return;
    }
    if (!ws.binding) {
      openDialog('new');
      return;
    }
    if (!hasUnsavedChanges(ws)) {
      // Ctrl+S out of habit on a saved worksheet: nothing to write, so no new version and no
      // audit line — but an answer, so the keystroke is not met with silence.
      toast({ type: 'success', message: `“${ws.binding.title}” is already saved (v${ws.binding.version}).` });
      return;
    }
    await saveOver(ws.binding, ws.binding.title);
  }

  /**
   * Save the tabs over the bound worksheet as `title`. `fromDialog` is a rename: its other failures
   * are said inside the dialog, which stays open to retry; a conflict or a deletion closes it,
   * since what it would save over is no longer the version it was opened on.
   */
  async function saveOver(binding: WorksheetBinding, title: string, fromDialog = false): Promise<SaveOutcome> {
    const sent = current().tabs;
    setBusy(true);
    try {
      const saved = await api.saveWorksheet(binding.projectId, binding.id, binding.version, saveBody(title, sent));
      dispatch({ type: 'bind', binding: bindingOf(saved, sent) });
      toast({ type: 'success', message: `Saved “${saved.title}” (v${saved.version}).` });
      refreshShown();
      return 'saved';
    } catch (e: unknown) {
      if (isVersionConflict(e)) {
        setConflictError(null);
        // A rename's new name is what the user now calls these tabs: a copy carries it.
        const renamed = title.trim() !== binding.title ? title.trim() : null;
        setConflict({ title: binding.title, edited: binding.version, copyTitle: renamed ?? conflictCopyTitle(binding.title) });
        return 'stale';
      }
      if (errorKind(e) === 'not-found') {
        // Deleted elsewhere: the tabs stay, unsaved, and saving them again is a new worksheet.
        dispatch({ type: 'unbind' });
        toast({ type: 'error', message: `“${binding.title}” no longer exists — it was deleted. Your tabs are still here; save them as a new worksheet to keep them.` });
        return 'stale';
      }
      if (fromDialog) setDialogError(errorMessage(e, 'Could not save the worksheet.'));
      else toast({ type: 'error', message: `Could not save “${title}”: ${errorMessage(e, 'the request failed')}` });
      return 'failed';
    } finally {
      setBusy(false);
    }
  }

  function openDialog(mode: SaveDialogMode) {
    const ws = latest.current;
    const base = ws.binding?.title ?? '';
    setDialogError(null);
    setDialog({
      mode,
      title: mode === 'copy' ? copyTitle(base || 'worksheet') : mode === 'rename' ? base : '',
      projectId: (mode === 'rename' ? ws.binding?.projectId : null) ?? projectId ?? ws.binding?.projectId ?? '',
    });
  }

  /** The save dialog's confirm: a new worksheet (new, copy) or the bound one under a new name. */
  async function submitDialog(title: string, pid: string) {
    const ws = current();
    if (!dialog) return;
    if (dialog.mode === 'rename' && ws.binding) {
      setDialogError(null);
      // Closed on a conflict too: left open under the conflict dialog, it would save over
      // whichever worksheet that choice leaves bound.
      if ((await saveOver(ws.binding, title, true)) !== 'failed') setDialog(null);
      return;
    }
    const sent = ws.tabs;
    setBusy(true);
    setDialogError(null);
    try {
      const created = await api.createWorksheet(pid, saveBody(title, sent));
      dispatch({ type: 'bind', binding: bindingOf(created, sent) });
      setDialog(null);
      toast({ type: 'success', message: `Saved “${created.title}” to the project.` });
      refreshShown();
    } catch (e: unknown) {
      // Shown in the dialog: a failure behind its backdrop reads as a hang.
      setDialogError(errorMessage(e, 'Could not save the worksheet.'));
    } finally {
      setBusy(false);
    }
  }

  /** "Load theirs": the saved version replaces these tabs — the dialog said the edits go. */
  async function loadTheirs() {
    const binding = latest.current.binding;
    if (!binding) return;
    setBusy(true);
    try {
      const saved = await api.getWorksheet(binding.projectId, binding.id);
      replace(openedWorksheet(saved, latest.current.activeId));
      setConflict(null);
      toast({ type: 'success', message: `Loaded “${saved.title}” v${saved.version}, as it was saved elsewhere.` });
    } catch (e: unknown) {
      setConflictError(errorMessage(e, 'Could not load the saved version.'));
    } finally {
      setBusy(false);
    }
  }

  /** "Save mine as a copy": theirs stays as it is; these tabs become a worksheet of their own. */
  async function saveMineAsCopy() {
    const ws = current();
    const binding = ws.binding;
    if (!binding) return;
    const sent = ws.tabs;
    const title = conflict?.copyTitle ?? conflictCopyTitle(binding.title);
    setBusy(true);
    try {
      const created = await api.createWorksheet(binding.projectId, saveBody(title, sent));
      dispatch({ type: 'bind', binding: bindingOf(created, sent) });
      setConflict(null);
      toast({ type: 'success', message: `Saved your version as “${created.title}”; “${binding.title}” is unchanged.` });
      refreshShown();
    } catch (e: unknown) {
      setConflictError(errorMessage(e, 'Could not save a copy.'));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    const binding = latest.current.binding;
    if (!binding || !binding.ownedByCaller) return;
    const ok = await confirm({
      title: `Delete “${binding.title}”?`,
      body: 'The saved worksheet is removed from the project for everyone.',
      consequences: [
        'Members of the project can no longer open it.',
        'Data products created from it keep their definition; they will say they came from a worksheet since deleted.',
        'Its tabs stay open here, unsaved, until you close them or save them again.',
      ],
      confirmLabel: 'Delete worksheet',
      tone: 'danger',
      testId: 'wb-ws-delete-confirm',
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api.deleteWorksheet(binding.projectId, binding.id, binding.version);
      dispatch({ type: 'unbind' });
      toast({ type: 'success', message: `Deleted “${binding.title}”. Its tabs are still open here, unsaved.` });
      refreshShown();
    } catch (e: unknown) {
      toast({
        type: 'error',
        message: isVersionConflict(e)
          ? `“${binding.title}” was saved elsewhere since you opened it; open it again before deleting it.`
          : `Could not delete “${binding.title}”: ${errorMessage(e, 'the request failed')}`,
      });
    } finally {
      setBusy(false);
    }
  }

  /**
   * On arrival, check the bound worksheet against the server: it may have been deleted, saved
   * elsewhere, renamed, or be another member's in a browser shared by two people. A newer version
   * replaces the tabs only when they hold no unsaved edits; otherwise the next save asks.
   */
  const check = useEffectEvent(() => {
    const binding = latest.current.binding;
    if (!binding) return;
    api.getWorksheet(binding.projectId, binding.id)
      .then((saved) => {
        // The editor's buffer this instant, not the last render: a keystroke made just before the
        // answer arrived is an unsaved change, and the newer version must not replace it (R2).
        const now = current();
        if (now.binding?.id !== saved.id) return;
        if (saved.version !== now.binding.version && !hasUnsavedChanges(now)) {
          replace(openedWorksheet(saved, now.activeId));
          toast({ type: 'success', message: `Loaded “${saved.title}” v${saved.version}, saved since this browser last had it.` });
          return;
        }
        dispatch({
          type: 'bind',
          binding: { ...now.binding, title: saved.title, ownedByCaller: saved.ownedByCaller, ownerName: saved.ownerName },
        });
      })
      .catch((e: unknown) => {
        if (errorKind(e) !== 'not-found') return;
        if (latest.current.binding?.id !== binding.id) return;
        dispatch({ type: 'unbind' });
        toast({ type: 'error', message: `“${binding.title}” no longer exists — it was deleted or you lost access. Its tabs stay here, unsaved.` });
      });
  });
  useEffect(() => { check(); }, []);

  return {
    list, refreshList, busy,
    open, startNew, save, openDialog, submitDialog, remove,
    dialog, dialogError, closeDialog: () => setDialog(null),
    conflict, conflictError, loadTheirs, saveMineAsCopy, dismissConflict: () => setConflict(null),
  };
}
