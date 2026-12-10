import React from 'react';
import { Loader2, X } from 'lucide-react';

/**
 * What the form dialogs share — add datasets, edit a dataset, upload a new version, register a
 * repository: the header with its close button, a field's label, the text-field classes and the
 * footer's two buttons, so a field or a button reads the same in each of them.
 */

/**
 * A text field with no focus ring of its own, as most repository fields are. Giving them one is a
 * visible change of its own, so it is not folded in here.
 */
export const FIELD_INPUT = 'w-full rounded border border-border bg-background px-3 py-2 font-mono text-sm text-foreground focus:outline-none';

/** A text field with a focus ring, dimmed while disabled. */
export const FIELD_INPUT_FOCUSABLE = 'w-full rounded border border-border bg-background px-3 py-2 font-mono text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-50';

export const FieldLabel: React.FC<Omit<React.ComponentProps<'label'>, 'className'>> = ({ children, ...props }) => (
  <label {...props} className="block font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
    {children}
  </label>
);

/** The dialog's title bar. Its close button is disabled while `busy` (a save, a test, an upload). */
export const FormDialogHeader: React.FC<{
  title: React.ReactNode;
  /** The heading's id, for the Dialog's `labelledBy`. */
  titleId?: string;
  onClose: () => void;
  busy: boolean;
  /** A glyph in the primary colour before the title. */
  prefix?: string;
  className?: string;
}> = ({ title, titleId, onClose, busy, prefix, className }) => (
  <div className={`flex items-center justify-between border-b border-border px-5 py-3${className ? ` ${className}` : ''}`}>
    <h2
      id={titleId}
      className={`font-mono text-xs uppercase tracking-widest text-foreground${prefix ? ' flex items-center gap-1.5' : ''}`}
    >
      {prefix && <span className="text-primary font-bold">{prefix}</span>}
      {title}
    </h2>
    <button type="button" onClick={onClose} disabled={busy} aria-label="Close"
      className="text-muted-foreground hover:text-foreground transition-colors disabled:opacity-40">
      <X size={16} aria-hidden="true" />
    </button>
  </div>
);

export const DialogCancelButton: React.FC<Omit<React.ComponentProps<'button'>, 'className'>> = (props) => (
  <button
    type="button"
    {...props}
    className="rounded border border-border px-4 py-1.5 font-mono text-xs uppercase tracking-widest text-muted-foreground hover:text-foreground hover:border-foreground transition-colors disabled:opacity-40"
  />
);

/** The footer's primary action, with a spinner beside its label while `busy`. */
export const DialogPrimaryButton: React.FC<Omit<React.ComponentProps<'button'>, 'className'> & { busy?: boolean }> = ({
  busy = false, children, ...props
}) => (
  <button
    type="button"
    {...props}
    className="flex items-center gap-2 rounded bg-primary px-4 py-1.5 font-mono text-xs uppercase tracking-widest text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-60"
  >
    {busy && <Loader2 size={12} className="animate-spin" aria-hidden="true" />}
    {children}
  </button>
);
