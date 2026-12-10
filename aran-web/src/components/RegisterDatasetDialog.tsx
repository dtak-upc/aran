import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertTriangle, Loader2, Radio, Table2, Upload } from 'lucide-react';
import { api } from '@/services/api';
import type { DataRepository, DatasetCreated, Project } from '@/services/types';
import { importKindOf } from '@/lib/singerTap';
import { importModeNote, REPOSITORY_KIND_SHORT } from '@/lib/repositoryKinds';
import { errorMessage, isCancelled } from '@/lib/errors';
import { tooLargeToUpload, UPLOAD_TOO_LARGE } from '@/lib/uploadLimit';
import { BatchOutcomes } from '@/components/ui/BatchOutcomes';
import { Dialog } from '@/components/ui/Dialog';
import { DiscardChangesBar } from '@/components/ui/DiscardChangesBar';
import {
  DialogCancelButton, DialogPrimaryButton, FIELD_INPUT_FOCUSABLE, FieldLabel, FormDialogHeader,
} from '@/components/ui/FormDialog';
import { FileChooser } from '@/components/ui/FileChooser';
import { TransferBar } from '@/components/ui/TransferBar';
import type { TransferProgress } from '@/lib/transfer';
import { ErrorNotice } from '@/components/ErrorNotice';
import { useDismissGuard } from '@/hooks/useDismissGuard';
import { useStopReturnsFocus } from '@/hooks/useStopReturnsFocus';
import { useRelationalEngines } from '@/hooks/queries';
import { datasetPath } from '@/lib/objectPaths';
import { useProjectsStore } from '@/stores/projectsStore';
import { projectShownName } from '@/lib/projectAccess';
import {
  browsableTables,
  enrolmentModes,
  filterTables,
  identifierFromFile,
  liveCostNote,
  outcomeSummary,
  selectionState,
  type EnrolmentMode,
  type EnrolmentOutcome,
} from '@/lib/enrolment';

interface AddDatasetsDialogProps {
  projects: Project[];
  repositories: DataRepository[];
  /** Each repository's registered datasets, name → id: picked twice used to answer 500 (J2-F9). */
  registeredIn: (repositoryId: string) => ReadonlyMap<string, string>;
  /** The project the sheet opens on — the working project, or the launching repository's. */
  initialProjectId: string;
  /** The repository the sheet opens on, when it was launched from one (J2-F9). */
  initialRepositoryId?: string;
  onClose: () => void;
  /** The datasets whose registration started — their bootstrap jobs are the parent's to follow. */
  onStarted: (created: DatasetCreated[]) => void;
  /** Make a project the working one before a link leaves for the Repositories page (J1-F9). */
  onChooseProject?: (projectId: string) => void;
}

const MODE_LABEL: Record<EnrolmentMode, string> = {
  import: 'Import tables',
  live: 'Read live',
  upload: 'Upload a file',
};

/**
 * Add datasets — one sheet for every way data gets into a repository (UI Tier C3; audit J2-F8,
 * J2-F9, J2-F31).
 *
 * Enrolling a 40-table schema used to be 40 trips through three dialogs: pick the project, pick
 * the repository, pick one table from a dropdown, and a table picked twice answered 500. Reading a
 * table live meant keeping "Upload file", typing its exact name and attaching nothing — and on an
 * Iceberg catalog that started no bootstrap at all. Now the project and repository are chosen in
 * place (preset from the working project, or from the repository the sheet was opened from), the
 * repository says how it takes data, and its tables are listed once with checkboxes: registered
 * ones are marked and cannot be picked twice, and the batch reports each table's outcome — a
 * partial failure is never shown as a success. Reading live states its cost before it is chosen.
 * Exemplars: Airbyte's stream selection and Fivetran's schema tab (pick many tables from one
 * listing), Databricks' "Add data" (choose the source, then the objects), Lakehouse Federation's
 * statement that a foreign table is queried in place.
 */
export const RegisterDatasetDialog: React.FC<AddDatasetsDialogProps> = ({
  projects,
  repositories,
  registeredIn,
  initialProjectId,
  initialRepositoryId,
  onClose,
  onStarted,
  onChooseProject,
}) => {
  const ids = useId();
  // The list given here holds the projects the person may change; a name is compared over
  // every project they read, so a namesake they only read still brings the handle out.
  const everyProject = useProjectsStore((s) => s.projects);
  const [projectId, setProjectId] = useState(initialProjectId);
  const projectRepos = useMemo(
    () => repositories.filter((r) => r.projectId === projectId),
    [repositories, projectId],
  );
  const [repositoryId, setRepositoryId] = useState<string>(
    initialRepositoryId ?? repositories.find((r) => r.projectId === initialProjectId)?.id ?? '',
  );
  const repository = projectRepos.find((r) => r.id === repositoryId);

  /* ---- what the repository can do --------------------------------- */
  // A failed read leaves upload on offer and says why import is missing (`TableImportUnchecked`) —
  // for a database only: the read is shared with the repository dialog, and its failure says
  // nothing about a file-system repository.
  const relational = repository?.type === 'RELATIONAL_DB';
  const enginesQuery = useRelationalEngines({ enabled: relational });
  const engines = enginesQuery.data ?? (enginesQuery.error ? [] : null);
  const enginesError = relational && enginesQuery.error ? errorMessage(enginesQuery.error, 'the request failed') : null;

  // A database's ways in depend on its engine's published capabilities: until they answer, no
  // mode is offered, so the default never switches under someone already filling a form (the
  // sheet would otherwise open on Upload and jump to Import when the capabilities landed).
  const capabilitiesKnown = repository?.type !== 'RELATIONAL_DB' || engines !== null;
  const modes = enrolmentModes(repository, engines);
  const [chosenMode, setChosenMode] = useState<EnrolmentMode | null>(null);
  const mode: EnrolmentMode = chosenMode && modes.includes(chosenMode) ? chosenMode : modes[0];
  const importKind = importKindOf(repository, engines);

  /* ---- the schema browser ----------------------------------------- */
  const [scan, setScan] = useState<{ repositoryId: string; tables: string[] | null; error: string | null } | null>(null);
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const browsing = capabilitiesKnown && (mode === 'import' || mode === 'live');
  const ownScan = scan && scan.repositoryId === repositoryId ? scan : null;

  const runScan = useCallback((repoId: string, project: string) => {
    setScan({ repositoryId: repoId, tables: null, error: null });
    api.scanDatasets(project, repoId)
      .then((tables) => setScan((s) => (s && s.repositoryId === repoId ? { ...s, tables } : s)))
      .catch((err) => setScan((s) => (s && s.repositoryId === repoId
        ? { ...s, error: errorMessage(err, 'The source could not be listed.') } : s)));
  }, []);

  // Listed once per repository, when a browsing mode is first shown for it — for a tap this RUNS
  // the tap's discovery, so it is never done for a repository nobody browses.
  useEffect(() => {
    if (!browsing || !repositoryId || ownScan) return;
    // The mode a repository opens on depends on its engine's capabilities, which arrive after
    // mount — so the first listing follows them here rather than from an event.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    runScan(repositoryId, projectId);
  }, [browsing, repositoryId, projectId, ownScan, runScan]);

  const registered = repositoryId ? registeredIn(repositoryId) : new Map<string, string>();
  const tables = browsableTables(ownScan?.tables ?? [], [...registered.keys()]);
  const shown = filterTables(tables, filter);
  const allState = selectionState(shown, selected);
  const picked = tables.filter((t) => !t.registered && selected.has(t.name)).map((t) => t.name);
  /** Listed, and every one already a dataset here: there is nothing left to submit. */
  const allAdded = browsing && !!ownScan?.tables && tables.length > 0 && tables.every((t) => t.registered);

  const toggle = (name: string) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    return next;
  });
  const toggleAllShown = () => setSelected((prev) => {
    const next = new Set(prev);
    const pickable = shown.filter((t) => !t.registered);
    if (allState === 'all') pickable.forEach((t) => next.delete(t.name));
    else pickable.forEach((t) => next.add(t.name));
    return next;
  });
  const selectAllRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = allState === 'some';
  }, [allState]);

  /* ---- upload ------------------------------------------------------ */
  const [name, setName] = useState('');
  const [label, setLabel] = useState('');
  const [description, setDescription] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const chooseFile = (f: File | null) => {
    setFile(f);
    // The identifier a file suggests, unless one was typed: the name a person would have typed.
    if (f && name.trim() === '') setName(identifierFromFile(f.name));
  };

  /* ---- submitting --------------------------------------------------- */
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** An upload refused because its identifier is taken: the dataset it names, to replace instead. */
  const [taken, setTaken] = useState<{ name: string; id: string } | null>(null);
  /** How far the file has got (D5, J8-F21), and the wait on it: aborting ends the upload, or — once every byte is out — only the waiting. */
  const [upload, setUpload] = useState<TransferProgress | null>(null);
  const uploadAbort = useRef<AbortController | null>(null);
  // A stop hands focus to the next control, Cancel — once it is enabled again.
  const cancelRef = useRef<HTMLButtonElement>(null);
  const markStopped = useStopReturnsFocus(upload !== null, cancelRef);
  /** What a stopped upload says: the person's own act, so a note and not an error. */
  const [uploadNote, setUploadNote] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<EnrolmentOutcome[] | null>(null);
  const navigate = useNavigate();

  const dirty = file !== null || name !== '' || label !== '' || description !== '' || selected.size > 0;
  /** The dismissal check (J2-F26); `requestClose(to)` is a link inside the sheet leaving for `to`. */
  const guard = useDismissGuard({
    // A finished batch is not an unsaved edit: what it registered is registered.
    dirty: dirty && outcomes === null,
    busy: saving,
    onDismiss: (to) => {
      onClose();
      if (to) navigate(to);
    },
  });
  const close = () => guard.requestClose();

  const submitUpload = async () => {
    const identifier = name.trim();
    if (!file) {
      setError('Choose a file to upload.');
      return;
    }
    if (!identifier) {
      setError('The dataset needs an identifier.');
      return;
    }
    if (tooLargeToUpload(file)) {
      setError(UPLOAD_TOO_LARGE);
      return;
    }
    if (registered.has(identifier)) {
      setError(`A dataset with the identifier '${identifier}' already exists in this repository. Choose another identifier.`);
      // Only an uploaded dataset takes a new version, and every dataset of a file system was uploaded.
      setTaken(repository?.type === 'FILE_SYSTEM' ? { name: identifier, id: registered.get(identifier)! } : null);
      return;
    }
    const abort = new AbortController();
    uploadAbort.current = abort;
    setSaving(true);
    setError(null);
    setUploadNote(null);
    // The file's own size is the total until the browser reports the request's (a little larger).
    setUpload({ phase: 'sending', loaded: 0, total: file.size });
    try {
      const created = await api.createDatasetWithFile(projectId, repositoryId, {
        name: identifier,
        description: description.trim(),
        displayLabel: label.trim() === '' ? null : label.trim(),
      }, file, { signal: abort.signal, onProgress: setUpload });
      onStarted([created]);
      onClose();
    } catch (err: unknown) {
      if (isCancelled(err)) setUploadNote(errorMessage(err, 'Upload stopped.'));
      else setError(errorMessage(err, 'Failed to register the dataset.'));
    } finally {
      uploadAbort.current = null;
      setUpload(null);
      setSaving(false);
    }
  };

  /** One table, by the route its mode takes. */
  const registerOne = (table: string): Promise<DatasetCreated> => {
    if (mode === 'live') return api.createDataset(projectId, repositoryId, { name: table, description: '' });
    if (importKind === 'stream') return api.importDatasetFromStream(projectId, repositoryId, table);
    if (importKind === 'iceberg table') return api.importDatasetFromIcebergTable(projectId, repositoryId, table);
    return api.importDatasetFromTable(projectId, repositoryId, table);
  };

  const submitBatch = async () => {
    if (picked.length === 0) {
      setError(`Select at least one ${importKind ?? 'table'}.`);
      return;
    }
    setSaving(true);
    setError(null);
    const running: EnrolmentOutcome[] = picked.map((t) => ({ name: t, status: 'waiting' }));
    setOutcomes([...running]);
    const created: DatasetCreated[] = [];
    // One at a time: each registration starts a job on the server, and forty at once would be
    // forty extracts competing for the same source.
    for (let i = 0; i < picked.length; i++) {
      running[i] = { name: picked[i], status: 'sending' };
      setOutcomes([...running]);
      try {
        const done = await registerOne(picked[i]);
        created.push(done);
        running[i] = { name: picked[i], status: 'started', datasetId: done.id };
      } catch (err: unknown) {
        running[i] = { name: picked[i], status: 'failed', message: errorMessage(err, 'the request failed') };
      }
      setOutcomes([...running]);
    }
    setSaving(false);
    if (created.length > 0) onStarted(created);
    // Every one started: nothing left to read here, the list shows them. Any failure stays on
    // screen beside the ones that worked — never a success over a failure.
    if (created.length === picked.length) onClose();
  };

  const submit = () => {
    setTaken(null);
    return mode === 'upload' ? submitUpload() : submitBatch();
  };

  /* ---- render ------------------------------------------------------- */
  const projectName = projects.find((p) => p.id === projectId)?.name ?? 'This project';
  const submitLabel = mode === 'upload'
    ? 'register'
    : mode === 'live'
      ? `read ${picked.length || ''} ${picked.length === 1 ? 'table' : 'tables'} live`.replace('  ', ' ')
      : `import ${picked.length || ''} ${picked.length === 1 ? importKind ?? 'table' : `${importKind ?? 'table'}s`}`.replace('  ', ' ');

  return (
    <Dialog open onClose={close} label="Add datasets" labelledBy={`${ids}-title`} maxWidth="max-w-2xl"
      testId="dataset-add-dialog" className="relative mx-4 rounded-md flex flex-col max-h-[90vh]">
      <FormDialogHeader title="add datasets" titleId={`${ids}-title`} onClose={close} busy={saving} className="shrink-0" />

      <div className="px-5 py-4 space-y-4 overflow-y-auto min-h-0">
        {/* Where — chosen in place, preset from context (J2-F31): no two-step chooser. */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <FieldLabel htmlFor={`${ids}-project`}>project</FieldLabel>
            <select
              id={`${ids}-project`}
              data-testid="datasets-add-project"
              value={projectId}
              disabled={saving || outcomes !== null}
              onChange={(e) => {
                const next = e.target.value;
                setProjectId(next);
                setRepositoryId(repositories.find((r) => r.projectId === next)?.id ?? '');
                setSelected(new Set());
              }}
              className={FIELD_INPUT_FOCUSABLE}
            >
              {projects.map((p) => <option key={p.id} value={p.id}>{projectShownName(p, everyProject)}</option>)}
            </select>
          </div>
          <div className="space-y-1">
            <FieldLabel htmlFor={`${ids}-repository`}>repository</FieldLabel>
            <select
              id={`${ids}-repository`}
              data-testid="datasets-add-repository"
              value={repositoryId}
              disabled={saving || outcomes !== null || projectRepos.length === 0}
              onChange={(e) => { setRepositoryId(e.target.value); setSelected(new Set()); setFilter(''); }}
              className={FIELD_INPUT_FOCUSABLE}
            >
              {projectRepos.length === 0 && <option value="">— none —</option>}
              {projectRepos.map((r) => (
                <option key={r.id} value={r.id} data-name={r.name}>{r.name} · {REPOSITORY_KIND_SHORT[r.type].toLowerCase()}</option>
              ))}
            </select>
          </div>
        </div>

        {projectRepos.length === 0 ? (
          <div role="status" data-testid="datasets-no-repository" className="rounded-md border border-border bg-muted/20 px-3 py-2 text-xs space-y-1">
            <p className="text-foreground">{projectName} has no repository yet.</p>
            <Link to="/repositories" onClick={() => onChooseProject?.(projectId)}
              className="font-semibold text-primary underline underline-offset-2">
              Register a repository in it first
            </Link>
          </div>
        ) : !capabilitiesKnown ? (
          <div role="status" data-testid="dataset-modes-loading" className="flex items-center gap-2 text-muted-foreground font-mono text-xs py-2">
            <Loader2 size={12} className="animate-spin" aria-hidden="true" />
            Checking what {repository?.name} can do…
          </div>
        ) : modes.length === 0 ? (
          // A federated database whose engine can neither copy nor read a table live: it takes no
          // upload either (C3 review 3), so there is no way in to offer.
          <p role="status" data-testid="dataset-modes-none" className="rounded-md border border-border bg-muted/20 px-3 py-2 text-xs text-foreground">
            {repository?.name} takes no datasets this way: its engine can neither import a table nor read one live, and a
            database registered with federation on does not take uploaded files.
          </p>
        ) : (
          <>
            {/* How — what this repository can do, decided from its kind and engine. */}
            <fieldset className="space-y-2">
              <legend className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground mb-1">how</legend>
              <div role="radiogroup" aria-label="How to add datasets" className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {modes.map((m) => (
                  <label
                    key={m}
                    data-testid={`dataset-mode-${m}`}
                    className={`flex items-center gap-2 rounded border px-3 py-2 font-mono text-[11px] cursor-pointer transition-colors ${
                      mode === m ? 'border-primary bg-primary/10 text-foreground' : 'border-border text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <input
                      type="radio"
                      name={`${ids}-mode`}
                      value={m}
                      checked={mode === m}
                      disabled={saving || outcomes !== null}
                      onChange={() => { setChosenMode(m); setError(null); }}
                      className="accent-primary"
                    />
                    {m === 'import' ? <Table2 size={12} aria-hidden="true" /> : m === 'live' ? <Radio size={12} aria-hidden="true" /> : <Upload size={12} aria-hidden="true" />}
                    {m === 'import' && importKind ? `Import ${importKind}s` : MODE_LABEL[m]}
                  </label>
                ))}
              </div>
              {mode === 'import' && importKind && (
                <p className="font-mono text-[10.5px] leading-relaxed text-muted-foreground" data-testid="dataset-import-note">
                  {importModeNote(importKind, repository?.type === 'RELATIONAL_DB' && repository.federated === true)}
                </p>
              )}
              {mode === 'live' && repository && (
                <p className="flex items-start gap-1.5 font-mono text-[10.5px] leading-relaxed text-warning" data-testid="dataset-live-cost">
                  <AlertTriangle size={11} className="mt-0.5 shrink-0" aria-hidden="true" />
                  <span>{liveCostNote(repository.name)}</span>
                </p>
              )}
              {enginesError && (
                <TableImportUnchecked message={enginesError} onRetry={() => void enginesQuery.refetch()} />
              )}
            </fieldset>

            {browsing ? (
              <div className="space-y-2" data-testid="dataset-schema-browser">
                <div className="flex items-center gap-2">
                  <label htmlFor={`${ids}-filter`} className="sr-only">Filter {importKind ?? 'table'}s</label>
                  <input
                    id={`${ids}-filter`}
                    type="search"
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    placeholder={`Filter ${importKind ?? 'table'}s…`}
                    disabled={!ownScan?.tables}
                    className="flex-1 rounded border border-border bg-background px-3 py-1.5 font-mono text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-50"
                  />
                  <span className="font-mono text-[10px] text-muted-foreground whitespace-nowrap" aria-live="polite">
                    {picked.length} selected
                  </span>
                </div>
                {!ownScan || (ownScan.tables === null && !ownScan.error) ? (
                  <div role="status" className="flex items-center gap-2 text-muted-foreground font-mono text-xs py-3">
                    <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                    {importKind === 'stream' ? 'Running the tap’s discovery…' : `Listing ${repository?.name}…`}
                  </div>
                ) : ownScan.error ? (
                  <ErrorNotice compact testId="dataset-scan-error" title={`Couldn't list ${repository?.name}.`}
                    error={ownScan.error} onRetry={() => runScan(repositoryId, projectId)} />
                ) : tables.length === 0 ? (
                  <p className="font-mono text-[11px] text-muted-foreground py-2">No {importKind ?? 'table'}s visible in this repository.</p>
                ) : (
                  <div className="rounded border border-border max-h-64 overflow-y-auto">
                    <label className="flex items-center gap-2 border-b border-border bg-muted/20 px-3 py-1.5 font-mono text-[10px] uppercase tracking-wider text-muted-foreground sticky top-0">
                      <input
                        ref={selectAllRef}
                        type="checkbox"
                        data-testid="dataset-table-select-all"
                        checked={allState === 'all'}
                        disabled={saving || outcomes !== null || shown.every((t) => t.registered)}
                        onChange={toggleAllShown}
                        className="accent-primary"
                      />
                      {filter.trim() ? `all ${shown.length} shown` : `all ${tables.length}`}
                    </label>
                    <ul aria-label={`${importKind ?? 'table'}s of ${repository?.name}`}>
                      {shown.map((t, i) => (
                        // The link sits beside the label, not inside it: interactive content inside
                        // a <label> is invalid, and it made "registered" part of the checkbox's name
                        // (C3 review). The checkbox is named by the table and described as registered.
                        <li key={t.name} className={`flex items-center gap-2 border-b border-border/40 last:border-b-0 pr-3 ${t.registered ? '' : 'hover:bg-muted/10'}`}>
                          <label className={`flex flex-1 min-w-0 items-center gap-2 pl-3 py-1.5 font-mono text-xs ${t.registered ? 'text-muted-foreground' : 'text-foreground cursor-pointer'}`}>
                            <input
                              type="checkbox"
                              data-testid={`dataset-table-${t.name}`}
                              checked={t.registered || selected.has(t.name)}
                              disabled={t.registered || saving || outcomes !== null}
                              onChange={() => toggle(t.name)}
                              aria-describedby={t.registered ? `${ids}-registered-${i}` : undefined}
                              className="accent-primary"
                            />
                            <span className="truncate flex-1">{t.name}</span>
                          </label>
                          {t.registered && (
                            <>
                              <span id={`${ids}-registered-${i}`} hidden>already registered</span>
                              <Link
                                to={datasetPath(registered.get(t.name)!)}
                                aria-label={`registered — open ${t.name}`}
                                onClick={(e) => {
                                  // A new tab leaves the sheet as it is; in place, it is a dismissal
                                  // like any other — ticked tables are not dropped without asking.
                                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                                  e.preventDefault();
                                  guard.requestClose(datasetPath(registered.get(t.name)!));
                                }}
                                className="font-mono text-[9.5px] uppercase tracking-wider text-primary underline underline-offset-2">
                                registered
                              </Link>
                            </>
                          )}
                        </li>
                      ))}
                    </ul>
                    {allAdded && (
                      <p id={`${ids}-all-added`} data-testid="dataset-tables-all-added"
                        className="border-t border-border px-3 py-1.5 font-mono text-[11px] text-muted-foreground">
                        Every {importKind ?? 'table'} here is already added.
                      </p>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <FieldLabel htmlFor={`${ids}-name`}>identifier</FieldLabel>
                    <input id={`${ids}-name`} type="text" data-testid="dataset-name-input" value={name}
                      onChange={(e) => setName(e.target.value)} disabled={saving} placeholder="e.g. customers_2024"
                      aria-describedby={`${ids}-name-note`}
                      className="w-full rounded border border-border bg-background px-3 py-2 font-mono text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-50" />
                  </div>
                  <div className="space-y-1">
                    <FieldLabel htmlFor={`${ids}-label`}>
                      display label <span className="normal-case tracking-normal">(optional)</span>
                    </FieldLabel>
                    <input id={`${ids}-label`} type="text" data-testid="dataset-label-input" value={label}
                      onChange={(e) => setLabel(e.target.value)} disabled={saving} placeholder={name || 'Customers 2024'}
                      className="w-full rounded border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-50" />
                  </div>
                </div>
                <p id={`${ids}-name-note`} className="font-mono text-[10.5px] leading-relaxed text-muted-foreground -mt-1">
                  The identifier names this dataset&apos;s classes and properties, so it cannot change once
                  registered; the label can, whenever you like.
                </p>
                <div className="space-y-1">
                  <FieldLabel htmlFor={`${ids}-description`}>description</FieldLabel>
                  <textarea id={`${ids}-description`} data-testid="dataset-description-input" value={description}
                    onChange={(e) => setDescription(e.target.value)} disabled={saving} rows={2} placeholder="Optional description…"
                    className="w-full rounded border border-border bg-background px-3 py-2 font-mono text-sm text-foreground placeholder:text-muted-foreground resize-none focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-50" />
                </div>
                <div className="space-y-1">
                  <FieldLabel id={`${ids}-file-label`} htmlFor={`${ids}-file`}>file — csv, json or parquet</FieldLabel>
                  <FileChooser id={`${ids}-file`} labelId={`${ids}-file-label`} file={file} onChoose={chooseFile} disabled={saving}
                    testId="dataset-file-input" />
                </div>
                {upload && file && (
                  <TransferBar
                    testId="dataset-upload-progress"
                    progress={upload}
                    label={`Uploading ${file.name}`}
                    onStop={() => {
                      markStopped();
                      uploadAbort.current?.abort();
                    }}
                    stopLabel={upload.phase === 'sending' ? 'Cancel upload' : 'Stop waiting'}
                    stopTitle={upload.phase === 'sending'
                      ? 'The file has not all reached Aran: nothing is registered, and you can send it again.'
                      : 'Aran has the whole file and is registering it; stopping ends only your wait.'}
                  />
                )}
                {uploadNote && (
                  <p role="status" data-testid="dataset-upload-note" className="font-mono text-xs text-foreground">{uploadNote}</p>
                )}
              </div>
            )}
          </>
        )}

        {outcomes && (
          <BatchOutcomes
            testId="dataset-add-results"
            rowTestIdPrefix="dataset-add-result-"
            summary={outcomeSummary(outcomes)}
            rows={outcomes.map((o) => ({
              name: o.name,
              status: o.status,
              tone: o.status === 'started' ? 'done' : o.status === 'failed' ? 'failed' : o.status === 'sending' ? 'busy' : 'waiting',
              text: o.status === 'started' ? '— registered, bootstrapping' : o.status === 'failed' ? `— ${o.message}` : o.status === 'sending' ? '— sending…' : '— waiting',
            }))}
          />
        )}

        {error && (
          <p role="alert" className="font-mono text-xs text-error">
            {error}
            {taken && (
              <>
                {' '}
                <Link
                  to={datasetPath(taken.id)}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                    e.preventDefault();
                    guard.requestClose(datasetPath(taken.id));
                  }}
                  className="text-primary underline underline-offset-2"
                >
                  Upload it as a new version of {taken.name}
                </Link>
              </>
            )}
          </p>
        )}
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3 shrink-0">
        <DialogCancelButton ref={cancelRef} onClick={close} disabled={saving}>
          {outcomes && !saving ? 'close' : 'cancel'}
        </DialogCancelButton>
        {outcomes === null && (
          <DialogPrimaryButton
            data-testid="dataset-submit"
            onClick={() => void submit()}
            disabled={saving || !repository || !capabilitiesKnown || modes.length === 0 || allAdded}
            aria-describedby={allAdded ? `${ids}-all-added` : undefined}
            busy={saving}
          >
            {submitLabel}
          </DialogPrimaryButton>
        )}
      </div>
      {guard.asking && (
        <DiscardChangesBar what="the new datasets" onKeep={guard.keep} onDiscard={guard.discard} />
      )}
    </Dialog>
  );
};

RegisterDatasetDialog.displayName = 'RegisterDatasetDialog';

/**
 * The capability read failed, so table import could not be checked: upload stays on offer, and
 * the note says why import is missing instead of letting its absence pass for "not supported".
 */
export function TableImportUnchecked({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div
      role="status"
      data-testid="dataset-import-unchecked"
      className="flex items-center gap-2 rounded border border-warning/40 bg-warning/5 px-3 py-2 font-mono text-[10px] leading-relaxed text-foreground"
    >
      <AlertTriangle size={12} className="text-warning shrink-0" aria-hidden="true" />
      <span className="flex-1">
        Could not check whether this engine supports table import ({message}), so only file
        upload is offered.
      </span>
      <button
        type="button"
        onClick={onRetry}
        className="rounded border border-border px-2 py-0.5 uppercase tracking-wider hover:bg-muted/20"
      >
        Retry
      </button>
    </div>
  );
}
