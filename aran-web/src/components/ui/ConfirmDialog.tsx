import React, { useEffect, useId, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Dialog } from './Dialog';
import { canConfirm, REACH_WORDING, requiredTyping, shownTone, type ConfirmRequest, type ImpactState } from '@/lib/confirm';
import { errorMessage } from '@/lib/errors';

/**
 * The one confirmation for an action that changes or destroys something (audit J8-F14). It
 * replaced five `window.confirm` calls: a native dialog cannot list consequences, cannot be
 * styled or read by the page's own tests (Playwright dismisses it), and said things like "delete
 * dataset metadata" for a delete that rejects alignments across projects.
 *
 * Tiers, all on the one Dialog (Escape cancels, focus returns to the opener):
 *   - a consequence list — every item a thing that happens, in words the user can check;
 *   - an impact list (`impact`) — the objects the action reaches, checked while the dialog is
 *     open, with the confirm held until the check settles. A check that fails, or cannot read
 *     everything, says so: "could not check" never reads as "nothing uses it" (UI audit §1);
 *   - a typed confirmation (`typeToConfirm`, or `escalateTo` when the check finds dependents or
 *     cannot finish) for the irreversible and far-reaching, as the schema rollback already does
 *     (Snowsight / GitHub "type the name to confirm").
 * Cancel comes first in the DOM, so it — not the destructive button — takes initial focus.
 */

interface ConfirmDialogProps extends ConfirmRequest {
  open: boolean;
  busy?: boolean;
  /** Holds the confirm button back without claiming work is running (e.g. while its evidence loads). */
  confirmDisabled?: boolean;
  /** Rendered inside the dialog — a failure that lands behind the backdrop reads as a hang. */
  error?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
  /** Extra content between the consequences and the buttons (e.g. a notes field). */
  children?: React.ReactNode;
}

/** How many of one group's names are listed before "and N more". */
const IMPACT_SHOWN = 8;

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  open,
  title,
  body,
  consequences,
  confirmLabel,
  tone = 'danger',
  typeToConfirm,
  impact,
  impactWording = REACH_WORDING,
  escalateTo,
  testId = 'confirm-dialog',
  busy = false,
  confirmDisabled = false,
  error,
  onConfirm,
  onCancel,
  children,
}) => {
  const [typed, setTyped] = useState('');
  // The typing belongs to one request while it is open: forgotten when the dialog closes or asks
  // about something else — never on submit, since a confirm that fails keeps the dialog open with
  // its error, and a retry must not mean typing the name again (C4 review; A12 kept it).
  const request = open ? `${title}\u0000${typeToConfirm ?? ''}\u0000${escalateTo ?? ''}` : null;
  const [typedFor, setTypedFor] = useState(request);
  if (typedFor !== request) {
    setTypedFor(request);
    setTyped('');
  }
  const [impactState, setImpactState] = useState<ImpactState>({ status: impact ? 'loading' : 'none' });
  // Named by its visible heading and described by its consequences, so a screen reader announces
  // what the decision means on open, not only the title and the focused button (WAI-ARIA APG).
  const titleId = useId();
  const consequencesId = useId();
  const impactHeadingId = useId();

  useEffect(() => {
    if (!open || !impact) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setImpactState({ status: 'none' });
      return;
    }
    let live = true;
    setImpactState({ status: 'loading' });
    impact().then(
      (report) => { if (live) setImpactState({ status: 'ready', report }); },
      (e: unknown) => { if (live) setImpactState({ status: 'failed', reason: errorMessage(e, 'the check did not finish') }); },
    );
    return () => { live = false; };
  }, [open, impact]);

  const mustType = requiredTyping({ typeToConfirm, escalateTo }, impactState);
  const toneNow = shownTone(tone, impactState);
  const enabled = canConfirm(typed, mustType, busy) && !confirmDisabled && impactState.status !== 'loading';
  const close = () => {
    if (busy) return;
    setTyped('');
    onCancel();
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      label={title}
      labelledBy={titleId}
      describedBy={consequences && consequences.length > 0 ? consequencesId : undefined}
      role="alertdialog"
      maxWidth="max-w-lg"
      testId={testId}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!enabled) return;
          onConfirm();
        }}
        className="p-5 flex flex-col gap-3 text-[12.5px] text-foreground max-h-[80vh] overflow-y-auto"
      >
        <div className="flex items-start gap-2.5">
          {toneNow === 'danger' && <AlertTriangle size={16} className="text-error shrink-0 mt-0.5" aria-hidden="true" />}
          <h2 id={titleId} className="text-[14px] font-semibold leading-snug">{title}</h2>
        </div>
        {body && <div className="text-muted-foreground leading-relaxed">{body}</div>}
        {consequences && consequences.length > 0 && (
          <ul id={consequencesId} data-testid={`${testId}-consequences`} className="list-disc pl-5 flex flex-col gap-1 leading-relaxed">
            {consequences.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
        )}
        {impactState.status !== 'none' && (
          <section aria-labelledby={impactHeadingId} aria-busy={impactState.status === 'loading'}
            data-testid={`${testId}-impact`} data-state={impactState.status}
            className="rounded-md border border-border bg-muted/20 p-3 flex flex-col gap-2">
            <h3 id={impactHeadingId} className="text-[12px] font-semibold">{impactWording.heading}</h3>
            {impactState.status === 'loading' && (
              <p role="status" className="text-muted-foreground">{impactWording.checking}</p>
            )}
            {impactState.status === 'failed' && (
              <p role="alert" className="text-error leading-relaxed">
                {impactWording.failed} — {impactState.reason}. {impactWording.failedUnknown}
              </p>
            )}
            {impactState.status === 'ready' && (
              <>
                {impactState.report.groups.filter((g) => g.items.length > 0).map((g) => (
                  <div key={g.heading}>
                    <h4 className="text-[11.5px] font-semibold">{g.countless ? g.heading : `${g.heading} (${g.items.length})`}</h4>
                    <ul className="list-disc pl-5 text-[12px] leading-relaxed">
                      {g.items.slice(0, IMPACT_SHOWN).map((item) => <li key={item} className="break-words">{item}</li>)}
                      {g.items.length > IMPACT_SHOWN && (
                        <li className="list-none -ml-5 text-muted-foreground">and {g.items.length - IMPACT_SHOWN} more</li>
                      )}
                    </ul>
                  </div>
                ))}
                {impactState.report.groups.every((g) => g.items.length === 0) && impactState.report.unchecked.length === 0 && (
                  <p className="text-muted-foreground">Nothing else that you can see uses it.</p>
                )}
                {impactState.report.unchecked.length > 0 && (
                  <p role="note" className="text-warning leading-relaxed">
                    {impactWording.notChecked}: {impactState.report.unchecked.join('; ')}. {impactWording.notCheckedUnknown}
                  </p>
                )}
                {impactState.report.danger && (
                  <p role="alert" data-testid={`${testId}-danger`} className="text-error font-semibold leading-relaxed">
                    {impactState.report.danger}
                  </p>
                )}
              </>
            )}
          </section>
        )}
        {children}
        {mustType !== undefined && (
          <label className="flex flex-col gap-1.5 text-[12px] text-muted-foreground">
            <span>
              Type <span className="font-mono font-semibold text-foreground">{mustType}</span> to confirm.
            </span>
            <input
              type="text"
              data-testid={`${testId}-typed`}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              className="w-full bg-input/40 border border-border rounded p-2 font-mono text-[12px] text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </label>
        )}
        {error && (
          <div role="alert" data-testid={`${testId}-error`}
            className="p-3 border border-error/40 bg-error/10 rounded text-[12px] text-error leading-relaxed">
            {error}
          </div>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            data-testid={`${testId}-cancel`}
            onClick={close}
            disabled={busy}
            className="text-[12px] text-foreground border border-border rounded-md px-3 py-1.5 bg-transparent hover:bg-muted/50 cursor-pointer disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-ring"
          >
            Cancel
          </button>
          <button
            type="submit"
            data-testid={`${testId}-confirm`}
            data-tone={toneNow}
            disabled={!enabled}
            className={`text-[12px] font-semibold rounded-md px-3 py-1.5 border cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-ring ${
              toneNow === 'danger'
                ? 'bg-error/15 text-error border-error/50 hover:bg-error/25'
                : 'bg-primary text-primary-foreground border-primary hover:bg-primary/90'
            }`}
          >
            {busy ? 'Working…' : confirmLabel}
          </button>
        </div>
      </form>
    </Dialog>
  );
};
