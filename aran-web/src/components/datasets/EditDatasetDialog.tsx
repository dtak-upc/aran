import React, { useId, useState } from 'react';
import { Lock } from 'lucide-react';
import { api } from '@/services/api';
import type { Dataset } from '@/services/types';
import { datasetShownName } from '@/lib/datasetName';
import { errorMessage } from '@/lib/errors';
import { Dialog } from '@/components/ui/Dialog';
import { DiscardChangesBar } from '@/components/ui/DiscardChangesBar';
import { DialogCancelButton, DialogPrimaryButton, FieldLabel, FormDialogHeader } from '@/components/ui/FormDialog';
import { useDismissGuard } from '@/hooks/useDismissGuard';

/** The longest label the server keeps (`Dataset.MAX_DISPLAY_LABEL`, V50). */
export const MAX_DISPLAY_LABEL = 200;

type Editable = Pick<Dataset, 'id' | 'name' | 'description' | 'displayLabel'> & {
  projectId: string;
  repositoryId: string;
};

interface EditDatasetDialogProps {
  dataset: Editable;
  onClose: () => void;
  onSaved: (updated: Dataset) => void;
}

/**
 * Edit a dataset's display label and description (UI-OD8, audit J2-F6).
 *
 * The identifier is shown, not offered: its class and property IRIs and — read live — its table are
 * named from it, so renaming it either re-minted the whole source graph (an upload's next
 * re-bootstrap held as BREAKING drift) or pointed every query at a table that does not exist. The
 * label is what a person renames, and nothing derives from it. The server refuses an identifier
 * change whatever this form sends. Exemplars: Snowflake and Databricks keep an object's name
 * apart from its comment/display name; Dataiku edits a dataset's display name over its fixed id.
 */
export const EditDatasetDialog: React.FC<EditDatasetDialogProps> = ({ dataset, onClose, onSaved }) => {
  const initialLabel = dataset.displayLabel ?? '';
  const [label, setLabel] = useState(initialLabel);
  const [description, setDescription] = useState(dataset.description);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const labelId = useId();
  const identifierNoteId = useId();

  const dirty = label !== initialLabel || description !== dataset.description;
  const tooLong = label.trim().length > MAX_DISPLAY_LABEL;

  const guard = useDismissGuard({ dirty, busy: saving, onDismiss: onClose });
  const close = () => guard.requestClose();

  const save = async () => {
    if (tooLong) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await api.updateDataset(dataset.projectId, dataset.repositoryId, dataset.id, {
        name: dataset.name,
        description: description.trim(),
        displayLabel: label.trim() === '' ? null : label.trim(),
      });
      onSaved(updated);
    } catch (err: unknown) {
      setError(errorMessage(err, 'Failed to save the dataset.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onClose={close} label={`Edit dataset ${datasetShownName(dataset)}`} maxWidth="max-w-lg" className="relative mx-4 rounded-md">
      <FormDialogHeader title="edit dataset" onClose={close} busy={saving} />

      <form
        className="px-5 py-4 space-y-4"
        onSubmit={(e) => { e.preventDefault(); void save(); }}
      >
        <div className="space-y-1">
          <div className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">identifier</div>
          <div
            data-testid="dataset-identifier"
            aria-describedby={identifierNoteId}
            className="flex items-center gap-2 rounded border border-border bg-muted/20 px-3 py-2 font-mono text-sm text-foreground select-all"
          >
            <Lock size={12} className="text-muted-foreground shrink-0" aria-hidden="true" />
            {dataset.name}
          </div>
          <p id={identifierNoteId} className="font-mono text-[10.5px] leading-relaxed text-muted-foreground">
            The identifier does not change: this dataset&apos;s classes and properties — and, read live,
            its source table — are named from it. Rename it with its label.
          </p>
        </div>

        <div className="space-y-1">
          <FieldLabel htmlFor={labelId}>
            display label <span className="normal-case tracking-normal">(optional)</span>
          </FieldLabel>
          <input
            id={labelId}
            type="text"
            data-testid="dataset-label-input"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            disabled={saving}
            placeholder={dataset.name}
            aria-invalid={tooLong}
            className="w-full rounded border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-50"
          />
          <p className={`font-mono text-[10.5px] ${tooLong ? 'text-error' : 'text-muted-foreground'}`}>
            {tooLong
              ? `At most ${MAX_DISPLAY_LABEL} characters (${label.trim().length} now).`
              : 'What lists and pages call it. Leave empty to show the identifier.'}
          </p>
        </div>

        <div className="space-y-1">
          <FieldLabel htmlFor={`${labelId}-description`}>
            description
          </FieldLabel>
          <textarea
            id={`${labelId}-description`}
            data-testid="dataset-description-input"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            disabled={saving}
            rows={3}
            className="w-full rounded border border-border bg-background px-3 py-2 font-mono text-sm text-foreground resize-none focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-50"
          />
        </div>

        {error && <p role="alert" className="font-mono text-xs text-error">{error}</p>}

        <div className="flex items-center justify-end gap-2 pt-1">
          <DialogCancelButton onClick={close} disabled={saving}>
            cancel
          </DialogCancelButton>
          <DialogPrimaryButton type="submit" data-testid="dataset-submit" disabled={saving || tooLong || !dirty} busy={saving}>
            save
          </DialogPrimaryButton>
        </div>
      </form>
      {guard.asking && (
        <DiscardChangesBar what="this dataset" onKeep={guard.keep} onDiscard={guard.discard} />
      )}
    </Dialog>
  );
};
