import React, { useId, useRef, useState } from 'react';
import { Loader2, Upload } from 'lucide-react';
import { api } from '@/services/api';
import type { Dataset } from '@/services/types';
import { datasetShownName } from '@/lib/datasetName';
import { errorMessage, isCancelled } from '@/lib/errors';
import { Dialog } from '@/components/ui/Dialog';
import { DiscardChangesBar } from '@/components/ui/DiscardChangesBar';
import { FieldLabel, FormDialogHeader } from '@/components/ui/FormDialog';
import { FileChooser } from '@/components/ui/FileChooser';
import { TransferBar } from '@/components/ui/TransferBar';
import type { TransferProgress } from '@/lib/transfer';
import { useDismissGuard } from '@/hooks/useDismissGuard';
import { useStopReturnsFocus } from '@/hooks/useStopReturnsFocus';
import { useJobsStore } from '@/stores/jobsStore';
import { tooLargeToUpload, UPLOAD_TOO_LARGE } from '@/lib/uploadLimit';
import { useProjectPermissions } from '@/hooks/useProjectPermissions';
import { readOnlyProps } from '@/lib/projectAccess';
import { DATASET_READ_ONLY_NOTE } from './types';

type Target = Pick<Dataset, 'id' | 'name' | 'displayLabel'> & { projectId: string; repositoryId: string };

interface UploadVersionControlProps {
  dataset: Target;
  /** A job of this dataset is running ("Refreshing…", "Checking the new version…"); null when none. */
  busyLabel?: string | null;
  /** Told the job's id once the upload has landed and the check has started. */
  onStarted?: (jobId: string) => void;
}

/**
 * "Upload new version" for a dataset whose data was uploaded (audit J2-F23).
 *
 * A file exported quarterly used to mean a new dataset every quarter: register, re-enrol, redo the
 * alignments, delete the old one. This replaces the dataset's copy in place, through the same
 * bootstrap — and says, before the file is sent, what happens when its columns changed: the new
 * version is checked first, and one that would break an alignment is held for review while
 * queries keep reading the current version. The job's card on the dataset page follows the check
 * and the bootstrap; a held version turns the dataset to "SCHEMA DRIFT" with Review changes.
 * Exemplars: Dataiku's dataset "upload new version", Airbyte's and Fivetran's held schema changes.
 */
export const UploadVersionControl: React.FC<UploadVersionControlProps> = ({ dataset, busyLabel = null, onStarted }) => {
  const { readOnlyReason } = useProjectPermissions(dataset.projectId);
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** How far the file has got (D5, J8-F21), and the wait on it: aborting ends the upload, or — once every byte is out — only the waiting. */
  const [upload, setUpload] = useState<TransferProgress | null>(null);
  const uploadAbort = useRef<AbortController | null>(null);
  const [uploadNote, setUploadNote] = useState<string | null>(null);
  // A stop hands focus to Cancel, the next control, once that is enabled again.
  const cancelRef = useRef<HTMLButtonElement>(null);
  const markStopped = useStopReturnsFocus(upload !== null, cancelRef);
  const titleId = useId();
  const inputId = useId();

  /** A chosen file is work in hand: dismissing asks first (J2-F26), as the Add sheet does. */
  const guard = useDismissGuard({
    dirty: file !== null,
    busy: sending,
    onDismiss: () => {
      setOpen(false);
      setFile(null);
      setError(null);
    },
  });
  const close = () => guard.requestClose();

  const send = async () => {
    if (!file) return;
    if (tooLargeToUpload(file)) {
      setError(UPLOAD_TOO_LARGE);
      return;
    }
    const abort = new AbortController();
    uploadAbort.current = abort;
    setSending(true);
    setError(null);
    setUploadNote(null);
    setUpload({ phase: 'sending', loaded: 0, total: file.size });
    try {
      const { jobId } = await api.uploadDatasetVersion(dataset.projectId, dataset.repositoryId, dataset.id, file,
        { signal: abort.signal, onProgress: setUpload });
      await useJobsStore.getState().started(jobId);
      onStarted?.(jobId);
      setOpen(false);
      setFile(null);
    } catch (err: unknown) {
      // Stopping is the person's own act: a note, and the file stays chosen so it can be sent again.
      if (isCancelled(err)) setUploadNote(errorMessage(err, 'Upload stopped.'));
      // A refusal (read live, refreshed from an upstream, still bootstrapping) stays beside the
      // file the person chose, with nothing uploaded.
      else setError(errorMessage(err, 'The new version could not be uploaded.'));
    } finally {
      uploadAbort.current = null;
      setUpload(null);
      setSending(false);
    }
  };

  return (
    <>
      <button
        type="button"
        data-testid="dataset-upload-version"
        disabled={!!busyLabel}
        title={busyLabel ? 'This dataset’s job is still running — its card above says how far it got.' : undefined}
        {...readOnlyProps(readOnlyReason, DATASET_READ_ONLY_NOTE)}
        onClick={() => setOpen(true)}
        className="flex items-center gap-1 rounded border border-border px-2 py-1 font-mono text-[10px] text-foreground hover:bg-muted/20 disabled:opacity-50"
      >
        <Upload size={11} aria-hidden="true" />
        {busyLabel ?? 'Upload new version'}
      </button>

      {open && (
        <Dialog open onClose={close} label={`Upload a new version of ${datasetShownName(dataset)}`} labelledBy={titleId}
          maxWidth="max-w-lg" testId="dataset-version-dialog" className="relative mx-4 rounded-md">
          <FormDialogHeader title={<>new version — {datasetShownName(dataset)}</>} titleId={titleId} onClose={close} busy={sending} />
          <div className="px-5 py-4 space-y-3 text-foreground">
            <p className="text-[12px] leading-relaxed" data-testid="dataset-version-explanation">
              The file replaces this dataset&apos;s data and its schema is read again. It is checked
              first: if a column an alignment uses was renamed or removed, the new version is held for
              you to review. Queries keep reading the current copy until the schema is rebuilt and
              promoted.
            </p>
            <FieldLabel id={`${inputId}-label`} htmlFor={inputId}>
              file
            </FieldLabel>
            <FileChooser id={inputId} labelId={`${inputId}-label`} file={file} onChoose={setFile} disabled={sending}
              testId="dataset-version-file-input" />
            {upload && file && (
              <TransferBar
                testId="dataset-version-progress"
                progress={upload}
                label={`Uploading ${file.name}`}
                onStop={() => {
                  markStopped();
                  uploadAbort.current?.abort();
                }}
                stopLabel={upload.phase === 'sending' ? 'Cancel upload' : 'Stop waiting'}
                stopTitle={upload.phase === 'sending'
                  ? 'The file has not all reached Aran: nothing changes, and you can send it again.'
                  : 'Aran has the whole file and is checking it; stopping ends only your wait.'}
              />
            )}
            {uploadNote && <p role="status" data-testid="dataset-version-note" className="font-mono text-xs text-foreground">{uploadNote}</p>}
            {error && <p role="alert" className="font-mono text-xs text-error">{error}</p>}
          </div>
          <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
            <button type="button" ref={cancelRef} onClick={close} disabled={sending}
              className="rounded border border-border px-4 py-1.5 font-mono text-xs uppercase tracking-widest text-muted-foreground hover:text-foreground disabled:opacity-40">
              cancel
            </button>
            <button type="button" data-testid="dataset-version-submit" onClick={() => void send()} disabled={!file || sending}
              className="flex items-center gap-2 rounded bg-primary px-4 py-1.5 font-mono text-xs uppercase tracking-widest text-primary-foreground hover:bg-primary/90 disabled:opacity-60">
              {sending && <Loader2 size={12} className="animate-spin" aria-hidden="true" />}
              upload and check
            </button>
          </div>
          {guard.asking && (
            <DiscardChangesBar what="the new version" onKeep={guard.keep} onDiscard={guard.discard} />
          )}
        </Dialog>
      )}
    </>
  );
};
