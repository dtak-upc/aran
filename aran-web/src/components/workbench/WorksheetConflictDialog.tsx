import { useId } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Dialog } from '@/components/ui/Dialog';
import type { ConflictState } from './useSavedWorksheets';

/**
 * The choice a concurrent save leaves (§4.3 S9: "Load theirs / Save mine as a copy"). Two edits of
 * one worksheet cannot both be its next version, and which one wins is the user's call, not a
 * last-write-wins the server would make silently — Google Docs offline, Notion and dbt Cloud's IDE
 * all ask the same question.
 *
 * Three ways out, each saying what it does to which text: load theirs (these edits are replaced),
 * save mine as a copy (theirs is untouched, these become a worksheet of their own), or keep editing
 * (nothing is saved; the next save asks again). Cancel is first in the DOM, so it takes focus.
 */
export function WorksheetConflictDialog(props: {
  conflict: ConflictState;
  busy: boolean;
  error: string | null;
  onLoadTheirs: () => void;
  onSaveCopy: () => void;
  onCancel: () => void;
}) {
  const headingId = useId();
  const bodyId = useId();
  const { title, edited, copyTitle } = props.conflict;
  return (
    <Dialog open onClose={() => { if (!props.busy) props.onCancel(); }} label="Saved elsewhere" labelledBy={headingId}
      describedBy={bodyId} role="alertdialog" maxWidth="max-w-lg" testId="wb-ws-conflict">
      <div className="p-5 flex flex-col gap-3 text-[12.5px] text-foreground">
        <div className="flex items-start gap-2.5">
          <AlertTriangle size={16} className="text-warning shrink-0 mt-0.5" aria-hidden="true" />
          <h2 id={headingId} className="text-[14px] font-semibold leading-snug">“{title}” was saved elsewhere</h2>
        </div>
        <div id={bodyId} className="flex flex-col gap-2 leading-relaxed">
          <p className="text-muted-foreground">
            Someone — you, in another browser or tab — saved it after the version you opened here (v{edited}).
            Saving yours now would overwrite that work, so nothing was saved.
          </p>
          <ul className="list-disc pl-5 flex flex-col gap-1">
            <li><strong>Load theirs</strong> — the saved version replaces your tabs here; your edits since v{edited} are discarded.</li>
            <li>
              <strong>Save mine as a copy</strong> — theirs stays as it is; your tabs are saved as a new worksheet of your
              own, <span data-testid="wb-ws-copy-title">“{copyTitle}”</span>.
            </li>
          </ul>
        </div>
        {props.error && (
          <div role="alert" data-testid="wb-ws-conflict-error"
            className="p-3 border border-error/40 bg-error/10 rounded text-[12px] text-error leading-relaxed">{props.error}</div>
        )}
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <button type="button" className="btn btn-ghost sm" data-testid="wb-ws-conflict-cancel" onClick={props.onCancel} disabled={props.busy}>
            Keep editing
          </button>
          <button type="button" className="btn btn-ghost sm" data-testid="wb-ws-load-theirs" onClick={props.onLoadTheirs} disabled={props.busy}>
            Load theirs
          </button>
          <button type="button" className="btn btn-primary sm" data-testid="wb-ws-save-copy" onClick={props.onSaveCopy} disabled={props.busy}>
            {props.busy ? 'Working…' : 'Save mine as a copy'}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
