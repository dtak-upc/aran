import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { GitCompare, Play, RefreshCw, Sparkles, CheckCircle, AlertCircle } from 'lucide-react';
import { CmdHeader } from '@/components/CmdHeader';
import { StatusDot } from '@/components/StatusDot';
import { JobCard } from '@/components/JobCard';
import { LiveStatus } from '@/components/LiveStatus';
import { SchemaGraphCanvas } from '@/components/SchemaGraphCanvas';
import { SchemaDiffList } from '@/components/SchemaDiffList';
import { api } from '@/services/api';
import type { DeferredAlignment, Job } from '@/services/types';
import { integratedOnly } from '@/lib/graphCap';
import { parseUnusedAlignments } from '@/lib/deferrals';
import { loadPromoteComparison, type PromoteComparison } from '@/lib/promoteComparison';
import { DeferredList } from './ValidatePanel';
import { SchemaGraphLegend } from './SchemaGraphLegend';
import { CopyButton } from '@/components/ui/CopyButton';
import { localName } from '@/lib/iri';
import type { GraphData, IntegrationResult, SchemaNode } from './types';
import { useReadOnly } from '@/hooks/useProjectPermissions';
import type { CompileFailure, CompileFailureNames } from '@/lib/compileFailure';
import { CompileFailureCard } from './CompileFailureCard';

/**
 * What a compiled draft changes against the project's ACTIVE schema (J4-P5 "compile validates:
 * diff vs ACTIVE") — the same comparison and list the promote confirmation shows, read when the
 * draft is shown, so the draft can be judged before the promote dialog is even opened.
 */
const DraftComparison: React.FC<{ draftId: string; draftNumber: string; projectId: string }> = ({ draftId, draftNumber, projectId }) => {
  const [state, setState] = useState<{ draftId: string; comparison: PromoteComparison } | null>(null);
  useEffect(() => {
    let cancelled = false;
    void loadPromoteComparison(draftId, projectId, api).then((comparison) => {
      if (!cancelled) setState({ draftId, comparison });
    });
    return () => { cancelled = true; };
  }, [draftId, projectId]);
  const comparison = state?.draftId === draftId ? state.comparison : null;
  return (
    <div data-testid="align-draft-changes" className="bg-card border border-border rounded p-3 flex flex-col gap-2">
      <div className="text-[10px] font-mono font-bold uppercase tracking-wider text-foreground">
        {comparison?.kind === 'ready' ? `Changes against the active v${comparison.active.versionNumber}` : 'Changes against the active schema'}
      </div>
      {comparison === null && <div role="status" className="text-[10.5px] font-mono text-muted-foreground">Comparing…</div>}
      {comparison?.kind === 'already-active' && <div className="text-[10.5px] text-muted-foreground">v{draftNumber} is already this project’s active schema.</div>}
      {comparison?.kind === 'first' && <div className="text-[10.5px] text-muted-foreground">No schema is active yet: promoting this draft makes it the first.</div>}
      {comparison?.kind === 'failed' && (
        <div className="text-[10.5px] text-warning">The comparison could not be computed ({comparison.message}).</div>
      )}
      {comparison?.kind === 'ready' && (
        <div className="max-h-[160px] overflow-y-auto">
          <SchemaDiffList diff={comparison.diff} testId="align-draft-diff"
            removedNote="Promoting this draft removes these from this project's schema: their queries, virtual products and enforced constraints stop working." />
        </div>
      )}
    </div>
  );
};

interface CompilePanelProps {
  rebuildRequired: boolean;
  /** The draft on screen is a rebuild whose promote would clear the rebuild mark. */
  draftClearsRebuild?: boolean;
  onIntegrate: () => void;
  integrating: boolean;
  compileJobId: string | null;
  selectedProjectId: string | null;
  enrolledDatasetIds: string[];
  incrementalDatasetId: string;
  setIncrementalDatasetId: (id: string) => void;
  canIncrement: boolean;
  /** The baseline is no longer the ACTIVE schema — the server would refuse STALE_INCREMENTAL_BASE. */
  staleBaseline?: boolean;
  addableDatasetIds: string[];
  /** What waits for a compile although every alignment is live: enrolled datasets, by name. */
  waitingSentences?: string[];
  datasetName: (datasetId: string) => string;
  onIncrementalAdd: () => void;
  hasBaseline: boolean;
  integrationResult: IntegrationResult | null;
  onCompileDone: (job: Job) => void;
  integrationError: CompileFailure | null;
  /** The project's datasets and the model's alignments, to name what a failure's ids point at. */
  failureNames?: CompileFailureNames;
  /** A promote that is neither confirmed nor failed — the page stopped waiting, or the model
   *  could not be read after a NOT_A_DRAFT (J4-F11). Shown as a status, never under "failed". */
  promoteCheck?: { message: string; checking: boolean } | null;
  onRecheckPromote?: () => void;
  promoted: boolean;
  /** The promote just made left edits made after its draft was built out of the live schema. */
  laterModelChanges?: boolean;
  onPromoteDraft: () => void;
  promoting: boolean;
  /** The server's sentence when it would refuse to promote this draft (already promoted, or replaced
   *  by a newer compile): the promote is disabled and says why. */
  promoteRefusal?: string | null;
  integratedGraph: GraphData | null;
  integratedGraphLoading: boolean;
  integratedGraphError: string | null;
  integratedSelectedNode: SchemaNode | null;
  setIntegratedSelectedNode: (node: SchemaNode | null) => void;
  /** Offer the class alignment that would unblock a deferred one (J4-F8). */
  onAlignClasses?: (classA: string, classB: string) => void;
  /** Why the Add would refuse that class alignment, or null: a refused one is not offered. */
  classAlignmentRefusal?: (classA: string, classB: string) => string | null;
  /** A restored draft's deferred alignments, from their stored reasons; null when unread. */
  storedDeferrals?: DeferredAlignment[] | null;
}

/** Integration triggers (rebuild / incremental add) plus the compiled draft's
 *  result workspace — unused-alignments report, promote action, Turtle view
 *  and the integrated schema graph preview. */
export const CompilePanel: React.FC<CompilePanelProps> = ({
  rebuildRequired,
  draftClearsRebuild = false,
  onIntegrate,
  integrating,
  compileJobId,
  selectedProjectId,
  enrolledDatasetIds,
  incrementalDatasetId,
  setIncrementalDatasetId,
  canIncrement,
  staleBaseline = false,
  addableDatasetIds,
  waitingSentences = [],
  datasetName,
  onIncrementalAdd,
  hasBaseline,
  integrationResult,
  onCompileDone,
  integrationError,
  failureNames,
  promoteCheck = null,
  onRecheckPromote,
  promoted,
  laterModelChanges = false,
  onPromoteDraft,
  promoting,
  promoteRefusal = null,
  integratedGraph,
  integratedGraphLoading,
  integratedGraphError,
  integratedSelectedNode,
  setIntegratedSelectedNode,
  onAlignClasses,
  classAlignmentRefusal,
  storedDeferrals = null,
}) => {
  const readOnly = useReadOnly();
  // J4-F20: the preview draws the integrated classes and properties by default; the source
  // classes, source properties and xsd hubs a compiled graph also carries are one click away.
  const [showSources, setShowSources] = useState(false);
  const preview = useMemo(
    () => (integratedGraph ? (showSources ? { graph: integratedGraph, hidden: 0 } : integratedOnly(integratedGraph)) : null),
    [integratedGraph, showSources],
  );
  const previewKinds = useMemo(() => new Set((preview?.graph.nodes ?? []).map((n) => n.type)), [preview]);
  return (
    <>
      {/* Integration triggers and result inspection */}
      <div className="flex flex-col gap-4 border-none">
        <div className="bg-card border border-border rounded-lg p-4 flex flex-col gap-4">

          {/* A rebuild is always available; an incremental add only once a promoted baseline
              exists and nothing has invalidated it. The banner explains the latter case. */}
          {laterModelChanges ? (
            <div role="status" data-testid="promote-later-changes" className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-[11px] font-mono text-warning">
              Promoted. The model changed after this draft was built. Those changes are not live: rebuild to include them.
            </div>
          ) : rebuildRequired && (
            // The mark clears at a promote, not at a rebuild: once a draft is built, the step left is
            // its promote, and "rebuild" read as if the rebuild just made had done nothing.
            <div className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-[11px] font-mono text-warning">
              {integrationResult && draftClearsRebuild
                ? `Draft v${integrationResult.draftVersionNumber} is built: promote it to make it live, or rebuild again if you changed a wrapper or an enrollment since. Adding a single source waits until a rebuild is promoted.`
                : 'Alignments or sources changed since the last promote: rebuild, then promote, before a single source can be added again.'}
            </div>
          )}

          {waitingSentences.length > 0 && (
            <div role="status" data-testid="compile-waiting" className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-[11px] font-mono text-warning">
              {waitingSentences.join(' ')}
            </div>
          )}

          <button
            data-testid="align-integrate"
            onClick={onIntegrate}
            disabled={integrating || !!compileJobId || !selectedProjectId || enrolledDatasetIds.length === 0}
            {...readOnly.props}
            className={`disabled:opacity-50 disabled:cursor-not-allowed w-full h-11 font-mono text-xs uppercase tracking-widest font-extrabold rounded-md flex items-center justify-center gap-2 transition-all border shadow-lg ${
              !selectedProjectId || enrolledDatasetIds.length === 0 || integrating || compileJobId
                ? 'bg-muted/20 border-border/50 text-muted-foreground opacity-50 cursor-not-allowed'
                : 'bg-success/10 border-success/40 text-success hover:bg-success/20 hover:border-success/60 active:scale-[0.97] cursor-pointer'
            }`}
          >
            {integrating ? (
              <>
                <RefreshCw size={14} className="animate-spin" />
                Submitting job...
              </>
            ) : (
              <>
                <Play size={13} fill="currentColor" />
                Rebuild draft schema ({enrolledDatasetIds.length} sources)
              </>
            )}
          </button>

          <div className="flex flex-col gap-2 border-t border-border/60 pt-3">
            <label htmlFor="incremental-select" className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
              Add source (incremental)
            </label>
            <select
              id="incremental-select"
              data-testid="align-incremental-select"
              value={incrementalDatasetId}
              onChange={(e) => setIncrementalDatasetId(e.target.value)}
              disabled={!canIncrement || addableDatasetIds.length === 0 || integrating || !!compileJobId}
              {...readOnly.props}
              className="h-9 bg-input border border-border rounded-md px-2 font-mono text-xs disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <option value="">Select an enrolled source…</option>
              {addableDatasetIds.map((id) => (
                <option key={id} value={id}>{datasetName(id)}</option>
              ))}
            </select>
            <button
              data-testid="align-incremental-add"
              onClick={onIncrementalAdd}
              disabled={!canIncrement || !incrementalDatasetId || integrating || !!compileJobId}
              {...readOnly.props}
              className={`disabled:opacity-50 disabled:cursor-not-allowed w-full h-9 font-mono text-[11px] uppercase tracking-widest font-bold rounded-md flex items-center justify-center gap-2 transition-all border ${
                !canIncrement || !incrementalDatasetId || integrating || compileJobId
                  ? 'bg-muted/20 border-border/50 text-muted-foreground opacity-50 cursor-not-allowed'
                  : 'bg-primary/10 border-primary/40 text-primary hover:bg-primary/20 active:scale-[0.97] cursor-pointer'
              }`}
            >
              <Play size={12} fill="currentColor" />
              Add without re-reading the others
            </button>
            <p className="font-mono text-[10px] text-muted-foreground leading-relaxed">
              {!hasBaseline
                ? 'Needs a promoted baseline first — rebuild, then promote the draft.'
                : rebuildRequired
                  ? integrationResult && draftClearsRebuild
                    ? 'Blocked: adding a single source waits until a rebuild is promoted.'
                    : 'Blocked: alignments or sources changed since the last promote; rebuild and promote first.'
                  : staleBaseline
                    ? 'Blocked: the active schema is no longer this model\u2019s last promote (a rollback or another project\u2019s promote replaced it) — rebuild and promote first.'
                    : addableDatasetIds.length === 0
                    ? 'Every enrolled source is already in the active schema — enroll another to add one.'
                    : 'Reads only the chosen source and the active integrated graph.'}
            </p>
          </div>

          {compileJobId && !integrationResult && (
            <JobCard
              jobId={compileJobId}
              // The job's own `aran rebuild …` / `aran add source …` title, and its reported stages (J4-F16).
              onDone={onCompileDone}
            />
          )}

          {integrationError && (
            <CompileFailureCard failure={integrationError} names={failureNames} testId="align-compile-error"
              title="Integration Failed" className="gap-2.5 p-3.5 bg-error/5 border border-error/20 rounded-md text-xs font-mono" />
          )}

          {/* Always mounted — visually hidden while there is nothing to say — so the note is
              announced when it appears (LiveStatus); Check again is aria-disabled while it runs,
              so it keeps focus (third review of UA2). */}
          <div
            data-testid={promoteCheck ? 'align-promote-unconfirmed' : undefined}
            className={promoteCheck
              ? 'p-3.5 bg-warning/5 border border-warning/40 rounded-md text-xs font-mono text-foreground flex items-start gap-2.5'
              : 'sr-only'}
          >
            {promoteCheck && <AlertCircle size={15} className="shrink-0 mt-0.5 text-warning" aria-hidden="true" />}
            <div className="space-y-2">
              <LiveStatus testId="align-promote-status" className="text-[10.5px]">
                {promoteCheck ? (
                  <>
                    <span className="block text-xs font-semibold">Promotion not confirmed yet</span>
                    {promoteCheck.message}
                  </>
                ) : null}
              </LiveStatus>
              {promoteCheck && onRecheckPromote && (
                <button
                  type="button"
                  onClick={() => { if (!promoteCheck.checking) onRecheckPromote(); }}
                  aria-disabled={promoteCheck.checking || undefined}
                  className="inline-flex items-center gap-1.5 h-7 px-3 rounded-md border border-border font-semibold hover:border-primary hover:text-primary aria-disabled:opacity-50 aria-disabled:cursor-not-allowed focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                >
                  <RefreshCw size={11} className={promoteCheck.checking ? 'animate-spin' : ''} aria-hidden="true" />
                  {promoteCheck.checking ? 'Checking…' : 'Check again'}
                </button>
              )}
            </div>
          </div>

          {!compileJobId && !integrationResult && (
            <div className="p-4 border border-border/60 bg-muted/10 rounded-md text-xs font-mono text-muted-foreground text-center">
              Enroll sources and accept alignments, then compile all {enrolledDatasetIds.length} enrolled
              source{enrolledDatasetIds.length === 1 ? '' : 's'} into a draft schema version.
            </div>
          )}

          {/* The promote sits in the message that says the draft is built: below the draft's details
              it was out of sight at an ordinary window height. */}
          {integrationResult && !promoted && (
            <div data-testid="align-draft-built" className="p-4 border border-success/20 bg-success/5 rounded-md text-xs font-mono text-success flex flex-col gap-3">
              <p className="text-center">
                {integrationResult.restored
                  ? `Draft v${integrationResult.draftVersionNumber} was compiled earlier and has not been promoted. Review its changes below, then promote it or rebuild.`
                  : `Draft v${integrationResult.draftVersionNumber} is built. Review its changes below, then promote it.`}
              </p>
              <button
                data-testid="align-promote"
                onClick={onPromoteDraft}
                disabled={promoting || (!readOnly.reason && promoteRefusal !== null)}
                {...(readOnly.reason || promoteRefusal === null
                  ? readOnly.props
                  : { title: promoteRefusal, 'aria-describedby': 'align-promote-refusal' })}
                className={`disabled:opacity-50 disabled:cursor-not-allowed h-11 font-mono text-[11px] uppercase tracking-widest font-extrabold rounded-md flex items-center justify-center gap-2 border shadow-md transition-all ${
                  promoting
                    ? 'bg-muted/30 border-border/50 text-muted-foreground opacity-50 cursor-not-allowed'
                    : 'bg-primary/20 border-primary/40 text-primary hover:bg-primary/30 hover:border-primary/60 cursor-pointer hover:shadow-lg active:scale-[0.98]'
                }`}
              >
                {promoting ? (
                  <>
                    <RefreshCw size={13} className="animate-spin" />
                    Saving & Promoting...
                  </>
                ) : (
                  <>
                    <CheckCircle size={13} />
                    Promote v{integrationResult.draftVersionNumber} (this project)…
                  </>
                )}
              </button>
              {/* A role says why once, in the page's note; any other refusal says it here. */}
              {!readOnly.reason && promoteRefusal !== null && (
                <p id="align-promote-refusal" className="text-[10.5px] font-mono text-warning leading-relaxed">{promoteRefusal}</p>
              )}
            </div>
          )}

        </div>
      </div>

      {/* Integrated result workspace (Graph + Actions) */}
      {integrationResult && (
        <div className="bg-card border border-border rounded-lg overflow-hidden shrink-0 flex flex-col gap-0 mt-2 animate-in">
          <CmdHeader
            command={`Draft schema v${integrationResult.draftVersionNumber}`}
            right={
              <div className="flex items-center gap-2">
                <StatusDot variant={promoted ? "ok" : "warn"} label={promoted ? "active schema committed" : "draft pending review"} />
              </div>
            }
          />
          <div className="grid grid-cols-1 lg:grid-cols-[380px_1fr] divide-y lg:divide-y-0 lg:divide-x divide-border min-h-[360px]">

            <div className="p-4 flex flex-col gap-4 bg-muted/10">
              <div className="flex items-center gap-2 text-xs font-mono font-bold uppercase tracking-wider text-foreground">
                <Sparkles size={13} className="text-success" />
                <span>Draft details</span>
              </div>

              <div className="bg-card border border-border rounded p-3 text-[11px] font-mono flex flex-col gap-1.5 leading-relaxed text-muted-foreground">
                <div className="flex justify-between">
                  <span>Draft version:</span>
                  <span className="font-bold text-foreground">v{integrationResult.draftVersionNumber}</span>
                </div>
              </div>

              {/* Once promoted, both describe a promote still to come: the live note replaces them. */}
              {integrationResult.restored && !promoted && (
                <div data-testid="align-draft-restored" className="bg-card border border-border rounded p-3 text-[10.5px] font-mono text-muted-foreground leading-relaxed">
                  {storedDeferrals
                    ? 'This draft was compiled earlier. Its triple count and Turtle were shown to the session that ran the compile and are not stored. The draft itself is intact; the Versions page compares it with the active schema.'
                    : 'The compile report — triple count, unused alignments, Turtle — was shown to the session that ran it and is not stored. The draft itself is intact; the Versions page compares it with the active schema.'}
                </div>
              )}

              {selectedProjectId && !promoted && <DraftComparison draftId={integrationResult.draftVersionId} draftNumber={integrationResult.draftVersionNumber} projectId={selectedProjectId} />}

              {/* Deferred alignments, each with the compiler's reason (J4-F8) — persists with the draft. */}
              {(!integrationResult.restored || storedDeferrals) && (() => {
                const unused = integrationResult.restored ? storedDeferrals : parseUnusedAlignments(integrationResult.unusedAlignments);
                if (unused === null) {
                  return (
                    <div role="alert" data-testid="align-draft-deferred-unread" className="bg-card border border-warning/40 rounded p-3 text-[10.5px] font-mono text-warning leading-relaxed flex items-start gap-1.5">
                      <AlertCircle size={11} className="shrink-0 mt-0.5" aria-hidden="true" />
                      The compile report could not be read, so which alignments it deferred is unknown. Run the Check to see them.
                    </div>
                  );
                }
                return (
                  <div className="bg-card border border-border rounded p-3 flex flex-col gap-2">
                    <div className="flex items-center gap-1.5 text-[10px] font-mono font-bold uppercase tracking-wider text-warning">
                      <AlertCircle size={11} aria-hidden="true" /> Deferred alignments ({unused.length})
                    </div>
                    {unused.length === 0 ? (
                      <div className="text-[10.5px] font-mono text-success">
                        Every accepted alignment was used by the compiler.
                      </div>
                    ) : (
                      <div className="max-h-[180px] overflow-y-auto">
                        <DeferredList deferred={unused} datasetName={datasetName} onAlignClasses={onAlignClasses}
                          classAlignmentRefusal={classAlignmentRefusal} testId="align-draft-deferred" />
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Always mounted, visually hidden until the promote lands, so "live now" is announced
                  (LiveStatus); the person stays here and is told where to read the new version. */}
              <div
                data-testid={promoted ? 'align-version-badge' : undefined}
                className={promoted
                  ? 'p-3 bg-success/10 border border-success/30 rounded-md flex items-start gap-2.5 font-mono text-xs text-success leading-relaxed'
                  : 'sr-only'}
              >
                {promoted && <CheckCircle size={15} className="shrink-0 mt-0.5 text-success" aria-hidden="true" />}
                <div>
                  <LiveStatus testId="align-promoted-status" className="font-bold">
                    {promoted ? `v${integrationResult.draftVersionNumber} is live now.` : null}
                  </LiveStatus>
                  {promoted && (
                    <>
                      <div className="text-[10px] text-success mt-1">
                        Every query in this project reads it. Materialized products keep serving their snapshot and turn stale until refreshed; virtual products follow it on their next read.
                      </div>
                      <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-[10.5px] font-semibold">
                        <Link to="/oql" className="underline underline-offset-2 hover:text-foreground">Query it in the workbench</Link>
                        <Link to="/versions" className="underline underline-offset-2 hover:text-foreground">See v{integrationResult.draftVersionNumber} in Schema versions</Link>
                      </div>
                    </>
                  )}
                </div>
              </div>

              {/* J4-F22: the RDF is for experts — a disclosure, not a panel every user reads.
                  A restored (re-attached) compile carries no turtle to show. */}
              {!integrationResult.restored && (
              <details
                data-testid="align-draft-turtle"
                className="rounded border border-border/70 overflow-hidden"
              >
                <summary className="h-7.5 px-2 py-1.5 bg-muted/40 cursor-pointer text-[10px] font-mono text-muted-foreground">
                  Expert: the draft graph as Turtle ({integrationResult.tripleCount} triples)
                </summary>
                <div className="px-2.5 pt-2 text-[10px] font-mono text-muted-foreground">
                  Graph ID: <span className="select-all text-foreground">{integrationResult.draftVersionId}</span>
                </div>
                <pre className="p-2.5 overflow-auto font-mono text-[9.5px] text-foreground/80 bg-card/65 max-h-[140px] whitespace-pre select-text leading-tight scrollbar-thin">
                  {integrationResult.turtle}
                </pre>
              </details>
              )}
            </div>

            <div className="flex flex-col min-w-0 min-h-0 relative h-[360px]">
              <div className="h-8.5 px-3 border-b border-border/50 bg-muted/20 flex items-center justify-between shrink-0 font-mono text-[10px] uppercase text-muted-foreground">
                <span className="flex items-center gap-1.5 font-bold">
                  <GitCompare size={11} /> Integrated schema graph preview
                </span>
                {integratedGraph && (
                  <label className="flex items-center gap-1.5 normal-case text-[10px] text-muted-foreground">
                    <input
                      type="checkbox"
                      data-testid="align-preview-show-sources"
                      checked={showSources}
                      onChange={(e) => setShowSources(e.target.checked)}
                    />
                    Show source classes and properties ({preview?.hidden ?? 0} hidden)
                  </label>
                )}
              </div>

              <div className="flex-grow relative bg-[radial-gradient(circle_at_1px_1px,var(--border)_1px,transparent_0)] bg-[length:16px_16px] overflow-hidden flex flex-col items-center justify-center min-h-0">
                {integratedGraphLoading ? (
                  <div className="flex flex-col items-center gap-2 font-mono text-xs text-muted-foreground">
                    <RefreshCw size={16} className="animate-spin text-success" />
                    <span>Constructing integrated visual representation...</span>
                  </div>
                ) : integratedGraphError ? (
                  <div className="p-4 text-center max-w-md flex flex-col items-center gap-2">
                    <AlertCircle size={20} className="text-warning" />
                    <div className="font-mono text-xs text-foreground font-semibold">Preview rendering skipped</div>
                    <div className="text-[10px] text-muted-foreground font-mono leading-relaxed">
                      Integrated model was created, but D3 canvas visual preview failed to load: {integratedGraphError}
                    </div>
                  </div>
                ) : !integratedGraph ? (
                  <div className="p-4 text-center max-w-md flex flex-col items-center gap-1.5">
                    <AlertCircle size={20} className="text-muted-foreground opacity-40" />
                    <div className="font-mono text-xs text-muted-foreground font-semibold">No schema graph structure</div>
                    <div className="text-[10px] text-muted-foreground font-mono">Integrated graph contains no renderable nodes. Check the expert Turtle view.</div>
                  </div>
                ) : (
                  <SchemaGraphCanvas
                    graphData={preview?.graph ?? integratedGraph}
                    selectedNode={integratedSelectedNode}
                    onNodeSelect={setIntegratedSelectedNode}
                    ariaLabel={`Draft schema v${integrationResult.draftVersionNumber}`}
                    // F18: the integrated preview mixes classes minted from different
                    // sources, so two "Author" nodes are indistinguishable without the
                    // source qualifier. Source-namespaced IRIs carry their dataset id.
                    nodeSublabel={(n) => {
                      const m = n.iri?.match(/\/source\/([0-9a-f-]{36})\//i);
                      return m ? datasetName(m[1]) : null;
                    }}
                  />
                )}
              </div>

              {preview && (
                <div className="px-3 py-1 border-t border-border/50 bg-card/80">
                  <SchemaGraphLegend kinds={previewKinds} testId="align-preview-legend" />
                </div>
              )}
              <div className="h-8.5 px-3 bg-muted/20 border-t border-border/50 flex items-center justify-between shrink-0 font-mono text-[10px]">
                <span className="text-muted-foreground">Integrated Selection:</span>
                {integratedSelectedNode ? (
                  <div className="flex items-center gap-1.5 max-w-[80%] min-w-0">
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{
                        backgroundColor:
                          integratedSelectedNode.type === 'class'
                            ? 'var(--primary)'
                            : 'var(--accent)',
                      }}
                    />
                    <span className="text-foreground font-bold truncate select-all" title={integratedSelectedNode.iri}>
                      {integratedSelectedNode.label || integratedSelectedNode.id}
                    </span>
                    {/* The name a query uses is the IRI's local name (J4-F27): copy that, or the IRI. */}
                    <CopyButton text={localName(integratedSelectedNode.iri) || integratedSelectedNode.id} label={`the OQL name of ${integratedSelectedNode.label || integratedSelectedNode.id}`} testId="align-copy-integrated-name" caption="name" />
                    <CopyButton text={integratedSelectedNode.iri} label={`the IRI of ${integratedSelectedNode.label || integratedSelectedNode.id}`} testId="align-copy-integrated-iri" caption="IRI" />
                    <span className="text-[8.5px] font-bold bg-muted px-1.5 py-0.2 rounded text-muted-foreground uppercase">
                      {integratedSelectedNode.type}
                    </span>
                  </div>
                ) : (
                  <span className="text-muted-foreground italic">Click an integrated node to inspect</span>
                )}
              </div>
            </div>

          </div>
        </div>
      )}
    </>
  );
};
