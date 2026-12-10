import type { Project, WorksheetSummary } from '@/services/types';
import { MAX_TABS, type Worksheet } from '@/lib/worksheetTabs';
import { projectsLoadProblem, worksheetState, worksheetStatus, type ProjectsLoad } from '@/lib/worksheetStore';
import { projectChoiceLabel, projectShownName } from '@/lib/projectAccess';
import type { ListState } from './useSavedWorksheets';

import { formatCount, formatRelative } from '@/lib/format';
/**
 * The side panel's Worksheets tab (audit §4.3 S9): the worksheet on screen — its name, whose it is,
 * whether it is saved — with what can be done to it, its tabs, and the project's saved worksheets
 * to open. Presentational: `useSavedWorksheets` owns the requests.
 *
 * Reading another member's worksheet is offered with its owner named and "Duplicate to edit", never
 * a disabled Save with no reason (Snowsight's shared worksheets).
 */
export function WorksheetsPane(props: {
  ws: Worksheet;
  projects: Project[];
  projectsLoad: ProjectsLoad;
  projectId: string | null;
  onProjectChange: (id: string | null) => void;
  list: ListState;
  busy: boolean;
  onRetry: () => void;
  onOpen: (item: WorksheetSummary) => void;
  onSave: () => void;
  onSaveAs: () => void;
  onRename: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onNewWorksheet: () => void;
  onSelectTab: (id: string) => void;
  onNewTab: () => void;
  saveShortcut: string;
}) {
  const { ws } = props;
  // A list read for another project than the one the select names is not this project's list:
  // shown as loading until the select's own arrives, never under the wrong project's name.
  const list: ListState = props.list.projectId === props.projectId
    ? props.list
    : { projectId: props.projectId, status: 'loading', items: [], error: null };
  const state = worksheetState(ws);
  const b = ws.binding;
  const project = (id: string | null | undefined) => {
    const p = props.projects.find((x) => x.id === id);
    return p ? projectShownName(p, props.projects) : null;
  };
  return (
    <div className="wb-list" data-testid="wb-worksheets">
      <section className="wb-ws-current" data-testid="wb-ws-current" data-state={state} aria-labelledby="wb-ws-current-title">
        <h2 className="wb-ws-title" id="wb-ws-current-title" data-testid="wb-ws-title">{b?.title ?? 'Unsaved worksheet'}</h2>
        <p className="wb-ws-status" data-testid="wb-ws-status" role="status">
          {worksheetStatus(ws)}
          {b && project(b.projectId) && <> In <strong>{project(b.projectId)}</strong>.</>}
        </p>
        <div className="wb-ws-actions">
          {state === 'readonly' ? (
            <button type="button" className="btn btn-primary sm" data-testid="wb-ws-duplicate" onClick={props.onDuplicate} disabled={props.busy}>
              Duplicate to edit
            </button>
          ) : (
            <button type="button" className="btn btn-primary sm" data-testid="wb-ws-save" onClick={props.onSave}
              disabled={props.busy || state === 'saved'} aria-keyshortcuts={props.saveShortcut}
              title={state === 'saved' ? 'Nothing to save — no changes since the last save' : `Save (${props.saveShortcut})`}>
              {props.busy ? 'Saving…' : b ? 'Save' : 'Save…'}
            </button>
          )}
          {b && state !== 'readonly' && (
            <button type="button" className="btn btn-ghost sm" data-testid="wb-ws-rename" onClick={props.onRename} disabled={props.busy}>Rename…</button>
          )}
          <button type="button" className="btn btn-ghost sm" data-testid="wb-ws-save-as" onClick={props.onSaveAs} disabled={props.busy}>
            Save as new…
          </button>
          <button type="button" className="btn btn-ghost sm" data-testid="wb-ws-new" onClick={props.onNewWorksheet} disabled={props.busy}>
            New worksheet
          </button>
          {b?.ownedByCaller && (
            <button type="button" className="btn btn-ghost sm wb-ws-danger" data-testid="wb-ws-delete" onClick={props.onDelete} disabled={props.busy}>
              Delete…
            </button>
          )}
        </div>
      </section>

      <h3 className="wb-ws-h">Tabs</h3>
      <ul aria-label="Tabs of this worksheet">
        {ws.tabs.map((t) => (
          <li key={t.id}>
            <button type="button" className={`wb-list-item${t.id === ws.activeId ? ' is-on' : ''}`}
              aria-current={t.id === ws.activeId ? 'true' : undefined} onClick={() => props.onSelectTab(t.id)}>
              <span className={`wb-tab-lang is-${t.lang}`}>{t.lang.toUpperCase()}</span>
              <span className="wb-list-title">{t.title}</span>
              <span className="wb-list-meta">{t.lastRun ? `ran ${formatRelative(t.lastRun.ranAt)} · ${formatCount(t.lastRun.rowCount)}${t.lastRun.hasMore ? '+' : ''} rows` : 'not run yet'}</span>
            </button>
          </li>
        ))}
      </ul>
      <button type="button" className="btn btn-ghost sm" onClick={props.onNewTab} disabled={ws.tabs.length >= MAX_TABS}
        title={state === 'readonly' ? 'Starts a worksheet of your own — this one is read-only' : undefined}>+ new tab</button>

      <h3 className="wb-ws-h">
        <label htmlFor="wb-ws-project">Saved in</label>
      </h3>
      <select id="wb-ws-project" data-testid="wb-ws-project" className="wb-ws-project"
        value={props.projectId ?? ''} onChange={(e) => props.onProjectChange(e.target.value || null)}>
        <option value="">— select a project —</option>
        {props.projects.map((p) => <option key={p.id} value={p.id}>{projectChoiceLabel(p, props.projects)}</option>)}
      </select>
      {props.projectsLoad.status === 'error' && (
        <div className="wb-ws-error" role="alert" data-testid="wb-ws-projects-error">
          <span>{projectsLoadProblem(props.projectsLoad)}</span>
          <button type="button" className="btn btn-ghost sm" onClick={props.projectsLoad.onRetry}>↻ retry</button>
        </div>
      )}
      {!props.projectId ? (
        props.projectsLoad.status === 'error' ? null
          : props.projectsLoad.status !== 'ready' && props.projects.length === 0 ? (
            <p className="wb-side-hint" role="status" data-testid="wb-ws-projects-loading">Loading the projects…</p>
          ) : (
            <p className="wb-side-hint" data-testid="wb-ws-no-project">Pick a project to see the worksheets saved in it.</p>
          )
      ) : list.status === 'error' ? (
        <div className="wb-ws-error" role="alert" data-testid="wb-ws-error">
          <span>{list.error}</span>
          <button type="button" className="btn btn-ghost sm" onClick={props.onRetry}>↻ retry</button>
        </div>
      ) : list.status !== 'ok' && list.items.length === 0 ? (
        <p className="wb-side-hint" role="status" data-testid="wb-ws-loading">Loading the worksheets…</p>
      ) : list.items.length === 0 ? (
        <p className="wb-side-hint" data-testid="wb-ws-empty">No worksheets saved in this project yet.</p>
      ) : (
        // Refreshing after a save keeps the items on screen; aria-busy says they may be about to change.
        <ul aria-label="Saved worksheets" data-testid="wb-ws-list" data-state={list.status}
          aria-busy={list.status === 'loading' ? 'true' : undefined}>
          {list.items.map((w) => (
            <li key={w.id}>
              <button type="button" className={`wb-list-item wb-hist-item${b?.id === w.id ? ' is-on' : ''}`}
                data-testid="wb-ws-item" data-id={w.id} data-title={w.title}
                aria-current={b?.id === w.id ? 'true' : undefined}
                onClick={() => props.onOpen(w)} disabled={props.busy}>
                <span className="wb-hist-top">
                  <span className="wb-list-title">{w.title}</span>
                  {!w.ownedByCaller && <span className="wb-ws-badge" title="Another member's — opens read-only">read-only</span>}
                </span>
                <span className="wb-hist-meta">
                  {w.ownedByCaller ? 'yours' : (w.ownerName ?? 'another member')} · v{w.version} · saved {formatRelative(Date.parse(w.updatedAt))}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
