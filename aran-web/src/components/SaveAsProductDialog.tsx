import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { InfoTip } from '@/components/InfoTip';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { Dialog } from '@/components/ui/Dialog';
import { PromptHeader } from '@/components/TerminalCard';
import { CONCEPTS } from '@/lib/concepts';
import { ACCESS_MODE_COPY } from '@/lib/productAccessMode';
import { useProjectsStore } from '@/stores/projectsStore';
import { projectShownName } from '@/lib/projectAccess';
import type { Project, ProductAccessMode } from '@/services/types';
import { limitOf } from '@/lib/workbenchRun';
import { baseTableName } from '@/lib/productDoors';

import { formatCount } from '@/lib/format';
import { JobCard } from '@/components/JobCard';
import { useJobEvents } from '@/hooks/useJobEvents';
import { isLive, jobFailureReason } from '@/lib/jobs';

/** A product's name is stored in a 120-character column; the server refuses a longer one. */
const PRODUCT_NAME_MAX = 120;

/**
 * "Save as data product" — the creation dialog opened from the workbench result panel
 * (`OqlPlanView`'s `onSaveAsProduct`).
 *
 * Extracted out of `OqlPlanView` (Phase 5) so the access-mode choice can be rendered in any
 * state directly (`renderToStaticMarkup`), without driving the workbench to the button that
 * opens it: in `OqlPlanView` this dialog is gated behind local `useState` with no prop to force
 * it open. State stays in the parent (this is a controlled/presentational component only).
 */
interface SaveAsProductDialogProps {
  projects: Project[];
  projectId: string;
  onProjectIdChange: (id: string) => void;
  name: string;
  onNameChange: (name: string) => void;
  description: string;
  onDescriptionChange: (description: string) => void;
  accessMode: ProductAccessMode;
  onAccessModeChange: (mode: ProductAccessMode) => void;
  /** The ACTIVE schema version's number, or null when none is promoted yet. */
  schemaVersionNumber: number | null;
  saving: boolean;
  error: string | null;
  /** The created product's id, once saving succeeds — swaps the form for a confirmation. */
  savedId: string | null;
  /** `build`: "save and build" (start the first build once saved) rather than "save only". */
  onSave: (build: boolean) => void;
  /** The first build "save and build" started, followed until it ends. */
  buildJobId?: string | null;
  /** Why that build could not start — the product is saved all the same. */
  buildError?: string | null;
  /** The product is saved and its build start is not answered yet. */
  buildStarting?: boolean;
  onClose: () => void;
  /**
   * The OQL this product will be defined by — the run whose result is on screen, never the
   * editor's current text (J5-F1). Shown read-only so the definition is what the user reads
   * before saving it.
   */
  definition?: string;
  /**
   * The editor no longer holds that query (§4.3 S10): the dialog says which one it saves —
   * "what produced this result (14 min ago)" — and offers to run the current text first instead.
   * `ranAgo` is that run's age in words; `onRunCurrent` closes the dialog and runs the editor.
   */
  diverged?: boolean;
  ranAgo?: string | null;
  onRunCurrent?: () => void;
  /**
   * Where the product will say it came from (W-B10), in a sentence — or why it records nothing:
   * an unsaved worksheet, a tab not saved yet, another project.
   */
  originNote?: string | null;
  /**
   * Once saved: why the product records no origin although the dialog said it would — the
   * worksheet was deleted, or saved without the tab, elsewhere in the meantime (W-B10).
   */
  originDropped?: string | null;
}

export const SaveAsProductDialog: React.FC<SaveAsProductDialogProps> = ({
  projects,
  projectId,
  onProjectIdChange,
  name,
  onNameChange,
  description,
  onDescriptionChange,
  accessMode,
  onAccessModeChange,
  schemaVersionNumber,
  saving,
  error,
  savedId,
  onSave,
  onClose,
  definition,
  diverged = false,
  ranAgo = null,
  onRunCurrent,
  originNote = null,
  originDropped = null,
  buildJobId = null,
  buildError = null,
  buildStarting = false,
}) => {
  // Which button was pressed, so only that one reads "saving…".
  const [savingBuild, setSavingBuild] = useState(false);
  const save = (build: boolean) => {
    setSavingBuild(build);
    onSave(build);
  };
  const saveDisabled = saving || !projectId || !name.trim();
  // `projects` holds the ones the person may change; a name is compared over every project
  // they read, so a namesake they only read still brings the handle out.
  const everyProject = useProjectsStore((s) => s.projects);
  const definitionLimit = definition ? limitOf(definition) : null;
  const chosenHandle = projects.find((p) => p.id === projectId)?.handle ?? null;
  return (
    <Dialog
      open
      onClose={onClose}
      label="Save as data product"
      maxWidth="max-w-[460px]"
      className="font-mono"
      testId="save-product-dialog"
    >
        <PromptHeader command="save as data product" nbsp selectable />
        <div className="p-4 space-y-3 text-[12px]">
          {savedId ? (
            <div className="space-y-3">
              <div className="text-success">✓ data product created</div>
              <SavedNote
                accessMode={accessMode}
                name={name}
                buildJobId={buildJobId}
                buildError={buildError}
                buildStarting={buildStarting}
              />
              {originDropped && (
                <div className="text-[11px] text-foreground leading-relaxed" role="status" data-testid="product-origin-dropped">
                  {originDropped}
                </div>
              )}
              {/* Link text kept: ProductsPage.saveCurrentQueryAsProduct waits for /open data products/. */}
              <Link to={`/products?product=${encodeURIComponent(savedId)}`} className="text-primary underline" onClick={onClose}>
                open data products →
              </Link>
              <div className="flex justify-end pt-1">
                {/* Closing never stops a build: nothing can stop a running job. */}
                <button className="btn btn-ghost sm" onClick={onClose}>close</button>
              </div>
            </div>
          ) : (
            <>
              {definition && (
                <div>
                  <div className="text-[10px] text-muted-foreground mb-1">DEFINITION — the query that produced the result on screen</div>
                  <pre
                    data-testid="product-definition"
                    className="max-h-28 overflow-auto whitespace-pre-wrap break-words bg-muted/40 border border-border rounded px-2 py-1.5 text-[11px] text-foreground select-text"
                  >{definition}</pre>
                  {diverged && (
                    // The divergence choice (§4.3 S10): publish the query that produced the result
                    // on screen — the default, since that is what the user has looked at — or run
                    // the edited text first. Never the edited text unseen (R3, J5-F1).
                    <div data-testid="product-divergence" role="status" className="mt-1 text-[10px] text-foreground leading-relaxed">
                      The editor has changed since this result. Saving publishes what produced this result
                      {ranAgo ? ` (${ranAgo})` : ''}, shown above — not the editor&apos;s text.
                      {onRunCurrent && (
                        <>
                          {' '}
                          <button type="button" data-testid="product-run-current" className="text-primary underline" onClick={onRunCurrent}>
                            Run the current text first
                          </button>
                        </>
                      )}
                    </div>
                  )}
                  {definitionLimit !== null && (
                    <div data-testid="product-definition-limit" className="mt-1 text-[10px] text-warning">
                      This product will hold at most {formatCount(definitionLimit)} rows: the query&apos;s LIMIT applies. Remove it to keep every row.
                    </div>
                  )}
                </div>
              )}
              <div>
                <label htmlFor="product-save-project" className="block text-[10px] text-muted-foreground mb-1">PROJECT</label>
                <select
                  id="product-save-project"
                  className="w-full bg-muted border border-border rounded px-2 py-1.5 text-foreground"
                  value={projectId}
                  onChange={e => onProjectIdChange(e.target.value)}
                >
                  <option value="">— select a project —</option>
                  {projects.map(p => (
                    <option key={p.id} value={p.id}>{projectShownName(p, everyProject)}</option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="product-save-name" className="block text-[10px] text-muted-foreground mb-1">NAME</label>
                <input
                  id="product-save-name"
                  className="w-full bg-muted border border-border rounded px-2 py-1.5 text-foreground"
                  value={name} onChange={e => onNameChange(e.target.value)}
                  // The server's limit: a longer name is refused, so do not let one be typed.
                  maxLength={PRODUCT_NAME_MAX}
                  placeholder="papers_by_author"
                  aria-describedby={name.trim() ? 'product-save-table-name' : undefined}
                />
                {name.trim() && (
                  <p id="product-save-table-name" data-testid="product-save-table-name" className="mt-1 text-[10px] text-muted-foreground leading-relaxed">
                    Readers will name it{' '}
                    <code className="text-foreground select-text">
                      {chosenHandle ? `${chosenHandle}.` : ''}products.{baseTableName(name)}
                    </code>
                    , unless an earlier product of the project has it.
                  </p>
                )}
              </div>
              <div>
                <label htmlFor="product-save-description" className="block text-[10px] text-muted-foreground mb-1">DESCRIPTION</label>
                <input
                  id="product-save-description"
                  className="w-full bg-muted border border-border rounded px-2 py-1.5 text-foreground"
                  value={description} onChange={e => onDescriptionChange(e.target.value)}
                  placeholder="optional"
                />
              </div>
              <div>
                <div className="text-[10px] text-muted-foreground mb-1.5 flex items-center gap-1.5">
                  ACCESS MODE
                  <InfoTip text={CONCEPTS.accessMode} label="access modes" />
                </div>
                <div className="flex flex-col gap-2.5" data-testid="product-access-mode-choice">
                  <label
                    className="flex items-start gap-2 cursor-pointer"
                    aria-label={`Materialized: ${ACCESS_MODE_COPY.MATERIALIZED.choice}`}
                  >
                    <input
                      type="radio"
                      name="product-access-mode"
                      value="MATERIALIZED"
                      className="mt-0.5"
                      data-testid="product-access-mode-materialized"
                      checked={accessMode === 'MATERIALIZED'}
                      onChange={() => onAccessModeChange('MATERIALIZED')}
                    />
                    <span>
                      <span className="text-foreground">Materialized</span>
                      <span className="block text-[10px] text-muted-foreground leading-relaxed">
                        {ACCESS_MODE_COPY.MATERIALIZED.choice}
                      </span>
                    </span>
                  </label>
                  <label
                    className="flex items-start gap-2 cursor-pointer"
                    aria-label={`Virtual: ${ACCESS_MODE_COPY.VIRTUAL.choice}`}
                  >
                    <input
                      type="radio"
                      name="product-access-mode"
                      value="VIRTUAL"
                      className="mt-0.5"
                      data-testid="product-access-mode-virtual"
                      checked={accessMode === 'VIRTUAL'}
                      onChange={() => onAccessModeChange('VIRTUAL')}
                    />
                    <span>
                      <span className="text-foreground">Virtual</span>
                      <span className="block text-[10px] text-muted-foreground leading-relaxed">
                        {ACCESS_MODE_COPY.VIRTUAL.choice}
                      </span>
                    </span>
                  </label>
                </div>
              </div>
              {originNote && (
                <div className="text-[10px] text-muted-foreground leading-relaxed" data-testid="product-origin-note">{originNote}</div>
              )}
              <div className="text-[10px] text-muted-foreground">
                {schemaVersionNumber != null
                  ? `Defined against schema v${schemaVersionNumber}, the active one. A refresh or a virtual read runs under whatever schema is active then, so rows may change; to change the query, create a new product.`
                  : 'No ACTIVE schema version — promote one before saving a product.'}
              </div>
              {error && <ErrorBanner className="p-2">{error}</ErrorBanner>}
              <div className="flex justify-end gap-2 pt-1">
                <button className="btn btn-ghost sm" onClick={onClose}>cancel</button>
                {accessMode === 'VIRTUAL' ? (
                  // Nothing to build: a virtual product is readable once saved.
                  <button className="btn sm" disabled={saveDisabled} onClick={() => save(false)}>
                    {saving ? 'saving…' : 'save'}
                  </button>
                ) : (
                  <>
                    <button className="btn btn-ghost sm" disabled={saveDisabled} onClick={() => save(false)}>
                      {saving && !savingBuild ? 'saving…' : 'save only'}
                    </button>
                    <button className="btn sm" disabled={saveDisabled} onClick={() => save(true)}>
                      {saving && savingBuild ? 'saving…' : 'save and build'}
                    </button>
                  </>
                )}
              </div>
            </>
          )}
        </div>
    </Dialog>
  );
};

/** A server's reason inside our sentence ends with exactly one full stop. */
const asSentence = (reason: string) => `${reason.trim().replace(/\.+$/, '')}.`;

/**
 * What the person has now, in one sentence (J6-F5), and the first build "save and build"
 * started, until it ends: its stages while it runs, then the rows it built or why it failed.
 * A MATERIALIZED product saved without a build is a DRAFT with no rows, and no door (JDBC,
 * Iceberg, agents) serves it until then. One status region for every case, focused when it
 * appears: the button that was pressed has just unmounted with the form, and a region mounted
 * already holding its text is not announced by many screen readers, but a focused one is read,
 * and its later changes (building, then built) are announced from there.
 */
const SavedNote: React.FC<{
  accessMode: ProductAccessMode;
  name: string;
  buildJobId: string | null;
  buildError: string | null;
  buildStarting: boolean;
}> = ({ accessMode, name, buildJobId, buildError, buildStarting }) => {
  const job = useJobEvents(buildJobId);
  const noteRef = useRef<HTMLDivElement>(null);
  useEffect(() => noteRef.current?.focus(), []);
  const running = !!buildJobId && (!job || isLive(job));
  const rowCount = job?.status === 'SUCCEEDED' ? Number(job.result?.rowCount) : NaN;
  let note: string;
  if (accessMode === 'VIRTUAL') note = 'Readable now — it is recomputed from its sources on every read.';
  else if (buildError) note = `The product is saved as DRAFT, but its build could not start: ${asSentence(buildError)} Build it from its page once the cause is fixed.`;
  else if (buildStarting) note = 'Saved. Starting its first build… You can close this dialog: the build keeps running, and Data products shows it.';
  else if (!buildJobId) note = 'Saved as DRAFT with no rows yet. Build it from its page to create its first snapshot — until then JDBC, Iceberg and agents cannot read it.';
  else if (running) note = 'Saved. Building its first snapshot… You can close this dialog: the build keeps running, and Data products shows it.';
  else if (job?.status === 'SUCCEEDED') note = `Built${Number.isFinite(rowCount) ? `: ${formatCount(rowCount)} rows` : ''}. JDBC, Iceberg and agents can read it now.`;
  else note = `The product is saved, but its first build failed: ${asSentence(job ? jobFailureReason(job) : '')} Fix the cause, then build it again from its page.`;
  return (
    <>
      <div
        ref={noteRef}
        tabIndex={-1}
        className="text-[11px] text-foreground leading-relaxed outline-none"
        role="status"
        data-testid="product-saved-note"
      >
        {note}
      </div>
      {running && buildJobId && <JobCard jobId={buildJobId} title={`build ${name}`} />}
    </>
  );
};
