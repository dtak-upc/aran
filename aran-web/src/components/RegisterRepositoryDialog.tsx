import React, { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { api } from '@/services/api';
import type { ConnectionTestResult, DataRepository, RepositoryInput, RepositoryType } from '@/services/types';
import { ConnectorGallery } from '@/components/ConnectorGallery';
import { tapCatalogState, tapConfigPayload } from '@/lib/singerTap';
import { errorMessage } from '@/lib/errors';
import { Dialog } from '@/components/ui/Dialog';
import { DiscardChangesBar } from '@/components/ui/DiscardChangesBar';
import {
  DialogCancelButton, DialogPrimaryButton, FIELD_INPUT_FOCUSABLE, FieldLabel, FormDialogHeader,
} from '@/components/ui/FormDialog';
import {
  IcebergCatalogFields, ObjectStorageFields, RelationalFields, SingerTapFields,
} from '@/components/repositories/RepositoryKindFields';
import { ConnectionTestStatus } from '@/components/repositories/ConnectionTestStatus';
import { useDismissGuard } from '@/hooks/useDismissGuard';
import { useRelationalEngines, useRepositoryTypes, useSingerTaps } from '@/hooks/queries';
import { connectionTestPayload, initialRepositoryForm, type RepositoryForm } from '@/lib/repositoryKinds';
import { fieldTestErrors } from '@/lib/connectionCause';

/**
 * What picking a kind resets — the kind's own defaults, and nothing else. Iceberg's data-plane
 * credentials are the object-storage fields (provider, endpoint, keys, region: one concept, the
 * same columns server-side), so between those two kinds what was typed carries across.
 */
const TYPE_CHANGE_RESETS: Record<RepositoryType, Partial<RepositoryForm>> = {
  RELATIONAL_DB: { engine: 'POSTGRESQL', host: '', port: 5432, federated: false },
  OBJECT_STORAGE: { provider: 'S3', region: 'us-east-1' },
  FILE_SYSTEM: {},
  SINGER_TAP: { tapId: '', tapConfig: {} },
  ICEBERG_REST: {
    catalogUri: '', warehouse: '', catalogToken: '', provider: 'S3', endpoint: '', accessKey: '', secretKey: '', region: 'us-east-1',
  },
};

interface RegisterRepositoryDialogProps {
  projectId: string;
  /** The project's name as lists show it, so the form says where the repository goes. */
  projectName?: string;
  /** The stored repository to edit; absent, the dialog registers a new one. */
  existing?: DataRepository;
  /** Called with the repository as the server stored it, before the dialog closes. */
  onSave: (saved: DataRepository) => void;
  onClose: () => void;
}

/**
 * Register or edit a data repository. Mounted for one opening: the form starts from
 * `initialRepositoryForm(existing)` and nothing outlives the dialog.
 */
export const RegisterRepositoryDialog: React.FC<RegisterRepositoryDialogProps> = ({ projectId, projectName, existing, onSave, onClose }) => {
  const [form, setForm] = useState(() => initialRepositoryForm(existing));
  const patch = (change: Partial<RepositoryForm>) => setForm((f) => ({ ...f, ...change }));
  const editingRepoId = existing?.id ?? null;

  /**
   * What each database engine can do, per `GET /api/relational-engines`. `null` until it loads.
   *
   * The engine dropdown used to be six hardcoded options with a hardcoded port table, which said
   * nothing about the fact that some engines register, introspect, and cannot move a row. That is the same overclaim the repository-type list had, one level down.
   *
   * Asked when the dialog opens (it is mounted only while open), never before: a request spent on
   * load would be wasted on most sessions, which never register a repository. A failure leaves it
   * null: the form falls back to the engine already selected and makes no capability claim,
   * rather than blanking a dropdown because one request failed.
   */
  const engines = useRelationalEngines().data ?? null;

  // The Singer taps. `taps` is null until GET /api/singer-taps answers, and an EMPTY array is a
  // real answer meaning the feature is off — the two must not render the same. Asked when the
  // dialog opens, like the engines; a failure leaves the list null — the form never asserts the
  // feature is off because one request failed — and is said, with a retry, where the tap picker
  // would be (J2-F32).
  const tapsQuery = useSingerTaps();
  const taps = tapsQuery.data ?? null;
  const tapsError = tapsQuery.error;

  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  /** A failed test that names fields of this form: its sentence goes under the first of them. */
  const [fieldFailure, setFieldFailure] = useState<ConnectionTestResult | null>(null);
  const testErrors = fieldFailure ? fieldTestErrors(form.type, fieldFailure) : null;

  // J2-F26: any field the user changes marks the form edited (a change event from any control
  // in the form body bubbles to one handler); dismissing an edited form asks first.
  const [dirty, setDirty] = useState(false);
  const guard = useDismissGuard({ dirty, busy: saving || testing, onDismiss: onClose });

  const onTypeChange = (newType: RepositoryType) => {
    patch({ type: newType, ...TYPE_CHANGE_RESETS[newType] });
    setTestResult(null);
    setTestError(null);
    setFieldFailure(null);
  };

  /** The tap currently selected, or null while the catalogue is loading or none is chosen. */
  const selectedTap = taps?.find((t) => t.id === form.tapId) ?? null;

  const tapState = tapCatalogState(taps, tapsError != null);

  /**
   * The published kind schema (`GET /api/repository-types`, J2-F18) the gallery is drawn from.
   * Null until it loads; a failure is said in the gallery, which still offers every kind.
   */
  const kindsQuery = useRepositoryTypes();
  const kinds = kindsQuery.data ?? null;
  const kindsError = kindsQuery.error;

  const close = () => guard.requestClose();

  const getPayload = (): RepositoryInput => {
    const {
      name, description, type, engine, host, port, database, username, password, schema, federated,
      provider, endpoint, bucketName, accessKey, secretKey, region, tapId, tapConfig, catalogUri, warehouse, catalogToken,
    } = form;
    const common = { name, description };

    // A switch over the full RepositoryType union: each case pins `type` to its
    // literal, which is what makes the result a valid member of RepositoryInput.
    switch (type) {
      case 'RELATIONAL_DB':
        return { ...common, type, engine, host, port, database, username, password, schema, federated };
      case 'OBJECT_STORAGE':
        return { ...common, type, provider, endpoint, bucketName, accessKey, secretKey, region };
      case 'FILE_SYSTEM':
        return { ...common, type };
      case 'SINGER_TAP':
        return { ...common, type, tapId, config: tapConfigPayload(selectedTap, tapConfig) };
      case 'ICEBERG_REST':
        return { ...common, type, catalogUri, warehouse, token: catalogToken, provider, endpoint, accessKey, secretKey, region };
    }
  };

  /**
   * Whether the input a failure is written under is on screen: a tap setting the catalogue no
   * longer declares, or a tap picker the catalogue hides, has none, and a sentence under a missing
   * input reaches no sighted reader while the foot points at it.
   */
  const namesAShownInput = (errors: ReturnType<typeof fieldTestErrors>): boolean =>
    errors != null && document.getElementById(errors.inputIds[0]) != null;

  const testRepoConnection = async () => {
    setTesting(true);
    setTestResult(null);
    setTestError(null);
    setFieldFailure(null);

    try {
      // Editing a saved repository: its credentials arrive masked, so the test goes to the stored
      // repository's own route, which takes each masked value from storage (J2-F1). Posting the
      // form to the body-only route would dial '********' as the password.
      const res = editingRepoId
        ? await api.testStoredConnection(projectId, editingRepoId, getPayload())
        : await api.testConnection(projectId, connectionTestPayload(getPayload()));
      if (res.success) {
        setTestResult(res.message || 'Connection successful! Dynamic driver resolved and active ping succeeded.');
      } else if (namesAShownInput(fieldTestErrors(form.type, res))) {
        setFieldFailure(res);
      } else {
        const detail = res.details ? `\n${res.details}` : '';
        setTestError(
          (res.message || 'Connection failed. Please check host, port, credentials, and network logs.') + detail
        );
      }
    } catch (err: unknown) {
      setTestError(
        errorMessage(err, 'Network error occurred during connection testing.')
      );
    } finally {
      setTesting(false);
    }
  };

  const saveRepository = async () => {
    setSaving(true);
    setTestError(null);
    try {
      const saved = editingRepoId
        ? await api.updateRepository(projectId, editingRepoId, getPayload())
        : await api.createRepository(projectId, getPayload());
      onSave(saved);
      onClose();
    } catch (err: unknown) {
      setTestError(errorMessage(err, 'Error occurred while saving repository.'));
    } finally {
      setSaving(false);
    }
  };

  // J2-F26: on the shared Dialog (Escape, focus trap, a name); a dismissal with edits asks first
  // instead of dropping a filled-in form on one stray click.
  return (
    <Dialog
      open
      onClose={close}
      label={editingRepoId ? 'Edit data repository' : 'Register data repository'}
      maxWidth="max-w-2xl"
      className="relative mx-4 rounded text-foreground"
    >
        <FormDialogHeader
          title={editingRepoId ? 'edit data repository' : 'register data repository'}
          prefix="#"
          onClose={close}
          busy={saving || testing}
          className="bg-muted/20"
        />

        <div
          className="px-5 py-4 space-y-4 max-h-[65vh] overflow-y-auto"
          onChange={(e) => {
            setDirty(true);
            // Editing a field the failed test named answers it: the stale sentence goes.
            if (testErrors?.inputIds.includes((e.target as HTMLElement).id)) setFieldFailure(null);
          }}
        >
          {projectName && (
            <p className="text-[11px] text-muted-foreground" data-testid="repo-form-project">
              Project: <span className="font-semibold text-foreground">{projectName}</span>
            </p>
          )}

          {/* The connector gallery (J2-F18): every kind with what it can do and how mature it is,
              from the server's published kind schema. Fixed on an edit — a stored repository's
              kind does not change. */}
          <ConnectorGallery
            kinds={kinds}
            error={kindsError}
            onRetry={() => void kindsQuery.refetch()}
            value={form.type}
            onChange={(t) => { onTypeChange(t); setDirty(true); }}
            fixed={editingRepoId !== null}
            disabled={saving || testing}
            knownUnavailable={tapState === 'off' ? { SINGER_TAP: 'NO_TAPS_CONFIGURED' } : undefined}
          />

          <div className="space-y-1">
            <FieldLabel htmlFor="repoName">
              Repository Name
            </FieldLabel>
            <input
              id="repoName"
              type="text"
              value={form.name}
              onChange={(e) => patch({ name: e.target.value })}
              disabled={saving || testing}
              placeholder="e.g. Production Analytics DB"
              data-testid="repo-name-input"
              className={FIELD_INPUT_FOCUSABLE}
            />
          </div>

          <div className="space-y-1">
            <FieldLabel htmlFor="repoDesc">
              Description
            </FieldLabel>
            <textarea
              id="repoDesc"
              value={form.description}
              onChange={(e) => patch({ description: e.target.value })}
              disabled={saving || testing}
              rows={2}
              placeholder="Describe the contents or environment..."
              data-testid="repo-description-input"
              className="w-full rounded border border-border bg-background px-3 py-2 font-mono text-sm text-foreground resize-none focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-50"
            />
          </div>

          {form.type === 'RELATIONAL_DB' && (
            <RelationalFields values={form} patch={patch} disabled={saving || testing} engines={engines} testErrors={testErrors} />
          )}

          {form.type === 'OBJECT_STORAGE' && (
            <ObjectStorageFields values={form} patch={patch} disabled={saving || testing} testErrors={testErrors} />
          )}

          {form.type === 'FILE_SYSTEM' && (
            <p
              className="pt-2 border-t border-border/40 font-mono text-[10px] leading-relaxed text-muted-foreground"
              data-testid="repo-filesystem-upload-note"
            >
              Nothing to configure. A file-system repository holds the CSV, JSON and Parquet files
              you upload to it as datasets — Aran reads no directory on the server for it.
            </p>
          )}

          {form.type === 'ICEBERG_REST' && (
            <IcebergCatalogFields values={form} patch={patch} disabled={saving || testing} testErrors={testErrors} />
          )}

          {form.type === 'SINGER_TAP' && (
            <SingerTapFields
              values={form}
              patch={patch}
              disabled={saving || testing}
              taps={taps}
              tapState={tapState}
              tapsError={tapsError}
              onRetry={() => void tapsQuery.refetch()}
              testErrors={testErrors}
            />
          )}

          {editingRepoId && form.type !== 'FILE_SYSTEM' && (
            <p className="text-[11px] text-muted-foreground" data-testid="repo-masked-note">
              Saved credentials show as ********. Test and Save use the stored value unless you type
              a new one; pointing a kept credential at a new host needs it re-entered.
            </p>
          )}

        </div>

        <ConnectionTestStatus
          testing={testing}
          result={testResult}
          error={testError}
          fieldFailure={testErrors && fieldFailure
            ? { sentence: testErrors.sentence, details: fieldFailure.details ?? null }
            : null}
        />

        <div className="flex items-center justify-between border-t border-border px-5 py-3 bg-muted/5">
          {/* A file-system repository has nothing to connect to, so a test there could only say yes. */}
          {form.type !== 'FILE_SYSTEM' ? (
            <button
              type="button"
              onClick={testRepoConnection}
              disabled={testing || saving}
              className="flex items-center gap-1.5 rounded border border-border/80 bg-muted/20 px-3.5 py-1.5 font-mono text-xs uppercase tracking-wider text-primary hover:bg-primary/10 transition-colors disabled:opacity-40"
            >
              {testing && <Loader2 size={12} className="animate-spin" />}
              Test Connection
            </button>
          ) : <span />}

          <div className="flex gap-2">
            <DialogCancelButton onClick={close} disabled={saving || testing}>
              Cancel
            </DialogCancelButton>
            <DialogPrimaryButton
              onClick={saveRepository}
              disabled={saving || testing || !form.name.trim()}
              data-testid="repo-submit"
              busy={saving}
            >
              {editingRepoId ? 'Save Changes' : 'Save & Register'}
            </DialogPrimaryButton>
          </div>
        </div>
        {guard.asking && (
          <DiscardChangesBar
            what={editingRepoId ? 'this repository' : 'the new repository'}
            onKeep={guard.keep}
            onDiscard={guard.discard}
          />
        )}
    </Dialog>
  );
};
