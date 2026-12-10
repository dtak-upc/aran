import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/services/api';
import { readProjectDatasets, useDatasets, useRepositories, useSchemaVersions, useTenantMembers } from '@/hooks/queries';
import type { Project, Dataset, Job, MappingKind, CubeEvidenceEdge } from '@/services/types';
import { StatusDot } from '@/components/StatusDot';
import { useIntegrationModel } from '@/hooks/useIntegrationModel';
import { CHOOSE_PROJECT_SENTENCE, useProjectsStore } from '@/stores/projectsStore';
import { isDemoUser } from '@/services/demo/demoInterceptor';
import { useAuthStore } from '@/stores/authStore';
import { errorMessage } from '@/lib/errors';
import { emptyListClaim, projectDatasetsFrom } from '@/lib/listLoads';
import { modelStatus } from '@/lib/modelStatus';
import { describePromoteFailure, promoteNeedsRecheck } from '@/lib/promoteOutcome';
import { ErrorNotice } from '@/components/ErrorNotice';
import { AlignmentCreator } from '@/components/alignments/AlignmentCreator';
import { MappingPanel } from '@/components/alignments/MappingPanel';
import { JoinDiscoveryModal } from '@/components/alignments/JoinDiscoveryModal';
import { CompilePanel } from '@/components/alignments/CompilePanel';
import { PipelineStepper } from '@/components/alignments/PipelineStepper';
import { ALIGN_STAGE_PANEL_ID, ALIGN_STAGES, autoCheckDue, stageTabId, type AlignStage } from '@/lib/alignStages';
import { SchemaSidePanel } from '@/components/alignments/SchemaSidePanel';
import { SourcesStage } from '@/components/alignments/SourcesStage';
import { ReviewStage, type ReviewDecision, type ReviewOutcome, type ReviewResult } from '@/components/alignments/ReviewStage';
import { ValidatePanel, type ValidationState } from '@/components/alignments/ValidatePanel';
import { useJobsStore } from '@/stores/jobsStore';
import { isLive, isModelJob, latestJob, shouldReattach } from '@/lib/jobs';
import { packJoinLabel } from '@/lib/joinDiscovery';
import { alignmentKindsFor, mappingsNamedIn } from '@/lib/alignmentKinds';
import { alignmentOutcome, classAlignmentRefusal, existingLabels } from '@/lib/alignmentOutcome';
import { storedDeferrals } from '@/lib/deferrals';
import { reviewRow, datasetIdOf } from '@/lib/reviewQueue';
import { manualAddPlan } from '@/lib/manualAdd';
import type { ModelEnrolOutcome } from '@/lib/modelEnrolment';
import { PromoteConfirmDialog } from '@/components/PromoteConfirmDialog';
import { useConfirm } from '@/components/ui/useConfirm';
import { useUrlChoice, useUrlState } from '@/hooks/useUrlState';
import { compileFailureFromJob, type CompileFailure, type CompileFailureNames } from '@/lib/compileFailure';
import { localName, sourceIriPrefix } from '@/lib/iri';
import { formatDateTime } from '@/lib/format';
import { alignmentStanding, compileBacklog, datasetsAwaitingCompile, standingContext, waitingSentences } from '@/lib/alignmentStanding';
import type { SchemaNode, GraphData, IntegrationResult } from '@/components/alignments/types';
import { compileToReattach, runningCompileOf } from '@/components/alignments/compileReattach';
import type { DatasetPickState } from '@/components/alignments/DatasetPickHint';
import { useJoinDiscovery } from '@/components/alignments/useJoinDiscovery';
import { useSchemaSide } from '@/components/alignments/useSchemaSide';
import { ReadOnlyContext, useProjectPermissions } from '@/hooks/useProjectPermissions';
import { MembersLink, ReadOnlyNote } from '@/components/ReadOnlyNote';

/**
 * The Alignments page as a stage layout (UI Tier C2): Enroll →
 * Align → Review → Compile · Promote, one stage on the page at a time, the stage in the address.
 *
 * - **Enroll** lists the project's datasets and which ones this model compiles; enrolment is an
 *   explicit act (J4-F15), never a side effect of browsing a schema.
 * - **Align** owns the pair of schemas — each side a graph and its list twin (J4-F3, J4-F20) — the
 *   creator with its "will be queried as" preview (J4-F7), discovery, and the accepted alignments.
 * - **Review** lists every suggestion with its evidence, in bulk, with reasons (J3-F15, J4-F26).
 * - **Compile · Promote** checks what a rebuild would produce before it runs (J4-P5, J4-F8), then
 *   builds the draft, shows what it changes against ACTIVE, and promotes it.
 *
 * The integration model stays the single source of truth (`useIntegrationModel`): this view keeps
 * no copy of its sources, mappings or constraints.
 */
export const AlignmentsView: React.FC = () => {
  const queryClient = useQueryClient();
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const { readOnlyReason } = useProjectPermissions(selectedProjectId);
  const readOnlyScope = useMemo(() => ({ reason: readOnlyReason, noteId: 'align-read-only' }), [readOnlyReason]);
  const [stage, setStage] = useUrlChoice<AlignStage>('stage', ALIGN_STAGES, 'align');
  /**
   * The accepted alignment a refused rebuild's link opened the Align stage on. Taken from the
   * address once, so a reload or a later visit does not mark it again; held until the error that
   * named it is replaced (below).
   */
  const [mappingParam, setMappingParam] = useUrlState('mapping');
  const [focusedMappingId, setFocusedMappingId] = useState<string | null>(null);

  const { bundle, loading: modelLoading, error: modelError, refresh: refreshModel, actions,
    hasBaseline, canIncrement, staleBaseline } = useIntegrationModel(selectedProjectId);
  const [confirm, confirmDialog] = useConfirm();
  const currentUserId = useAuthStore((s) => s.me?.userId ?? null);

  const acceptedMappings = useMemo(() => bundle?.mappings.filter((m) => m.status === 'ACCEPTED') ?? [], [bundle]);
  // The organization's member list names who added a row; read only when another member did.
  const members = useTenantMembers({ enabled: acceptedMappings.some((m) => m.author && m.author !== currentUserId) });
  const memberName = useCallback(
    (userId: string) => members.data?.find((m) => m.userId === userId)?.displayName, [members.data]);
  const suggestedMappings = useMemo(() => bundle?.mappings.filter((m) => m.status === 'SUGGESTED') ?? [], [bundle]);
  /** Distinct enrolled dataset ids (one dataset can seed several source classes). */
  const enrolledDatasetIds = useMemo(
    () => Array.from(new Set((bundle?.sources ?? []).map((s) => s.datasetId))), [bundle]);
  const isEnrolled = (datasetId: string | null) => !!datasetId && enrolledDatasetIds.includes(datasetId);
  /** Whether `isEnrolled` can be believed: an unread or failed model is not "not enrolled" (review 2 of C2). */
  const enrolmentUnknown: 'checking' | 'failed' | null = modelError ? 'failed' : bundle === null ? 'checking' : null;

  const [loadedDatasets, setDatasets] = useState<Array<Dataset & { repoName: string }>>([]);
  // J4-F24: the project's dataset list has a load state of its own — a failure used to leave
  // "0 datasets found" on screen and the user thinking the uploads were gone.
  const [projectsError, setProjectsError] = useState<unknown>(null);
  const [projectsAnswered, setProjectsAnswered] = useState(false);
  const [datasetsStatus, setDatasetsStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [datasetsError, setDatasetsError] = useState<unknown>(null);
  // The project a dataset response is for: switching projects mid-load must not paint the
  // previous project's datasets under the new one's name.
  const datasetsForProject = useRef<string | null>(null);
  // Once the project's list has loaded, its rows follow the cache: a promote, a compile or an
  // enrolment made on this page re-reads it, and each row says which version holds it. A copy
  // taken at the project switch would still say "not in the active schema yet" after a promote.
  const cachedRepositories = useRepositories().data;
  const cachedDatasets = useDatasets().data;
  const datasets = useMemo(
    () => (datasetsStatus === 'ready' && selectedProjectId && cachedRepositories && cachedDatasets
      ? projectDatasetsFrom(selectedProjectId, cachedRepositories, cachedDatasets).datasets
      : loadedDatasets),
    [datasetsStatus, selectedProjectId, cachedRepositories, cachedDatasets, loadedDatasets],
  );
  const datasetPickState: DatasetPickState = datasets.length > 0 || !selectedProjectId
    ? 'pick'
    : emptyListClaim({
        loading: datasetsStatus === 'loading' || datasetsStatus === 'idle',
        error: datasetsStatus === 'error' ? (datasetsError ?? 'error') : null,
        loaded: 0,
      });

  // The pair's schemas. A side's dataset choice drops the discovery run, which was for the old pair.
  const rowStatus = (id: string) => datasets.find((d) => d.id === id)?.bootstrapStatus;
  const left = useSchemaSide({ onChange: () => discovery.reset(), rowStatus });
  const right = useSchemaSide({ onChange: () => discovery.reset(), rowStatus });

  const [alignmentLabel, setAlignmentLabel] = useState('');
  const [alignmentType, setAlignmentType] = useState<MappingKind>('class');
  const [relationshipName, setRelationshipName] = useState('');
  const [relationshipDirection, setRelationshipDirection] = useState<'forward' | 'backward'>('forward');

  /** The Compile stage's check (J4-P5, J4-F8), and the model state it last checked. */
  const [validation, setValidation] = useState<ValidationState>({ status: 'idle' });
  const validatedSignature = useRef<string | null>(null);

  // ── Enrolment (J4-F15): explicit, or with the first alignment that needs it ───────────────
  const [enrolling, setEnrolling] = useState<ReadonlySet<string>>(new Set());
  const [enrolErrors, setEnrolErrors] = useState<Record<string, string>>({});
  /** A failed enrol or un-enrol, said in the Enroll stage (J4-F14). */
  const [sourcesError, setSourcesError] = useState<string | null>(null);

  const datasetName = (datasetId: string) =>
    datasets.find((d) => d.id === datasetId)?.name ?? datasetId.substring(0, 8);

  const handleEnrol = async (datasetId: string) => {
    if (!selectedProjectId || isEnrolled(datasetId)) return;
    setEnrolling((prev) => new Set(prev).add(datasetId));
    setEnrolErrors((prev) => ({ ...prev, [datasetId]: '' }));
    setSourcesError(null);
    try {
      await actions.addSource(datasetId);
    } catch (err: unknown) {
      const message = `Could not enroll ${datasetName(datasetId)}: ${errorMessage(err, 'unknown error')}`;
      setEnrolErrors((prev) => ({ ...prev, [datasetId]: message }));
      setSourcesError(message);
    } finally {
      setEnrolling((prev) => {
        const next = new Set(prev);
        next.delete(datasetId);
        return next;
      });
    }
  };

  // ── Several at once: ticked in Enroll, one request each, the model read once at the end ──
  const [enrolPicked, setEnrolPicked] = useState<ReadonlySet<string>>(new Set());
  const [enrolRun, setEnrolRun] = useState<ModelEnrolOutcome[] | null>(null);
  const [enrollingMany, setEnrollingMany] = useState(false);
  /** Bumped when the project changes: a run started before stops sending and stops reporting. */
  const enrolRunEpoch = useRef(0);

  const handleEnrolSelected = async (datasetIds: string[]) => {
    if (!selectedProjectId || datasetIds.length === 0 || enrollingMany) return;
    const epoch = enrolRunEpoch.current;
    const current = () => enrolRunEpoch.current === epoch;
    const running: ModelEnrolOutcome[] = datasetIds.map((id) => ({ datasetId: id, name: datasetName(id), status: 'waiting' }));
    setEnrolRun([...running]);
    setEnrollingMany(true);
    setSourcesError(null);
    await actions.addSources(datasetIds, (id, step) => {
      if (!current()) return;
      const i = running.findIndex((o) => o.datasetId === id);
      running[i] = { ...running[i], ...step } as ModelEnrolOutcome;
      setEnrolRun([...running]);
      // A failed one keeps its tick, so a retry is one press.
      if (step.status === 'enrolled') {
        setEnrolPicked((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    }, current);
    if (current()) setEnrollingMany(false);
  };

  /**
   * Enrol the datasets an alignment needs and are not in the model yet — "enrol on the first
   * alignment" (J4-F15). Returns the sentence to show for what was enrolled; throws on a failure,
   * so nothing is added that the compile would only defer.
   */
  const ensureEnrolled = async (datasetIds: Array<string | null>): Promise<string | null> => {
    const needed = Array.from(new Set(datasetIds.filter((id): id is string =>
      !!id && !isEnrolled(id) && datasets.some((d) => d.id === id))));
    if (needed.length === 0) return null;
    for (const id of needed) {
      try {
        await actions.addSource(id);
      } catch (err: unknown) {
        throw new Error(`Could not enroll ${datasetName(id)}, which this alignment needs: ${errorMessage(err, 'unknown error')}`);
      }
    }
    // With the model unread, "enrolled" would be said of datasets that may have been in it all
    // along (enrolling is idempotent), so nothing is claimed (review 2 of C2).
    if (enrolmentUnknown) return null;
    const names = needed.map(datasetName);
    return `Enrolled ${names.join(' and ')} in this model — ${names.length === 1 ? 'it is' : 'they are'} compiled from the next rebuild.`;
  };

  // ── Compile and promote state ─────────────────────────────────────────────────────────────
  const [integrating, setIntegrating] = useState(false);
  /** The compile job to watch; drives the <JobCard> in the compile stage. */
  const [compileJobId, setCompileJobId] = useState<string | null>(null);
  const [integrationResult, setIntegrationResult] = useState<IntegrationResult | null>(null);
  const [incrementalDatasetId, setIncrementalDatasetId] = useState<string>('');
  /** Compile jobs this page has seen end, so a bundle read in the meantime cannot re-attach one. */
  const settledCompileJobs = useRef<Set<string>>(new Set());

  // A reload mid-compile re-attaches to the compile still running (review UA5, J4-F5).
  const bundleCompileJobId = bundle?.compileJob?.jobId ?? null;
  useEffect(() => {
    const next = compileToReattach(bundle, {
      projectId: selectedProjectId,
      compileJobId,
      submitting: integrating,
      settledJobIds: settledCompileJobs.current,
    });
    if (!next) return;
    setCompileJobId(next.jobId);
    // `bundle` is read through bundleCompileJobId: only a different running job should re-run this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bundleCompileJobId, selectedProjectId, compileJobId, integrating]);

  /** Enrolled sources NOT yet in the active integrated graph — the only legal incremental adds. */
  const addableDatasetIds = enrolledDatasetIds.filter(
    (id) => !(bundle?.integratedDatasetIds ?? []).includes(id));
  const [integrationError, setIntegrationError] = useState<CompileFailure | null>(null);

  // A rebuild or incremental add still running when this page was left is picked up again (J8-F7).
  const liveModelJob = useJobsStore((s) => (selectedProjectId
    ? latestJob(Object.values(s.jobs), (j) => isModelJob(j, selectedProjectId) && isLive(j))
    : null));
  const heldModelJob = useJobsStore((s) => (compileJobId ? s.jobs[compileJobId] : undefined));
  useEffect(() => {
    if (!liveModelJob || !shouldReattach(heldModelJob, compileJobId, liveModelJob)) return;
    /* eslint-disable react-hooks/set-state-in-effect */
    setIntegrationError(null);
    setIntegrationResult(null);
    setCompileJobId(liveModelJob.id);
    /* eslint-enable react-hooks/set-state-in-effect */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveModelJob?.id, compileJobId, heldModelJob?.status]);

  const [integratedGraph, setIntegratedGraph] = useState<GraphData | null>(null);
  const [integratedGraphLoading, setIntegratedGraphLoading] = useState(false);
  const [integratedGraphError, setIntegratedGraphError] = useState<string | null>(null);
  const [integratedSelectedNode, setIntegratedSelectedNode] = useState<SchemaNode | null>(null);
  const [promoting, setPromoting] = useState(false);
  const [promoted, setPromoted] = useState(false);
  const [laterModelChanges, setLaterModelChanges] = useState(false);
  const [promoteOpen, setPromoteOpen] = useState(false);
  const [promoteError, setPromoteError] = useState<string | null>(null);
  const [promoteCheck, setPromoteCheck] = useState<
    { err: unknown; runId: string; message: string; checking: boolean } | null
  >(null);

  // The ACTIVE catalog's join edges with their trust tiers (J4-F17).
  const [joinEdges, setJoinEdges] = useState<CubeEvidenceEdge[] | null>(null);
  const [joinEdgesError, setJoinEdgesError] = useState<string | null>(null);
  const activeVersionId = bundle?.activeVersion?.id ?? null;
  useEffect(() => {
    if (!selectedProjectId) return;
    let cancelled = false;
    api.queryEngineEvidence(selectedProjectId)
      .then((ev) => {
        if (cancelled) return;
        setJoinEdges(ev.edges);
        setJoinEdgesError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setJoinEdges(null);
        setJoinEdgesError(errorMessage(err, 'unavailable'));
      });
    return () => { cancelled = true; };
  }, [selectedProjectId, activeVersionId]);

  // ── Property suggestions (they land in the Review stage's queue) ───────────────────────────
  const [suggesting, setSuggesting] = useState(false);
  const [suggestionError, setSuggestionError] = useState<string | null>(null);
  const [suggestionNote, setSuggestionNote] = useState<string | null>(null);

  const handleSuggest = async () => {
    if (!left.datasetId || !right.datasetId) return;
    setSuggesting(true);
    setSuggestionError(null);
    setSuggestionNote(null);
    try {
      const outcome = await actions.suggest(left.datasetId, right.datasetId);
      setSuggestionNote(outcome ? `${outcome.sentence} They wait in Review.` : null);
    } catch (err: unknown) {
      setSuggestionError(errorMessage(err, 'Suggestion failed'));
    } finally {
      setSuggesting(false);
    }
  };

  // ── Join discovery (UI-OD7: explicit only) ────────────────────────────────────────────────
  const discovery = useJoinDiscovery({
    projectId: selectedProjectId, leftId: left.datasetId, rightId: right.datasetId, bundle, refreshModel, ensureEnrolled,
  });

  // ── Projects and datasets ─────────────────────────────────────────────────────────────────
  const handleProjectChange = async (projectId: string) => {
    setSelectedProjectId(projectId);
    useProjectsStore.getState().setActiveProject(projectId || null);
    left.resetForProject();
    right.resetForProject();
    setIntegrationResult(null);
    setIntegrationError(null);
    setPromoteCheck(null);
    setCompileJobId(null);
    setSourcesError(null);
    setEnrolErrors({});
    enrolRunEpoch.current += 1;
    setEnrolPicked(new Set());
    setEnrolRun(null);
    setEnrollingMany(false);
    setValidation({ status: 'idle' });
    validatedSignature.current = null;
    discovery.reset();

    datasetsForProject.current = projectId || null;
    setDatasetsError(null);
    if (!projectId) {
      setDatasets([]);
      setDatasetsStatus('idle');
      return;
    }
    setDatasets([]);
    setDatasetsStatus('loading');
    // Through the query cache (UI Tier C7): two workspace-wide reads, shared with Datasets.
    const result = await readProjectDatasets(queryClient, projectId);
    if (datasetsForProject.current !== projectId) return; // the user has moved on
    setDatasets(result.datasets);
    setDatasetsError(result.error);
    setDatasetsStatus(result.error ? 'error' : 'ready');
  };

  const loadProjects = () => {
    setProjectsError(null);
    api.listProjects()
      .then((data) => {
        setProjects(data);
        setProjectsAnswered(true);
        // The page opens on the project chosen elsewhere, or on the only one (the store's own rule,
        // the demo included). Picking the first of several wrote it as every page's project, and
        // the person found their enrolled sources "gone" under a project they had not chosen.
        const active = useProjectsStore.getState().activeProjectId;
        const initial = active && data.some((p) => p.id === active)
          ? active
          : data.length === 1 || (data.length > 0 && isDemoUser()) ? data[0].id : null;
        if (initial) handleProjectChange(initial);
      })
      .catch((err: unknown) => setProjectsError(err));
  };

  // The top bar's switcher changes the working project while this page is open: follow it, with
  // the same reset a change of project always had here.
  const workingProjectId = useProjectsStore((st) => st.activeProjectId);
  useEffect(() => {
    if (!projectsAnswered || (workingProjectId ?? null) === (selectedProjectId ?? null)) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void handleProjectChange(workingProjectId ?? '');
    // handleProjectChange is re-created every render; the two ids are what this follows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workingProjectId, projectsAnswered]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadProjects();
    // Runs once on mount; loadProjects is re-created every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * "Align X with Y…" from a deferred alignment (J4-F8): open Align on the two classes' datasets
   * with both classes picked and the kind set to class, for the person to name and add.
   */
  const restoredDeferrals = useMemo(() => storedDeferrals(acceptedMappings), [acceptedMappings]);
  const alignClassesRefusal = (classA: string, classB: string) => classAlignmentRefusal(acceptedMappings, classA, classB);
  const handleAlignClasses = (classA: string, classB: string) => {
    const a = datasetIdOf(classA);
    const b = datasetIdOf(classB);
    setStage('align');
    if (!a || !b || a === b) return;
    left.pickOnLoad(classA);
    right.pickOnLoad(classB);
    for (const [side, id, iri] of [[left, a, classA], [right, b, classB]] as const) {
      if (side.datasetId === id && side.graph) {
        const node = side.graph.nodes.find((n) => n.iri === iri);
        if (node) side.select(node);
      } else {
        side.choose(id);
      }
    }
    setAlignmentType('class');
  };

  // Seed the label and kind from the picked pair — an editable default, so not a derived value.
  useEffect(() => {
    if (left.selected && right.selected) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setAlignmentLabel(`${left.selected.label || left.selected.id}_${right.selected.label || right.selected.id}`);
      const first = alignmentKindsFor(left.selected.type, right.selected.type).kinds[0];
      if (first) setAlignmentType(first);
    } else {
      setAlignmentLabel('');
    }
  }, [left.selected, right.selected]);

  const [addMappingError, setAddMappingError] = useState<string | null>(null);
  const [addNote, setAddNote] = useState<string | null>(null);

  const handleAddAlignment = async () => {
    if (!left.selected || !right.selected || !alignmentLabel.trim() || !selectedProjectId) return;
    // Only an accepted alignment is a duplicate: a suggestion discovery kept, or a pair rejected
    // earlier, is the row this add stands for, and it is accepted under the typed label (C2 review).
    const plan = manualAddPlan(bundle?.mappings ?? [],
      { kind: alignmentType, sourceIri: left.selected.iri, targetIri: right.selected.iri });
    if (plan.action === 'duplicate') {
      setAddMappingError('An accepted alignment between these exact elements already exists.');
      return;
    }
    // A row stored B → A means the form's "A → B" is its backward direction.
    const flip = (d: 'forward' | 'backward') => (d === 'forward' ? 'backward' : 'forward');
    const direction = plan.action === 'accept' && plan.reversed ? flip(relationshipDirection) : relationshipDirection;
    const formattedLabel = alignmentType === 'join'
      ? packJoinLabel(alignmentLabel.trim(), relationshipName.trim(), direction)
      : alignmentLabel.trim();
    setAddMappingError(null);
    setAddNote(null);
    try {
      const enrolled = await ensureEnrolled([left.datasetId, right.datasetId]);
      let note: string | null = null;
      if (plan.action === 'accept') {
        // comment '' clears a rejection's reason, which is not why the pair is accepted now.
        await api.patchMapping(selectedProjectId, plan.row.id, 'ACCEPTED', { label: formattedLabel, comment: '' });
        await refreshModel();
        note = plan.row.status === 'SUGGESTED'
          ? `Accepted the suggestion waiting in Review for this pair, as ${alignmentLabel.trim()}.`
          : `This pair was rejected earlier; it is now accepted, as ${alignmentLabel.trim()}.`;
      } else {
        await actions.addMapping({
          kind: alignmentType,
          sourceIri: left.selected.iri,
          targetIri: right.selected.iri,
          label: formattedLabel,
        });
      }
      setAddNote([note, enrolled].filter(Boolean).join(' ') || null);
      left.select(null);
      right.select(null);
      setRelationshipName('');
      setRelationshipDirection('forward');
    } catch (err: unknown) {
      setAddMappingError(errorMessage(err, 'Failed to add alignment'));
    }
  };

  const handleRemoveMapping = async (mappingId: string) => {
    const mapping = (bundle?.mappings ?? []).find((m) => m.id === mappingId);
    if (mapping) {
      const ok = await confirm({
        title: `Delete the alignment ${localName(mapping.sourceIri)} ↔ ${localName(mapping.targetIri)}?`,
        confirmLabel: 'Delete alignment',
        testId: 'align-delete',
        consequences: [
          'It is removed from this model; re-adding it is a new alignment.',
          mapping.application?.state === 'APPLIED'
            ? 'It is compiled: the next add must be a full rebuild, and the active schema keeps what it merged until that rebuild is promoted.'
            : 'It is not in the active schema, so nothing live changes.',
        ],
      });
      if (!ok) return;
    }
    try {
      await actions.remove(mappingId);
    } catch (err: unknown) {
      setAddMappingError(errorMessage(err, 'Failed to delete alignment'));
    }
  };

  /**
   * Un-enrol a dataset (J4-F14): named consequences — the edited wrappers deleted with its rows,
   * the classes only it feeds dropped by the next promoted rebuild — and a failure said in place.
   */
  const handleRemoveSource = async (datasetId: string) => {
    const name = datasetName(datasetId);
    const rows = (bundle?.sources ?? []).filter((s) => s.datasetId === datasetId);
    const editedWrappers = rows.filter((s) => s.wrapperEdited).length;
    const prefix = sourceIriPrefix(datasetId);
    const alignments = (bundle?.mappings ?? []).filter((m) => m.status === 'ACCEPTED'
      && (m.sourceIri.startsWith(prefix) || m.targetIri.startsWith(prefix))).length;
    const ok = await confirm({
      title: `Remove ${name} from this model?`,
      confirmLabel: 'Remove source',
      testId: 'align-unenrol',
      consequences: [
        `Its ${rows.length} source class${rows.length === 1 ? '' : 'es'} leave this model’s next compile; the dataset itself is kept.`,
        ...(editedWrappers > 0
          ? [`${editedWrappers} edited wrapper${editedWrappers === 1 ? ' is' : 's are'} discarded — re-enrolling seeds the generated one again.`]
          : []),
        ...(alignments > 0
          ? [`${alignments} accepted alignment${alignments === 1 ? '' : 's'} that use${alignments === 1 ? 's' : ''} it ${alignments === 1 ? 'stays' : 'stay'}, but the next compile defers ${alignments === 1 ? 'it' : 'them'}.`]
          : []),
        'The active schema is unchanged until the next rebuild is promoted, which drops the classes only this dataset feeds; after a promote, that full rebuild is required before any incremental add.',
      ],
    });
    if (!ok) return;
    setSourcesError(null);
    try {
      await actions.removeSource(datasetId);
    } catch (err: unknown) {
      setSourcesError(`Could not remove ${name}: ${errorMessage(err, 'unknown error')}`);
    }
  };

  // ── Review decisions (J3-F15) ─────────────────────────────────────────────────────────────
  const reviewRows = useMemo(
    () => suggestedMappings.map((m) => reviewRow(m, datasetName)),
    // datasetName reads `datasets`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [suggestedMappings, datasets],
  );

  const rejectedRows = useMemo(
    () => (bundle?.mappings ?? []).filter((m) => m.status === 'REJECTED').map((m) => reviewRow(m, datasetName)),
    // datasetName reads `datasets`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bundle, datasets],
  );

  /** Applies a review decision; the sentence for datasets enrolled for it comes back as the note. */
  const handleReviewDecision = async (decision: ReviewDecision): Promise<ReviewResult> => {
    const out: Record<string, ReviewOutcome> = {};
    if (!selectedProjectId) return { outcomes: out };
    let note: string | null = null;
    if (decision.status === 'ACCEPTED') {
      const needed = decision.ids.flatMap((id) => {
        const m = suggestedMappings.find((x) => x.id === id);
        return m ? [datasetIdOf(m.sourceIri), datasetIdOf(m.targetIri)] : [];
      });
      try {
        note = await ensureEnrolled(needed);
      } catch (err: unknown) {
        const message = errorMessage(err, 'enrollment failed');
        for (const id of decision.ids) out[id] = { ok: false, message };
        return { outcomes: out };
      }
    }
    for (const id of decision.ids) {
      try {
        await api.patchMapping(selectedProjectId, id, decision.status, {
          ...(decision.labels[id] ? { label: decision.labels[id] } : {}),
          // An accept always sends its reason, empty included: the server keeps the stored comment
          // when none is sent, and a pair returned from Rejected would show its rejection's reason
          // as the reason it was accepted (review 2 of C2).
          ...(decision.comment || decision.status === 'ACCEPTED' ? { comment: decision.comment } : {}),
        });
        out[id] = { ok: true };
      } catch (err: unknown) {
        out[id] = { ok: false, message: errorMessage(err, 'refused') };
      }
    }
    await refreshModel();
    return { outcomes: out, note };
  };

  // ── Validate before compiling (J4-P5, J4-F8) ──────────────────────────────────────────────
  /** What a check depends on: the enrolled sources and the accepted alignments with their labels. */
  const modelSignature = useMemo(() => JSON.stringify([
    selectedProjectId,
    [...enrolledDatasetIds].sort(),
    acceptedMappings.map((m) => `${m.id}:${m.label}`).sort(),
  ]), [selectedProjectId, enrolledDatasetIds, acceptedMappings]);

  const runValidation = async () => {
    if (!selectedProjectId) return;
    const projectId = selectedProjectId;
    validatedSignature.current = modelSignature;
    setValidation({ status: 'loading' });
    try {
      const result = await api.validateModel(projectId);
      if (datasetsForProject.current !== projectId) return;
      setValidation({ status: 'ready', result, checkedAt: formatDateTime(new Date().toISOString()) });
    } catch (err: unknown) {
      if (datasetsForProject.current !== projectId) return;
      setValidation({ status: 'error', message: errorMessage(err, 'unknown error') });
    }
  };

  // Opening Compile checks the model as it now stands — once per change, never on every render,
  // and not beside a running compile (it runs when that compile ends).
  const compilingNow = integrating || !!compileJobId || !!bundle?.compileJob;
  useEffect(() => {
    if (!autoCheckDue({
      stage, projectId: selectedProjectId, modelRead: !!bundle, checkedSignature: validatedSignature.current,
      signature: modelSignature, compiling: compilingNow,
    })) return;
    // A network check against an external system: an effect's job.
    void runValidation();
    // runValidation reads the signature it is keyed on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, modelSignature, bundle, selectedProjectId, compilingNow]);

  // ── Compile, incremental add, promote ─────────────────────────────────────────────────────
  /** Start a rebuild or an incremental add; the compile stage's <JobCard> follows the job. */
  const startCompile = async (submit: () => Promise<string>, failure: string) => {
    setIntegrating(true);
    setIntegrationError(null);
    setPromoteCheck(null);
    setIntegrationResult(null);
    setCompileJobId(null);
    try {
      const jobId = await submit();
      setCompileJobId(jobId);
    } catch (err: unknown) {
      const running = runningCompileOf(err);
      if (running) setCompileJobId(running.jobId);
      else setIntegrationError({ message: errorMessage(err, failure) });
    } finally {
      setIntegrating(false);
    }
  };

  const handleIntegrate = async () => {
    if (!selectedProjectId) return;
    await startCompile(() => actions.compile(), 'Failed to start integration.');
  };

  const handleIncrementalAdd = async () => {
    if (!selectedProjectId || !incrementalDatasetId) return;
    await startCompile(() => actions.incrementalIntegrate(incrementalDatasetId),
      'Failed to start incremental integration.');
  };

  /** When the integration job settles, lift its result map into the persistent panel. */
  const handleCompileDone = (job: Job) => {
    settledCompileJobs.current.add(job.id);
    setCompileJobId(null);
    void refreshModel();
    if (job.status === 'SUCCEEDED' && job.result) {
      const d = job.result;
      setIntegrationResult({
        draftVersionId: d.draftVersionId ?? '',
        draftVersionNumber: d.draftVersionNumber ?? '',
        tripleCount: d.tripleCount ?? '',
        unusedAlignments: d.unusedAlignments ?? '',
        turtle: d.turtle ?? '',
        integrationRunId: d.integrationRunId ?? '',
      });
    } else if (job.status === 'FAILED' || job.status === 'CANCELLED') {
      setIntegrationError(compileFailureFromJob(job));
    }
  };

  // The model's pending draft survives a reload (J4-F2).
  const restoredDraft: IntegrationResult | null = !integrationResult && !integrating && !compileJobId
    && bundle?.latestDraftRun
    ? {
      draftVersionId: bundle.latestDraftRun.draftVersionId,
      draftVersionNumber: String(bundle.latestDraftRun.draftVersionNumber),
      tripleCount: '',
      unusedAlignments: '[]',
      turtle: '',
      integrationRunId: bundle.latestDraftRun.runId,
      restored: true,
    }
    : null;
  const displayedDraft = integrationResult ?? restoredDraft;
  // The version list says whether the server would promote this draft (a newer compile may have
  // replaced it, or another tab promoted it); read only while a draft is shown.
  const versionsForDraft = useSchemaVersions(displayedDraft ? selectedProjectId : null).data;
  const shownDraftVersion = versionsForDraft?.find((v) => v.id === displayedDraft?.draftVersionId);
  const draftPromoteRefusal = shownDraftVersion?.canPromote === false ? shownDraftVersion.promoteRefusal ?? null : null;

  const previewDraftId = integrationResult?.draftVersionId
    ?? (!integrating && !compileJobId ? bundle?.latestDraftRun?.draftVersionId : undefined);
  useEffect(() => {
    if (previewDraftId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setIntegratedGraphLoading(true);
      setIntegratedGraphError(null);
      setIntegratedGraph(null);
      setPromoted(false);
      setLaterModelChanges(false);
      setIntegratedSelectedNode(null);
      api.fetchSchemaGraph(previewDraftId)
        .then((g) => {
          if (g.empty || !g.nodes || g.nodes.length === 0) {
            setIntegratedGraph(null);
          } else {
            setIntegratedGraph({
              datasetId: previewDraftId,
              nodes: g.nodes.map((n) => ({ id: n.id, label: n.label, iri: n.iri, type: n.type })),
              edges: g.edges.map((e) => ({ source: e.source, target: e.target, label: e.label })),
            });
          }
        })
        .catch((err: unknown) => setIntegratedGraphError(errorMessage(err, 'Failed to load integrated graph')))
        .finally(() => setIntegratedGraphLoading(false));
    } else {
      setIntegratedGraph(null);
    }
  }, [previewDraftId]);

  /** Promote through the MODEL-AWARE endpoint; never one click (J4-F1). */
  const handlePromoteDraft = () => {
    if (!displayedDraft?.draftVersionId) return;
    if (!displayedDraft.integrationRunId) {
      setIntegrationError({
        message: 'This draft carries no integration run id, so it cannot be promoted as a model run. '
          + 'Re-run the integration and promote the new draft.',
      });
      return;
    }
    setPromoteError(null);
    setPromoteOpen(true);
  };

  /**
   * The promote landed: the person stays here and reads that the version is live, with links to
   * query it and to the history. The draft is held as the compile result, because the model's
   * re-read after a promote has no draft left to restore and would take the message with it.
   */
  const markPromoted = () => {
    if (displayedDraft && !integrationResult) setIntegrationResult(displayedDraft);
    setPromoted(true);
  };

  const readActiveRunId = async (): Promise<string | null | undefined> => {
    if (!selectedProjectId) return undefined;
    const bundleNow = await api.getModel(selectedProjectId).catch(() => null);
    void refreshModel();
    return bundleNow ? (bundleNow.model.activeIntegrationRunId ?? null) : undefined;
  };

  const applyPromoteOutcome = (err: unknown, runId: string, activeRunIdNow: string | null | undefined) => {
    const outcome = describePromoteFailure(err, runId, activeRunIdNow);
    if (outcome.kind === 'landed') {
      setPromoteCheck(null);
      markPromoted();
    } else if (outcome.kind === 'failed') {
      setPromoteCheck(null);
      setIntegrationError({ message: outcome.message });
    } else {
      setPromoteCheck({ err, runId, message: outcome.message, checking: false });
    }
  };

  const confirmPromote = async () => {
    if (!displayedDraft?.integrationRunId) return;
    setPromoting(true);
    setPromoteError(null);
    setPromoteCheck(null);
    try {
      const result = await actions.promoteRun(displayedDraft.integrationRunId);
      markPromoted();
      setPromoteOpen(false);
      if (result?.laterModelChanges) setLaterModelChanges(true);
    } catch (err: unknown) {
      if (promoteNeedsRecheck(err)) {
        setPromoteOpen(false);
        applyPromoteOutcome(err, displayedDraft.integrationRunId, await readActiveRunId());
      } else {
        setPromoteError('Promotion failed: ' + errorMessage(err, 'unknown error'));
      }
    } finally {
      setPromoting(false);
    }
  };

  const handleRecheckPromote = async () => {
    const pending = promoteCheck;
    if (!pending || pending.checking) return;
    setPromoteCheck({ ...pending, checking: true });
    applyPromoteOutcome(pending.err, pending.runId, await readActiveRunId());
  };

  // ── Derived for the stages ────────────────────────────────────────────────────────────────
  const liveVersionNumber = hasBaseline && !staleBaseline && bundle?.activeVersion
    && bundle.baselineVersionId === bundle.activeVersion.id
    ? bundle.activeVersion.versionNumber
    : null;
  // A promoted draft stays on screen as the compile result (markPromoted); it no longer waits.
  const pendingDraftNumber = displayedDraft && !promoted ? Number(displayedDraft.draftVersionNumber) : null;
  const standing = standingContext(bundle);
  const waitingDatasets = datasetsAwaitingCompile(
    datasetsStatus === 'ready' ? datasets : null, enrolledDatasetIds, addableDatasetIds, liveVersionNumber !== null);
  const { changesToCompile, deferredCount } =
    compileBacklog(acceptedMappings, standing, !!bundle?.model.rebuildRequired, waitingDatasets.length);
  // The rebuild mark clears at a promote only when the model has not changed since the run read
  // it, so "promote it" is the next step only for a rebuilt draft that holds every accepted
  // alignment. A wrapper or enrolment edit after that rebuild is not on the wire (a draft run
  // carries no rebuild sequence), which is why the sentence also says to rebuild after one.
  const draftClearsRebuild = !!displayedDraft && !promoted
    && bundle?.latestDraftRun?.draftVersionId === displayedDraft.draftVersionId
    && bundle.latestDraftRun.mode === 'REBUILD'
    && acceptedMappings.every((m) => !['pending', 'stale'].includes(alignmentStanding(m, standing).key));
  const headerModelStatus = modelStatus({
    projectSelected: !!selectedProjectId, loading: modelLoading, error: modelError, loaded: bundle !== null,
  }, {
    compiling: integrating || !!compileJobId,
    changesToCompile,
    draftVersionNumber: pendingDraftNumber,
    liveVersionNumber,
    hasBaseline,
  });
  // The mark outlives neither answer it came with: a rebuild or a Check that answers after the
  // link replaces it, and left standing the row would still claim an error a passing run has
  // replaced. A Check merely reset (the project read on arrival) is no answer, and keeps it.
  const focusedWith = useRef<{ integrationError: CompileFailure | null; validation: ValidationState } | null>(null);
  useEffect(() => {
    if (!mappingParam) return;
    focusedWith.current = { integrationError, validation };
    // The address is written here too, and a render must not navigate.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setFocusedMappingId(mappingParam);
    setMappingParam('');
    // Keyed on the parameter only: the answers are recorded as they stand when the link arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mappingParam]);
  useEffect(() => {
    const at = focusedWith.current;
    if (!at || (at.integrationError === integrationError && (at.validation === validation || validation.status !== 'ready'))) return;
    focusedWith.current = null;
    setFocusedMappingId(null);
  }, [integrationError, validation]);

  const refusedCheck = validation.status === 'ready' && validation.result.status === 'invalid' ? validation.result : null;
  const flaggedIds = useMemo(() => {
    const out = mappingsNamedIn(integrationError?.message, acceptedMappings);
    for (const id of mappingsNamedIn(refusedCheck?.message, acceptedMappings)) out.add(id);
    // A failure that names its alignment by id flags it even when its sentence names no IRI.
    for (const id of [integrationError?.detail?.mappingId, refusedCheck?.detail?.mappingId]) {
      if (id && acceptedMappings.some((m) => m.id === id)) out.add(id);
    }
    return out;
  }, [integrationError, refusedCheck, acceptedMappings]);
  const failureNames = useMemo<CompileFailureNames>(
    () => ({ datasets, mappings: bundle?.mappings ?? [] }), [datasets, bundle]);
  const outcome = left.selected && right.selected
    ? alignmentOutcome(acceptedMappings, {
      kind: alignmentType, sourceIri: left.selected.iri, targetIri: right.selected.iri,
      label: alignmentLabel, relationship: relationshipName,
    })
    : null;

  return (
    <div className="flex-grow flex flex-col p-4 sm:p-6 gap-4 min-h-0 overflow-y-auto">
      {confirmDialog}
      {displayedDraft && (
        <PromoteConfirmDialog
          open={promoteOpen}
          projectId={selectedProjectId ?? ''}
          draft={{ id: displayedDraft.draftVersionId, versionNumber: Number(displayedDraft.draftVersionNumber) }}
          busy={promoting}
          error={promoteError}
          onConfirm={() => void confirmPromote()}
          onCancel={() => setPromoteOpen(false)}
        />
      )}
      <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-4 shrink-0">
        <div className="text-[15px] font-semibold text-foreground" style={{ fontFamily: 'var(--font-display)' }}>
          Alignments
          <span className="text-muted-foreground font-sans font-normal text-[13px] ml-3">Build one schema from your sources — enroll, align, review, compile, promote.</span>
        </div>
        <div className="flex items-center gap-2 text-[10px] font-mono text-muted-foreground">
          <span>{acceptedMappings.length} accepted</span>
          <span aria-hidden="true">·</span>
          <span>{suggestedMappings.length} pending review</span>
          {headerModelStatus && (
            <>
              <span aria-hidden="true">·</span>
              <StatusDot variant={headerModelStatus.variant} label={headerModelStatus.label} />
            </>
          )}
        </div>
      </div>

      <div className="flex flex-col md:flex-row gap-4 items-start md:items-center bg-card border border-border p-4 rounded-lg shrink-0 justify-between">
        <div className="flex items-center gap-3">
          {/* The project is the top bar's working project (ProjectSwitcher): one control for every
              page. This page had a chooser of its own, which wrote the same value. */}
          {projectsAnswered && !selectedProjectId && (
            <span data-testid="align-no-project" className="text-[12px] text-muted-foreground">
              Choose a working project in the top bar to align its datasets.
            </span>
          )}
          {selectedProjectId && datasetsStatus === 'loading' && (
            <span role="status" className="text-[10px] font-mono text-muted-foreground">loading datasets…</span>
          )}
          {selectedProjectId && datasetsStatus === 'ready' && (
            <span className="text-[10px] font-mono text-muted-foreground">
              {datasets.length} datasets
            </span>
          )}
        </div>
      </div>

      {projectsError != null && (
        <ErrorNotice compact testId="align-projects-load-error" title="Couldn't load your projects"
          error={projectsError} onRetry={loadProjects} />
      )}
      {selectedProjectId && datasetsStatus === 'error' && (
        <ErrorNotice compact testId="align-datasets-load-error" title="Couldn't load this project's datasets"
          error={datasetsError} onRetry={() => void handleProjectChange(selectedProjectId)} />
      )}

      {projectsAnswered && projects.length > 0 && !selectedProjectId && (
        <p role="status" data-testid="align-choose-project" className="text-[12px] text-muted-foreground shrink-0">
          {CHOOSE_PROJECT_SENTENCE}
        </p>
      )}

      <ReadOnlyNote id="align-read-only" reason={readOnlyReason} className="shrink-0">
        {selectedProjectId && (
          <MembersLink projectId={selectedProjectId} reason={readOnlyReason}
            projectName={projects.find((p) => p.id === selectedProjectId)?.name ?? selectedProjectId} />
        )}
      </ReadOnlyNote>

      {selectedProjectId && (
        <PipelineStepper
          stage={stage}
          onStageChange={setStage}
          enrolledCount={enrolledDatasetIds.length}
          acceptedCount={acceptedMappings.length}
          pendingCount={suggestedMappings.length}
          compiling={integrating || !!compileJobId}
          draftVersionNumber={pendingDraftNumber}
          liveVersionNumber={liveVersionNumber}
          changesToCompile={changesToCompile}
          deferredCount={deferredCount}
        />
      )}

      {selectedProjectId && (
        // Every stage's changing control reads the reason from here: a viewer walks every stage,
        // and what would be refused is disabled, pointing at the note above.
        <ReadOnlyContext.Provider value={readOnlyScope}>
        <section
          id={ALIGN_STAGE_PANEL_ID}
          role="tabpanel"
          aria-labelledby={stageTabId(stage)}
          data-testid={`align-stage-panel-${stage}`}
          className="flex flex-col gap-4 min-w-0"
        >
          {stage === 'sources' && (
            <SourcesStage
              datasets={datasets}
              sources={bundle?.sources ?? []}
              enrolling={enrolling}
              onEnrol={(id) => void handleEnrol(id)}
              onRemove={(id) => void handleRemoveSource(id)}
              onBrowse={(id) => { setStage('align'); left.choose(id); }}
              modelError={modelError}
              modelRead={bundle !== null}
              actionError={sourcesError}
              listState={datasetPickState}
              selected={enrolPicked}
              onSelectedChange={setEnrolPicked}
              enrolRun={enrolRun}
              enrollingMany={enrollingMany}
              onEnrolSelected={(ids) => void handleEnrolSelected(ids)}
              onOpenCompile={() => setStage('compile')}
            />
          )}

          {stage === 'align' && (
            <>
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 shrink-0">
                <SchemaSidePanel
                  id="tour-align-left"
                  key={`left-${left.datasetId ?? ''}`}
                  side="left"
                  letter="A"
                  datasets={datasets}
                  datasetId={left.datasetId}
                  otherDatasetId={right.datasetId}
                  disabled={!selectedProjectId}
                  onDatasetChange={(id) => left.choose(id)}
                  datasetName={datasetName}
                  pickState={datasetPickState}
                  enrolled={isEnrolled(left.datasetId)}
                  enrolmentUnknown={enrolmentUnknown}
                  enrolling={!!left.datasetId && enrolling.has(left.datasetId)}
                  enrolError={left.datasetId ? (enrolErrors[left.datasetId] || null) : null}
                  onEnrol={() => { if (left.datasetId) void handleEnrol(left.datasetId); }}
                  graph={left.graph}
                  loading={left.loading}
                  bootstrapping={left.bootstrapping}
                  error={left.error}
                  onRetry={() => { if (left.datasetId) void left.load(left.datasetId); }}
                  onReadSchema={() => { if (left.datasetId) void left.bootstrap(left.datasetId); }}
                  selectedNode={left.selected}
                  onSelect={left.select}
                />
                <SchemaSidePanel
                  id="tour-align-right"
                  key={`right-${right.datasetId ?? ''}`}
                  side="right"
                  letter="B"
                  datasets={datasets}
                  datasetId={right.datasetId}
                  otherDatasetId={left.datasetId}
                  disabled={!selectedProjectId}
                  onDatasetChange={(id) => right.choose(id)}
                  datasetName={datasetName}
                  pickState={datasetPickState}
                  enrolled={isEnrolled(right.datasetId)}
                  enrolmentUnknown={enrolmentUnknown}
                  enrolling={!!right.datasetId && enrolling.has(right.datasetId)}
                  enrolError={right.datasetId ? (enrolErrors[right.datasetId] || null) : null}
                  onEnrol={() => { if (right.datasetId) void handleEnrol(right.datasetId); }}
                  graph={right.graph}
                  loading={right.loading}
                  bootstrapping={right.bootstrapping}
                  error={right.error}
                  onRetry={() => { if (right.datasetId) void right.load(right.datasetId); }}
                  onReadSchema={() => { if (right.datasetId) void right.bootstrap(right.datasetId); }}
                  selectedNode={right.selected}
                  onSelect={right.select}
                />
              </div>
              <AlignmentCreator
                leftSelectedNode={left.selected}
                rightSelectedNode={right.selected}
                alignmentLabel={alignmentLabel}
                setAlignmentLabel={setAlignmentLabel}
                alignmentType={alignmentType}
                setAlignmentType={setAlignmentType}
                relationshipName={relationshipName}
                setRelationshipName={setRelationshipName}
                relationshipDirection={relationshipDirection}
                setRelationshipDirection={setRelationshipDirection}
                leftDatasetId={left.datasetId}
                rightDatasetId={right.datasetId}
                leftGraphLoading={left.loading}
                rightGraphLoading={right.loading}
                suggesting={suggesting}
                suggestionError={suggestionError}
                suggestionNote={suggestionNote}
                addMappingError={addMappingError}
                discoveryCandidateCount={discovery.candidates.length}
                discoveryError={discovery.error}
                discovering={discovery.discovering}
                discoveryOpen={discovery.open}
                onAddAlignment={() => void handleAddAlignment()}
                onSuggest={() => void handleSuggest()}
                onOpenDiscovery={discovery.openModal}
                onRunDiscovery={discovery.run}
                outcome={outcome}
                labelSuggestions={existingLabels(acceptedMappings, alignmentType)}
                addNote={addNote ?? discovery.keptNote}
              />
              <MappingPanel
                acceptedMappings={acceptedMappings}
                onDelete={(id) => void handleRemoveMapping(id)}
                flaggedIds={flaggedIds}
                standing={standing}
                joinEdges={joinEdges}
                joinEdgesError={joinEdgesError}
                currentUserId={currentUserId}
                memberName={memberName}
                focusedMappingId={focusedMappingId || null}
              />
            </>
          )}

          {stage === 'review' && (
            <ReviewStage
              rows={reviewRows}
              rejected={rejectedRows}
              onDecide={handleReviewDecision}
              onGoToAlign={() => setStage('align')}
              loadError={modelError}
              loading={projectsError == null && (!!selectedProjectId || !projectsAnswered) && enrolmentUnknown === 'checking'}
            />
          )}

          {stage === 'compile' && (
            <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-4 items-start">
              <ValidatePanel
                state={validation}
                onCheck={() => void runValidation()}
                datasetName={datasetName}
                failureNames={failureNames}
                onAlignClasses={handleAlignClasses}
                classAlignmentRefusal={alignClassesRefusal}
                disabled={compilingNow}
              />
              <div className="flex flex-col gap-2 min-w-0">
                <CompilePanel
                  rebuildRequired={!!bundle?.model.rebuildRequired}
                  draftClearsRebuild={draftClearsRebuild}
                  onIntegrate={() => void handleIntegrate()}
                  integrating={integrating}
                  compileJobId={compileJobId}
                  selectedProjectId={selectedProjectId}
                  enrolledDatasetIds={enrolledDatasetIds}
                  incrementalDatasetId={incrementalDatasetId}
                  setIncrementalDatasetId={setIncrementalDatasetId}
                  canIncrement={canIncrement}
                  staleBaseline={staleBaseline}
                  addableDatasetIds={addableDatasetIds}
                  waitingSentences={waitingSentences(waitingDatasets, canIncrement)}
                  datasetName={datasetName}
                  onIncrementalAdd={() => void handleIncrementalAdd()}
                  hasBaseline={hasBaseline}
                  integrationResult={displayedDraft}
                  onCompileDone={handleCompileDone}
                  integrationError={integrationError}
                  failureNames={failureNames}
                  promoteCheck={promoteCheck}
                  onRecheckPromote={() => void handleRecheckPromote()}
                  promoted={promoted}
                  laterModelChanges={laterModelChanges}
                  onPromoteDraft={handlePromoteDraft}
                  promoting={promoting}
                  promoteRefusal={draftPromoteRefusal}
                  integratedGraph={integratedGraph}
                  integratedGraphLoading={integratedGraphLoading}
                  integratedGraphError={integratedGraphError}
                  integratedSelectedNode={integratedSelectedNode}
                  setIntegratedSelectedNode={setIntegratedSelectedNode}
                  onAlignClasses={handleAlignClasses}
                  classAlignmentRefusal={alignClassesRefusal}
                  storedDeferrals={restoredDeferrals}
                />
              </div>
            </div>
          )}
        </section>
        </ReadOnlyContext.Provider>
      )}

      <JoinDiscoveryModal {...discovery.modalProps} />
    </div>
  );
};
