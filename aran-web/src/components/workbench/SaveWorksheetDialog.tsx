import { useId, useState } from 'react';
import { Dialog } from '@/components/ui/Dialog';
import type { Project } from '@/services/types';
import { MAX_TITLE, projectsLoadProblem, type ProjectsLoad } from '@/lib/worksheetStore';
import { projectChoiceLabel } from '@/lib/projectAccess';
import type { SaveDialogMode } from './useSavedWorksheets';

const HEADINGS: Record<SaveDialogMode, { title: string; action: string; note: string }> = {
  new: {
    title: 'Save worksheet',
    action: 'Save',
    note: 'Saved to the project: its members can open it read-only, and only you can change it.',
  },
  copy: {
    title: 'Duplicate to edit',
    action: 'Save my copy',
    note: 'A copy of your own, saved to the project. The original stays as its owner saved it.',
  },
  rename: {
    title: 'Rename worksheet',
    action: 'Rename and save',
    note: 'Saves the worksheet under the new name, with its tabs as they are now.',
  },
};

/**
 * Name a worksheet and pick its project (§4.3 S9). A plain form on the one Dialog: Escape cancels,
 * focus returns to the opener, a failure is shown inside it (a failure behind a backdrop reads as a
 * hang). The project defaults to the active one; a rename keeps the worksheet where it is.
 */
export function SaveWorksheetDialog(props: {
  mode: SaveDialogMode;
  initialTitle: string;
  initialProjectId: string;
  projects: Project[];
  projectsLoad: ProjectsLoad;
  busy: boolean;
  error: string | null;
  onSave: (title: string, projectId: string) => void;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(props.initialTitle);
  const [projectId, setProjectId] = useState(props.initialProjectId);
  const headingId = useId();
  const head = HEADINGS[props.mode];
  const trimmed = title.trim();
  const picksProject = props.mode !== 'rename';
  const projectsFailed = picksProject && props.projectsLoad.status === 'error';
  const projectsLoading = picksProject && props.projectsLoad.status !== 'ready' && props.projects.length === 0;
  const reason = !trimmed ? 'Give it a name.'
    : trimmed.length > MAX_TITLE ? `A name holds at most ${MAX_TITLE} characters.`
      : !projectId && projectsFailed ? 'The projects could not be loaded — retry above.'
        : !projectId && projectsLoading ? 'Loading the projects…'
          : !projectId ? 'Pick the project to save it to.' : null;

  return (
    <Dialog open onClose={() => { if (!props.busy) props.onClose(); }} label={head.title} labelledBy={headingId}
      maxWidth="max-w-[420px]" testId="wb-ws-save-dialog">
      <form className="p-4 flex flex-col gap-3 text-[12px]"
        onSubmit={(e) => { e.preventDefault(); if (!reason && !props.busy) props.onSave(trimmed, projectId); }}>
        <h2 id={headingId} className="text-[14px] font-semibold">{head.title}</h2>
        <label className="flex flex-col gap-1">
          <span className="text-[10px] text-muted-foreground">NAME</span>
          <input data-testid="wb-ws-name" className="w-full bg-muted border border-border rounded px-2 py-1.5 text-foreground"
            value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Monthly papers" maxLength={MAX_TITLE + 20} />
        </label>
        {projectsFailed && (
          <div role="alert" data-testid="wb-ws-save-projects-error"
            className="p-2 border border-error/40 bg-error/10 rounded text-[12px] text-error leading-relaxed flex items-start gap-2">
            <span className="flex-1">{projectsLoadProblem(props.projectsLoad)}</span>
            <button type="button" className="btn btn-ghost sm" onClick={props.projectsLoad.onRetry}>↻ retry</button>
          </div>
        )}
        {picksProject && (
          <label className="flex flex-col gap-1">
            <span className="text-[10px] text-muted-foreground">PROJECT</span>
            <select data-testid="wb-ws-project-select" className="w-full bg-muted border border-border rounded px-2 py-1.5 text-foreground"
              value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">— select a project —</option>
              {props.projects.map((p) => <option key={p.id} value={p.id}>{projectChoiceLabel(p, props.projects)}</option>)}
            </select>
          </label>
        )}
        <p className="text-[11px] text-muted-foreground leading-relaxed">{head.note}</p>
        {props.error && (
          <div role="alert" data-testid="wb-ws-save-error"
            className="p-2 border border-error/40 bg-error/10 rounded text-[12px] text-error leading-relaxed">{props.error}</div>
        )}
        <div className="flex items-center justify-end gap-2">
          {reason && <span className="text-[11px] text-muted-foreground mr-auto" data-testid="wb-ws-save-reason">{reason}</span>}
          <button type="button" className="btn btn-ghost sm" onClick={props.onClose} disabled={props.busy}>Cancel</button>
          <button type="submit" className="btn btn-primary sm" data-testid="wb-ws-save-confirm" disabled={!!reason || props.busy}>
            {props.busy ? 'Saving…' : head.action}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
