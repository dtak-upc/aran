import React, { useEffect, useId, useRef, useState } from 'react';
import { FileText, Upload, X } from 'lucide-react';

import { formatBytes } from '@/lib/format';
interface FileChooserProps {
  /** The file input's id, for the caller's `<label htmlFor>`. */
  id: string;
  /**
   * The caller's label element's id. The drop zone is what the keyboard reaches, not the input the
   * `<label htmlFor>` names, so without it the zone was announced only as "drop a file here or
   * choose one" — never as the field it fills (C3 review).
   */
  labelId?: string;
  file: File | null;
  /** A file was chosen (picked or dropped), or removed (`null`). */
  onChoose: (file: File | null) => void;
  disabled?: boolean;
  /** The file input's `data-testid` — an e2e contract (`setInputFiles` targets it). */
  testId: string;
}

/**
 * The one file picker (UI Tier C3 review — "one component per pattern"): a drop zone that is also
 * a button, the chosen file's row with its size and a Remove, and the native input kept for the
 * label and for tests. The Add-datasets sheet and the new-version dialog each had their own copy,
 * and they had already drifted (only one took a drop).
 *
 * The input is `sr-only` and out of the tab order: the drop zone is the keyboard's way in (Enter or
 * Space opens the system picker), so the control is reached once, not twice.
 *
 * Focus follows the control across its two states: choosing a file unmounts the zone, and Remove
 * unmounts itself, so focus fell to the page both times and the next Tab started from the top of
 * the dialog. After a choice it lands on Remove, after a removal on the zone (C3 review) — the
 * GOV.UK file-upload pattern's behaviour.
 */
export const FileChooser: React.FC<FileChooserProps> = ({
  id, labelId, file, onChoose, disabled = false, testId,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const zoneRef = useRef<HTMLButtonElement>(null);
  const removeRef = useRef<HTMLButtonElement>(null);
  const promptId = useId();
  const [dragOver, setDragOver] = useState(false);
  /** Set by this control's own choose or remove, so a file set from outside never moves focus. */
  const moveFocus = useRef(false);

  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    (file ? removeRef.current : zoneRef.current)?.focus();
  }, [file]);

  const choose = (chosen: File | null) => {
    if (chosen) moveFocus.current = true;
    onChoose(chosen);
  };

  const remove = () => {
    moveFocus.current = true;
    onChoose(null);
    // Cleared, so choosing the same file again still fires a change.
    if (inputRef.current) inputRef.current.value = '';
  };

  return (
    <>
      {file ? (
        <div className="flex items-center gap-2 rounded border border-border bg-background px-3 py-2" data-testid={`${testId}-chosen`}>
          <FileText size={14} className="text-primary shrink-0" aria-hidden="true" />
          <span className="font-mono text-xs text-foreground truncate flex-1">{file.name}</span>
          <span className="font-mono text-[10px] text-muted-foreground shrink-0">{formatBytes(file.size, { zero: '0 B' })}</span>
          <button ref={removeRef} type="button" onClick={remove} disabled={disabled} aria-label={`Remove ${file.name}`}
            className="text-muted-foreground hover:text-foreground disabled:opacity-40">
            <X size={12} aria-hidden="true" />
          </button>
        </div>
      ) : (
        <button
          ref={zoneRef}
          type="button"
          data-testid={`${testId}-zone`}
          disabled={disabled}
          aria-labelledby={labelId ? `${labelId} ${promptId}` : undefined}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            if (!disabled) choose(e.dataTransfer.files?.[0] ?? null);
          }}
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onClick={() => inputRef.current?.click()}
          className={`flex w-full flex-col items-center justify-center gap-2 rounded border-2 border-dashed px-4 py-6 transition-colors disabled:opacity-50 ${
            dragOver ? 'border-primary bg-primary/5' : 'border-border hover:border-muted-foreground'
          }`}
        >
          <Upload size={20} className={dragOver ? 'text-primary' : 'text-muted-foreground'} aria-hidden="true" />
          <span id={promptId} className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">drop a file here or choose one</span>
        </button>
      )}
      <input
        id={id}
        ref={inputRef}
        type="file"
        data-testid={testId}
        className="sr-only"
        tabIndex={-1}
        disabled={disabled}
        onChange={(e) => choose(e.target.files?.[0] ?? null)}
      />
    </>
  );
};
