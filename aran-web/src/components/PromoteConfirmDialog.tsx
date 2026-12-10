import React, { useEffect, useState } from 'react';
import { api } from '@/services/api';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { SchemaDiffList } from '@/components/SchemaDiffList';
import { loadPromoteComparison, type PromoteComparison } from '@/lib/promoteComparison';
import { PromoteImpactList, type PromoteImpactState } from '@/components/PromoteImpactList';
import { errorMessage } from '@/lib/errors';
import type { VersionRef } from '@/services/types';

/**
 * The confirmation every promote goes through (J4-F1).
 *
 * Each project has a live schema of its own, and a promote replaces it — for the project's
 * queries, products and constraints, and nothing outside it. Before this a promote was one
 * unconfirmed click. The dialog says "this project" in its title and its button, and shows what
 * changes against the project's ACTIVE version: added, removed (with what losing them costs) and
 * changed classes — the same diff the Versions page draws.
 *
 * ACTIVE is read when the dialog opens, never taken from the page (review UA5): someone else in
 * the project may have promoted since the page loaded, and the diff must be against what this
 * replaces. A refusal from the server is rendered here, inside the dialog, never behind it.
 *
 * Confirm waits for the diff (nobody should be asked to approve a list they cannot see yet); if
 * the diff cannot be computed the dialog says so and lets the user decide.
 *
 * Under the diff, "What this takes with it": the project's products and enforced rules the promote
 * reaches, read from the server when the dialog opens, like ACTIVE. A failed read is said and does
 * not block; a promote the server would refuse (a draft a newer compile replaced, a version already
 * promoted) is not offered, and the refusal is shown instead.
 */
interface PromoteConfirmDialogProps {
  open: boolean;
  /** The project the draft belongs to: the one whose live schema it replaces. */
  projectId: string;
  draft: VersionRef;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
  /** Optional notes recorded on the version (the Versions page's promote-with-notes). */
  notes?: string;
  onNotesChange?: (notes: string) => void;
}

type DiffState = { kind: 'loading' } | PromoteComparison;

export const PromoteConfirmDialog: React.FC<PromoteConfirmDialogProps> = ({
  open, projectId, draft, busy, error, onConfirm, onCancel, notes, onNotesChange,
}) => {
  const [state, setState] = useState<DiffState>({ kind: 'loading' });
  const [impact, setImpact] = useState<PromoteImpactState>({ kind: 'loading' });

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    // A fresh open computes a fresh diff and impact; the network calls have no render-time equivalent.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setState({ kind: 'loading' });
    setImpact({ kind: 'loading' });
    void loadPromoteComparison(draft.id, projectId, api).then((next) => { if (!cancelled) setState(next); });
    api.getPromoteImpact(draft.id)
      .then((read) => { if (!cancelled) setImpact({ kind: 'ready', impact: read }); })
      .catch((err: unknown) => { if (!cancelled) setImpact({ kind: 'failed', message: errorMessage(err, 'unknown error') }); });
    return () => { cancelled = true; };
  }, [open, draft.id, projectId]);

  const removes = state.kind === 'ready' && state.diff.removedClasses.length > 0;
  const refusal = impact.kind === 'ready' && !impact.impact.canPromote ? impact.impact.promoteRefusal : null;
  const title = `Promote v${draft.versionNumber} (this project)`;

  return (
    <ConfirmDialog
      open={open}
      title={title}
      confirmLabel={title}
      tone={removes ? 'danger' : 'default'}
      testId="promote-confirm"
      busy={busy}
      confirmDisabled={state.kind === 'loading' || state.kind === 'already-active' || impact.kind === 'loading' || refusal !== null}
      error={error}
      onConfirm={onConfirm}
      onCancel={onCancel}
      body={
        state.kind === 'already-active'
          ? `v${draft.versionNumber} is already what this project's queries, products and constraints read.`
          : state.kind === 'first'
          ? `No schema is active in this project yet. v${draft.versionNumber} becomes its active schema — what the project's queries, products and constraints read.`
          : state.kind === 'ready'
            ? `This replaces this project's active schema v${state.active.versionNumber} — what its queries, products and constraints read. Its materialized products go stale. Other projects are not affected.`
            : 'This replaces this project’s active schema — what its queries, products and constraints read. Its materialized products go stale. Other projects are not affected.'
      }
    >
      <div className="max-h-[40vh] overflow-y-auto rounded border border-border bg-muted/10 p-3">
        {state.kind === 'loading' && (
          <div className="text-[11px] font-mono text-muted-foreground" role="status">Comparing with the active schema…</div>
        )}
        {state.kind === 'failed' && (
          <div data-testid="promote-confirm-diff-failed" className="text-[11.5px] text-warning leading-relaxed">
            The comparison with the active schema could not be computed ({state.message}), so what
            this promote adds or removes is not shown. Nothing has been promoted.
          </div>
        )}
        {state.kind === 'already-active' && (
          <div data-testid="promote-confirm-already-active" className="text-[11.5px] text-foreground leading-relaxed">
            v{draft.versionNumber} is already this project’s active schema: there is nothing to promote.
          </div>
        )}
        {state.kind === 'first' && (
          <div className="text-[11px] font-mono text-muted-foreground">Nothing to compare against.</div>
        )}
        {state.kind === 'ready' && (
          <SchemaDiffList
            diff={state.diff}
            testId="promote-confirm-diff"
            removedNote="Queries, virtual products and enforced constraints over these classes stop working when this is promoted."
          />
        )}
      </div>
      {refusal !== null && (
        <p data-testid="promote-confirm-refusal" className="text-[11.5px] leading-relaxed text-warning">
          {refusal}
        </p>
      )}
      <PromoteImpactList state={impact} />
      {onNotesChange && (
        <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
          Notes (optional, recorded on the version)
          <textarea
            value={notes ?? ''}
            onChange={(e) => onNotesChange(e.target.value)}
            rows={2}
            className="w-full bg-input/40 border border-border rounded p-2 text-[11px] font-mono text-foreground focus:outline-none focus:ring-2 focus:ring-ring resize-none"
          />
        </label>
      )}
    </ConfirmDialog>
  );
};
