import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useStore } from 'zustand';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { cachedImpactSources } from '@/services/impactSources';
import useProjectsStore, { preferredProjectId } from '@/stores/projectsStore';
import { ProjectScopeFilter } from '@/components/ProjectScopeFilter';
import { useProjectScope } from '@/hooks/useProjectScope';
import { api } from '@/services/api';
import { queryKeys } from '@/services/queryKeys';
import { useDatasetList } from '@/hooks/queries';
import { emptyListClaim } from '@/lib/listLoads';
import { ErrorNotice } from '@/components/ErrorNotice';
import { ListEmptyBody } from '@/components/ListEmptyBody';
import { ListOnboarding } from '@/components/ListOnboarding';
import { ListSearchBox } from '@/components/ListSearchBox';
import { BlockedReason } from '@/components/BlockedReason';
import { DataTable, Column } from '@/components/DataTable';
import { CONCEPTS } from '@/lib/concepts';
import { RegisterDatasetDialog } from '@/components/RegisterDatasetDialog';
import { EditDatasetDialog } from '@/components/datasets/EditDatasetDialog';
import { DatasetTitle } from '@/components/datasets/DatasetName';
import { DatasetFreshnessCell } from '@/components/datasets/DatasetFreshnessCell';
import { DatasetNameCell } from '@/components/datasets/DatasetNameCell';
import { DriftReviewDialogs } from '@/components/datasets/DriftReviewDialogs';
import { LocalGraphModal } from '@/components/LocalGraphModal';
import { OChip } from '@/components/OChip';
import { JobCard } from '@/components/JobCard';
import { Toast } from '@/components/ui/Toast';
import { useToast } from '@/hooks/useToast';
import { Plus, X, Pencil, Trash2, Eye, Table, Loader2, Sparkles, Network, RefreshCw } from 'lucide-react';
import type { Dataset, DatasetCreated, DatasetPreview, DatasetRefreshPolicy, DriftReport, GraphNode, GraphEdge, Job } from '@/services/types';
import { datasetShownName } from '@/lib/datasetName';
import { awaitsReview, decide, hasHeldVersion, repairableRenames, statusAfterDriftCheck } from '@/lib/driftModel';
import { errorMessage } from '@/lib/errors';
import { useConfirm } from '@/components/ui/useConfirm';
import { readsLive } from '@/lib/datasetAccess';
import { createModelSession } from '@/components/datasets/modelSession';
import type { SchemaGraphInstance } from '@/lib/schema-graph';
import { settleFor, wrapperSeedSelection, type AggregatedDataset } from '@/components/datasets/types';
import { AccessBadge, DatasetOverviewTab } from '@/components/datasets/DatasetOverviewTab';
import { DatasetPreviewTab } from '@/components/datasets/DatasetPreviewTab';
import { DatasetProfileTab } from '@/components/datasets/DatasetProfileTab';
import { DatasetConstraintsTab } from '@/components/datasets/DatasetConstraintsTab';
import { useDatasetConstraints } from '@/components/datasets/useDatasetConstraints';
import { DatasetWrapperTab, type WrapperPreviewState } from '@/components/datasets/DatasetWrapperTab';
import { useJobsStore } from '@/stores/jobsStore';
import { useJobsRead } from '@/hooks/useJobsRead';
import { useIsDark } from '@/lib/theme';
import { useUrlChoice, useUrlState, useUrlText } from '@/hooks/useUrlState';
import { KindFilter } from '@/components/KindFilter';
import { KIND_FILTER_VALUES, REPOSITORY_KIND_SHORT } from '@/lib/repositoryKinds';
import { formatSort, parseSort } from '@/lib/tableSort';
import { usePageObject } from '@/stores/navigationStore';
import { datasetsImpact, datasetUsage } from '@/lib/impact';
import { DatasetUsedByTab } from '@/components/datasets/DatasetUsedByTab';
import { DatasetHistoryTab } from '@/components/datasets/DatasetHistoryTab';
import { usePendingDatasetWatch } from '@/hooks/usePendingDatasetWatch';
import { DatasetStatusChip } from '@/components/datasets/DatasetStatusChip';
import { ObjectPage, type ObjectTab } from '@/components/objectPage/ObjectPage';
import { useJobsSettled } from '@/hooks/useJobEvents';
import {
  datasetBusyLabel,
  isDatasetJob,
  isFailure,
  isLive,
  isProfilingJob,
  jobForCard,
  latestJob,
  profilingSkipped,
  resolveDatasetStatus,
  retryFor,
  type RetryAction,
} from '@/lib/jobs';
import { profilingRequest, runErrorsOf, type ProfileLoad } from '@/components/datasets/profileModel';
import { sourceSchemaColumns } from '@/components/datasets/sourceSchema';
import type { SourceSchemaState } from '@/components/datasets/DatasetOverviewTab';
import { formatDateTime } from '@/lib/format';
import { datasetPath, projectPath, repositoryPath } from '@/lib/objectPaths';
import { without } from '@/lib/records';
import { useProjectPermissionsOf } from '@/hooks/useProjectPermissions';
import { ReadOnlyNote, ReadOnlyProjectsNote } from '@/components/ReadOnlyNote';
import { readOnlyNoteId, readOnlyProps } from '@/lib/projectAccess';
import { DATASET_READ_ONLY_NOTE } from '@/components/datasets/types';

/**
 * The dataset page's tabs, in the object-page anatomy's order (UI Tier C1). `metadata` is the
 * Overview — the id `?tab=` links already carry — and the testids are the e2e page objects'
 * contract (`DatasetsPage`), kept as they were.
 */
const DETAIL_TAB_META = [
  { id: 'metadata', label: 'Overview', testId: 'dataset-tab-overview' },
  { id: 'preview', label: 'Preview', testId: 'dataset-tab-preview' },
  { id: 'profile', label: 'Profile', testId: 'dataset-tab-profile' },
  { id: 'constraints', label: 'Constraints', testId: 'dataset-tab-constraints' },
  { id: 'wrapper', label: 'Wrapper', testId: 'dataset-tab-wrapper' },
  { id: 'used-by', label: 'Used by', testId: 'dataset-tab-used-by' },
  { id: 'history', label: 'History', testId: 'dataset-tab-history' },
] as const;
type DetailTab = (typeof DETAIL_TAB_META)[number]['id'];
const DETAIL_TABS: readonly DetailTab[] = DETAIL_TAB_META.map((t) => t.id);
/** The detail tab a `?tab=` value names; anything else is the Overview. */
function detailTabOf(raw: string): DetailTab {
  return (DETAIL_TABS as readonly string[]).includes(raw) ? (raw as DetailTab) : 'metadata';
}

export const DatasetsListView: React.FC = () => {
  const navigate = useNavigate();
  const { datasetId: routeDatasetId } = useParams<{ datasetId: string }>();
  // Selected field by field: `load()` fires several separate `set()` calls, and a
  // whole-store subscription re-renders this whole view on each one.
  const projects = useProjectsStore((s) => s.projects);
  const storeActiveProjectId = useProjectsStore((s) => s.activeProjectId);
  const setStoreActiveProject = useProjectsStore((s) => s.setActiveProject);
  // Rows belong to several projects: each row's changes follow the caller's role in its project,
  // and only the projects they may change are offered to register into.
  const permissionsOf = useProjectPermissionsOf();
  const rowReadOnly = (projectId: string) => readOnlyProps(permissionsOf(projectId).readOnlyReason, readOnlyNoteId('datasets', projectId));
  const changeableProjects = projects.filter((p) => permissionsOf(p.id).canChange);

  // The list is server state in the query cache (UI Tier C7, D8): a return visit paints the last
  // answer and re-reads it underneath (J8-F18), from two workspace-wide reads instead of a request
  // per project and per repository (J8-F2), and any write or job anywhere that changes it
  // re-reads it (lib/cacheInvalidation.ts). `loading` is true until projects and both reads have
  // answered: Register must not be live before the projects and repositories its wizard lists
  // have loaded (F9, J1-F16, J2-F31). A failed read is rendered, never shown as "No datasets
  // found" (J2-F22, FRONTEND-6).
  const queryClient = useQueryClient();
  const datasetList = useDatasetList();
  const { repositories, error, loading, refreshing, retry: retryList } = datasetList;
  const datasets = useMemo<AggregatedDataset[]>(
    () => datasetList.datasets.map((ds, index) => ({ ...ds, idx: String(index + 1).padStart(2, '0') })),
    [datasetList.datasets],
  );
  /**
   * Fold what a row's own re-read, its job or a drift check learned into the cached list — so the
   * list, and any other view of it, shows it without another workspace-wide read.
   */
  const setDatasets = (update: (prev: Dataset[]) => Dataset[]) =>
    queryClient.setQueryData<Dataset[]>(queryKeys.datasets, (prev) => (prev ? update(prev) : prev));
  const [registerNotice, setRegisterNotice] = useState<'no-project' | 'repository-not-found' | null>(null);
  /** A `?add=` link to a repository of a project the caller only reads: which one, and why not. */
  const [addRefused, setAddRefused] = useState<{ repository: string; reason: string } | null>(null);
  // From the one theme store (J8-F20), not a MutationObserver on <html>.
  const isDark = useIsDark();

  // The list's search, kind filter and order live in the URL (C4, J8-P5): a reload or a shared
  // link shows the same list. The open dataset's tab does too (`?tab=` on /datasets/:id).
  const [search, setSearch] = useUrlText('q');
  const [filterType, setFilterType] = useUrlChoice('kind', KIND_FILTER_VALUES, 'all');
  const [sortParam, setSortParam] = useUrlState('sort');
  const [tabParam, setTabParam] = useUrlState('tab');
  const location = useLocation();
  // The list's own address, so closing a dataset returns to the list as it was filtered.
  const listSearchRef = useRef('');
  useEffect(() => {
    if (!routeDatasetId) listSearchRef.current = location.search;
  }, [routeDatasetId, location.search]);

  /**
   * The "Add datasets" sheet (C3, J2-F9): open on a project, and on a repository when it was
   * launched from one (`?add=<repositoryId>`, the Repositories page's row action).
   */
  const [addSheet, setAddSheet] = useState<{ projectId: string; repositoryId?: string } | null>(null);
  const [addParam, setAddParam] = useUrlState('add');

  const [deletingDatasetId, setDeletingDatasetId] = useState<string | null>(null);
  const [confirm, confirmDialog] = useConfirm();
  /** The dataset whose label and description are being edited (UI-OD8). */
  const [editingDataset, setEditingDataset] = useState<AggregatedDataset | null>(null);
  // J8-F8: a success hides itself; an error stays until dismissed or replaced (lib/toast.ts).
  // `showToast` is stable, so the model session below can hold it for the view's lifetime.
  const { toast, show: showToast, dismiss: dismissToast } = useToast();

  // Local Graph (bootstrapping) states
  const [bootstrapLoading, setBootstrapLoading] = useState<string | null>(null); // datasetId being bootstrapped
  /**
   * datasetId → the bootstrap job watching over it, for the jobs this page started.
   * A reload loses the mapping (jobs are not indexed by dataset server-side), which
   * is why a PENDING row without one falls back to polling itself.
   */
  const [bootstrapJobs, setBootstrapJobs] = useState<Record<string, string>>({});

  /**
   * Schema drift review. A re-bootstrap now asks what it would break before it writes; when the
   * answer is "something already compiled into the active schema", this holds the report and the
   * modal stays open until the user decides. Null means no review is in flight.
   */
  const [driftReview, setDriftReview] = useState<{ dataset: AggregatedDataset; report: DriftReport } | null>(null);
  const [driftChecking, setDriftChecking] = useState(false);
  /**
   * The dataset a bootstrap job was started for. The job overlay used to key off the graph modal's
   * dataset, so a re-read started from a drift review opened on the list (J2-F16) ran with no
   * progress shown and no completion handled.
   */
  const [bootstrapTarget, setBootstrapTarget] = useState<AggregatedDataset | null>(null);
  const [driftBusy, setDriftBusy] = useState(false);
  const [selectedRenames, setSelectedRenames] = useState<string[]>([]);
  const [graphDataset, setGraphDataset] = useState<AggregatedDataset | null>(null);
  const [graphData, setGraphData] = useState<{ nodes: GraphNode[]; edges: GraphEdge[]; tripleCount: number } | null>(null);
  const [graphLoading, setGraphLoading] = useState(false);
  const [graphSelectedNode, setGraphSelectedNode] = useState<GraphNode | null>(null);
  const graphInstanceRef = useRef<SchemaGraphInstance | null>(null);

  const [selectedDataset, setSelectedDataset] = useState<AggregatedDataset | null>(null);
  const [activeDetailTab, setActiveDetailTab] = useState<DetailTab>('metadata');
  const [detailPreviewData, setDetailPreviewData] = useState<DatasetPreview | null>(null);
  const [detailPreviewLoading, setDetailPreviewLoading] = useState(false);
  const [detailPreviewError, setDetailPreviewError] = useState<string | null>(null);
  /** Which preview read owns the pane: selecting another dataset or a newer read retires the rest. */
  const previewRunRef = useRef(0);
  /** The open dataset's stored column profiles (J3-F1), keyed by the dataset they are for (J3-F8). */
  const [profileLoad, setProfileLoad] = useState<ProfileLoad | null>(null);
  /**
   * Profiling runs in flight, and the per-column failures each last reported, by dataset id — so a
   * run started on one dataset never shows as running, or lands its result, on another (J3-F8).
   */
  const [profilingRuns, setProfilingRuns] = useState<Record<string, boolean>>({});
  const [profileRunErrors, setProfileRunErrors] = useState<Record<string, Record<string, string>>>({});

  // A preview answers for the selection it was run on (dataset + class), and is shown only while
  // that selection is on screen — a preview of acm that answered after dblp was opened is not
  // dblp's (third review of UA2).
  // Keyed by the selection AND the SQL it ran (fourth review of UA2): a re-seeded editor must not sit
  // beside the rows of an edit that was discarded.
  // What Validate found, keyed by the selection and the text it ran on: Save's checks run dry
  // (J4-F13) and, where the dataset has a copy, the rows.
  const [wrapperPreview, setWrapperPreview] = useState<WrapperPreviewState | null>(null);
  const [previewingSelection, setPreviewingSelection] = useState<string | null>(null);
  // Which Validate click owns the pane: an answer from an older one never lands over a newer's.
  const validateRunRef = useRef(0);

  // ── Integration-model state for the wrapper & constraints tabs (M6) ─────────
  // The wrapper users edit lives on model_source and reaches the engine at compile.
  // (There was a third, display-only Dataset.wrapper; it was deleted in V27 because nothing
  // read it.) Constraints live on model_constraint, keyed by the
  // integrated class IRI the catalog exposes (so they can filter its int_ view).
  //
  // Held in a store of its own (components/datasets/modelSession.ts) rather than in this view's
  // state: a wrapper save or an enrol answers long after it is made, and it — and every re-read
  // it triggers — must land on the dataset it was made on, never on the one opened since (third
  // review of UA2, J4-F11). The store is where that rule lives and where it is tested.
  const [session] = useState(() => createModelSession({ api, notify: showToast }));
  const modelSources = useStore(session, (s) => s.modelSources);
  const modelConstraints = useStore(session, (s) => s.modelConstraints);
  // V42: constraints the server flagged as orphaned (their integrated class is gone from the
  // active catalog). Held apart from `modelConstraints` because that list is filtered by the
  // selected class and an orphan has no class to be selected under.
  const orphanedConstraints = useStore(session, (s) => s.orphanedConstraints);
  const datasetClasses = useStore(session, (s) => s.datasetClasses);
  const modelLoading = useStore(session, (s) => s.modelLoading);
  // A model that could not be read is not a dataset with no sources: the Wrapper tab used to offer
  // "Enroll in model" over a failed load (J8-F2).
  const modelError = useStore(session, (s) => s.modelError);
  const catalogError = useStore(session, (s) => s.catalogError);
  const selectedWrapperClass = useStore(session, (s) => s.selectedWrapperClass);
  const selectedConstraintClass = useStore(session, (s) => s.selectedConstraintClass);
  const wrapperText = useStore(session, (s) => s.wrapperText);
  const seededSelection = useStore(session, (s) => s.seededSelection);
  // J4-F11's wrapper half: in-flight state keyed by what it is FOR — a save by dataset and class,
  // an enrol by dataset — so another dataset's Save is neither busy nor refused meanwhile.
  const savingWrappers = useStore(session, (s) => s.savingWrappers);
  const saveChecks = useStore(session, (s) => s.saveChecks);
  const checkingSaves = useStore(session, (s) => s.checkingSaves);
  const saveRefusals = useStore(session, (s) => s.saveRefusals);
  const enrollingDatasets = useStore(session, (s) => s.enrolling);
  const enrolChecks = useStore(session, (s) => s.enrolChecks);
  const checkingEnrols = useStore(session, (s) => s.checkingEnrols);
  const constraints = useDatasetConstraints({
    dataset: selectedDataset, session, confirm, notify: showToast, datasetClasses,
  });

  // Put the opened dataset on the session and read its project's model + active catalog, so the
  // wrapper tab can list its enrolled classes and the constraints tab its integrated classes.
  // Both are re-read after every write, mirroring useIntegrationModel. The editor is seeded by the
  // session when — and only when — the selection moves (V49; see `wrapperSeedSelection`).
  useEffect(() => {
    // Clears a stale preview ahead of the network fetch below, which has no
    // render-time equivalent.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setWrapperPreview(null);
    void session.getState().open(selectedDataset);
  }, [selectedDataset, session]);

  // A link from a refused rebuild names the class whose wrapper to fix (`?class=`). Chosen once the
  // model lists it, then dropped from the address, so a reload keeps the class picked after it.
  const [classParam, setClassParam] = useUrlState('class');
  useEffect(() => {
    if (!classParam || !modelSources.some((s) => s.classIri === classParam)) return;
    session.getState().selectWrapperClass(classParam);
    setClassParam('');
  }, [classParam, modelSources, session, setClassParam]);

  /**
   * The open dataset's refresh policy, or null when it has no upstream to refresh from.
   *
   * Loaded per open panel rather than with the dataset list, because most datasets have no policy
   * and the list view shows nothing about freshness — fetching one per repository on mount would
   * be a request whose answer is usually empty and always unread.
   *
   * Carries the dataset id the answer is FOR, not just the answer, for two reasons: a response
   * for a dataset the user has already navigated away from must not be rendered against the one
   * now open (requests can land out of order), and "still loading" must not render as "no
   * upstream" — both would be a bare null, and the panel treats null as a statement about the
   * dataset rather than about the request.
   */
  const [refreshPolicyState, setRefreshPolicyState] =
    useState<{ datasetId: string; policy: DatasetRefreshPolicy | null } | null>(null);

  // Only the newest read or write of the policy may land: since J2-F11 a settling job re-reads
  // the policy, and such a read issued just before a schedule change was saved used to answer
  // after it and put the old policy back (a6-refresh, Tier A merge).
  const refreshPolicySeqRef = useRef(0);
  /** The open dataset, for a write that resolves after the user has moved on. */
  const selectedDatasetIdRef = useRef<string | null>(null);
  useEffect(() => {
    selectedDatasetIdRef.current = selectedDataset?.id ?? null;
  }, [selectedDataset]);
  const loadRefreshPolicy = React.useCallback(async (row: { id: string; projectId: string; repositoryId: string } | null) => {
    if (!row) return;
    const seq = ++refreshPolicySeqRef.current;
    try {
      const all = await api.listRefreshPolicies(row.projectId, row.repositoryId);
      if (seq !== refreshPolicySeqRef.current) return;
      setRefreshPolicyState({ datasetId: row.id, policy: all.find((p) => p.datasetId === row.id) ?? null });
    } catch (err) {
      // Left unset rather than set to null: a failed request is not evidence that the dataset has
      // no upstream, and claiming it is would tell the user their data cannot be refreshed because
      // the backend happened to be unreachable.
      console.error('Failed to load refresh policy:', err);
    }
  }, []);

  /**
   * The open dataset's bootstrapped source schema, for the Overview (J2-F13). Keyed by the dataset
   * it is FOR, for the same two reasons as the refresh policy above.
   */
  const [sourceSchema, setSourceSchema] = useState<SourceSchemaState | null>(null);

  const loadSourceSchema = React.useCallback(async (row: { id: string }) => {
    setSourceSchema({ datasetId: row.id, status: 'loading' });
    let next: SourceSchemaState;
    try {
      next = { datasetId: row.id, status: 'ready', columns: sourceSchemaColumns(await api.fetchSourceGraph(row.id)) };
    } catch (err: unknown) {
      next = { datasetId: row.id, status: 'error', message: errorMessage(err, 'the request failed') };
    }
    setSourceSchema(settleFor<SourceSchemaState>(next));
  }, []);

  /**
   * Read the stored profiles for a dataset. `replace` is for opening it: the new dataset's state
   * takes over whatever was shown. Without it (a run completing), the answer lands only while the
   * state still describes that dataset — the user may have moved on (J3-F8).
   */
  const loadProfiles = async (row: { id: string; projectId: string; repositoryId: string }, replace: boolean) => {
    const loading: ProfileLoad = { datasetId: row.id, status: 'loading' };
    setProfileLoad(replace ? loading : settleFor<ProfileLoad>(loading));
    let next: ProfileLoad;
    try {
      const res = await api.listDatasetProfiles(row.projectId, row.repositoryId, row.id);
      next = { datasetId: row.id, status: 'ready', groups: res.groups };
    } catch (err: unknown) {
      next = { datasetId: row.id, status: 'error', message: errorMessage(err, 'the request failed') };
    }
    setProfileLoad(settleFor<ProfileLoad>(next));
  };

  /** Re-read one dataset from the server and fold it into the list (and the open panel). */
  const refreshDataset = async (row: { id: string; projectId: string; repositoryId: string }) => {
    try {
      const list = await api.listDatasets(row.projectId, row.repositoryId);
      const fresh = list.find((d) => d.id === row.id);
      if (!fresh) return;
      setDatasets((prev) => prev.map((d) => (d.id === fresh.id ? { ...d, ...fresh } : d)));
      setSelectedDataset((prev) => (prev && prev.id === fresh.id ? { ...prev, ...fresh } : prev));
      if (selectedDataset?.id === row.id) {
        void loadRefreshPolicy(row);
        // A bootstrap that just landed has written the schema the Overview shows.
        if (fresh.bootstrapStatus !== 'PENDING') void loadSourceSchema(row);
      }
    } catch (err) {
      console.error(`Failed to refresh dataset ${row.id}:`, err);
    }
  };

  // Every job this tab knows about (GET /api/jobs + the ones it started), so a row's bootstrap,
  // import or refresh is found by dataset id after a navigation or reload (UI audit A6).
  const storeJobs = useJobsStore((s) => s.jobs);
  const dismissedJobs = useJobsStore((s) => s.dismissed);
  const jobList = useMemo(() => Object.values(storeJobs), [storeJobs]);
  const datasetJob = (datasetId: string) => latestJob(jobList, (j) => isDatasetJob(j, datasetId));

  const selectedDatasetJob = selectedDataset ? datasetJob(selectedDataset.id) : null;
  const selectedProfileJob = selectedDataset
    ? latestJob(jobList, (j) => isProfilingJob(j, selectedDataset.id))
    : null;
  // A held job is worth a card only while its decision still waits — the dataset still reads
  // DRIFTED (after a discard or an apply it does not, and the card would describe a decision
  // already taken).
  const detailJob = jobForCard(selectedDatasetJob, dismissedJobs, {
    awaitingDecision: !!selectedDataset && awaitsReview(selectedDataset),
  });
  const profileJob = jobForCard(selectedProfileJob, dismissedJobs);
  // A profiling run started after the bootstrap supersedes what the bootstrap said about it.
  const skippedProfiling = selectedProfileJob && selectedDatasetJob
    && selectedProfileJob.createdAt > selectedDatasetJob.createdAt
    ? null
    : profilingSkipped(selectedDatasetJob);
  const jobsRead = useJobsRead();

  /**
   * What uses the open dataset (UI Tier C1, J2-F14), read when its "Used by" tab opens — the same
   * reading its delete's confirmation names. Through the cache: the catalog and product
   * references are shared with the workbench and the class pages, and a write or promote that
   * moves either re-reads it (lib/cacheInvalidation.ts).
   */
  const usageQuery = useQuery({
    queryKey: queryKeys.datasetUsage(selectedDataset?.id ?? ''),
    queryFn: () => datasetUsage([selectedDataset!.id],
      cachedImpactSources(projects, queryClient, selectedDataset!.projectId)),
    enabled: !!selectedDataset && activeDetailTab === 'used-by',
  });

  // When the open dataset's job ends, re-read what it changed: the row and its freshness after a
  // bootstrap, import or refresh (J2-F11); the stored profile after a profiling run this page
  // re-attached to or retried (J3-F7).
  useJobsSettled([selectedDatasetJob, selectedProfileJob], (job) => {
    if (!selectedDataset) return;
    if (isProfilingJob(job, selectedDataset.id)) {
      // The tab shows stored evidence (J3-F1): re-read it once the run has written it.
      if (job.status === 'SUCCEEDED') void loadProfiles(selectedDataset, true);
      return;
    }
    void refreshDataset(selectedDataset);
    void loadRefreshPolicy(selectedDataset);
  });

  /**
   * A dataset mid-change (PENDING, or a live refresh) is followed to its real end so its badge
   * flips on its own: each repository's list is re-read once per tick (J2-F24 — forty pending
   * imports were forty pollers), immediately when one of its jobs ends, and a PENDING row whose
   * job already failed stops being watched and reads Failed (register F5).
   */
  usePendingDatasetWatch(datasets, jobList, (fresh) => {
    setDatasets((prev) => prev.map((d) => {
      const f = fresh.find((x) => x.id === d.id);
      return f ? { ...d, ...f } : d;
    }));
    setSelectedDataset((prev) => {
      const f = prev && fresh.find((x) => x.id === prev.id);
      return f && prev ? { ...prev, ...f } : prev;
    });
  });

  const projectScope = useProjectScope();
  const filteredDatasets = useMemo(() => {
    return datasets.filter((ds) => {
      const matchesSearch =
        ds.name.toLowerCase().includes(search.toLowerCase()) ||
        (ds.displayLabel ?? '').toLowerCase().includes(search.toLowerCase()) ||
        ds.description.toLowerCase().includes(search.toLowerCase()) ||
        ds.repoName.toLowerCase().includes(search.toLowerCase());

      const matchesType = filterType === 'all' || ds.repoType === filterType;

      const matchesProject = projectScope.projectId === null || ds.projectId === projectScope.projectId;

      return matchesSearch && matchesType && matchesProject;
    });
  }, [datasets, search, filterType, projectScope.projectId]);

  // Sortable by what a reader scans for (J2-F28, C4's Table); the actions stay pinned to the right
  // edge, which a 1280 px screen used to clip.
  const columns: Column<AggregatedDataset>[] = [
    { key: 'idx', label: '', srLabel: 'Row', width: '28px', num: true, mono: true, rowNumber: true },
    // The actions are pinned right from 768 px and the name left from 1024 px, bounded at 22 rem by
    // Table (J8-F15, D1): the table is ~1,400 px wide, and a row that has scrolled sideways must
    // keep its buttons and, where the box can hold both pins, still say what it is.
    { key: 'name', label: 'dataset identifier', mono: true, sortValue: true, sticky: 'left' },
    { key: 'description', label: 'description' },
    { key: 'repoName', label: 'repository', width: '150px', sortValue: true },
    { key: 'repoType', label: 'kind', width: '120px', sortValue: (d) => REPOSITORY_KIND_SHORT[d.repoType] },
    { key: 'accessMode', label: 'read from', width: '96px', sortValue: true },
    // How old what a query reads is, how it is kept fresh, and what needs someone (J2-F17).
    { key: 'freshness', label: 'updates', width: '170px' },
    { key: 'projectName', label: 'project', width: '130px', sortValue: true },
    { key: 'actions', label: 'actions', width: '120px', align: 'right', sticky: 'right' },
  ];
  const sort = parseSort(sortParam, columns.filter((c) => c.sortValue).map((c) => c.key));

  const handleRegisterClick = () => {
    // Reachable only once the list has loaded (the button is disabled until then), so an empty
    // project list is true — said in place, with the way on, instead of a 4 s toast.
    if (projects.length === 0) {
      setRegisterNotice('no-project');
      return;
    }
    setRegisterNotice(null);
    setAddSheet({ projectId: preferredProjectId(changeableProjects, storeActiveProjectId) });
  };

  // Launched from a repository (`/datasets?add=<id>`): open the sheet on it once the list knows
  // it, then drop the parameter so a reload does not reopen it. A link to a repository this list
  // does not hold (deleted, or in a project the user is not in) says so — it used to do nothing.
  useEffect(() => {
    if (!addParam || loading) return;
    const repository = repositories.find((r) => r.id === addParam);
    // A repository of a project the caller only reads has nothing to add to: the link says why in
    // place instead of opening a sheet whose every write would be refused.
    if (repository) {
      const { readOnlyReason } = permissionsOf(repository.projectId);
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (readOnlyReason) setAddRefused({ repository: repository.name, reason: readOnlyReason });
      else setAddSheet({ projectId: repository.projectId, repositoryId: repository.id });
    } else setRegisterNotice('repository-not-found');
    setAddParam('');
  }, [addParam, loading, repositories, setAddParam, permissionsOf]);

  /** The datasets the sheet started: follow their bootstrap jobs, and say so. */
  const handleDatasetsStarted = (created: DatasetCreated[]) => {
    for (const ds of created) {
      // Remember the bootstrap job before the list refreshes: it is what turns the new PENDING
      // row into a live one instead of one that never moves.
      if (ds.bootstrapJobId) {
        useJobsStore.getState().started(ds.bootstrapJobId);
        setBootstrapJobs((prev) => ({ ...prev, [ds.id]: ds.bootstrapJobId! }));
      }
    }
    // Announced by `http.ts`: the cached list is already re-reading (C7).
    showToast(created.length === 1
      ? `Dataset ${created[0].name} registered. Reading its columns…`
      : `${created.length} datasets registered. Reading their columns…`);
  };

  const handleEditClick = (e: React.MouseEvent, row: AggregatedDataset) => {
    e.stopPropagation();
    setEditingDataset(row);
  };

  const deleteDatasetDirect = async (e: React.MouseEvent, row: AggregatedDataset) => {
    e.stopPropagation();
    await confirmAndDeleteDataset(row);
  };

  /**
   * The dataset page's Delete (J2-F14): the same confirmation as the list's, and on success back to
   * the list — the page it was on no longer exists.
   */
  const deleteFromPage = async (row: AggregatedDataset) => {
    if (await confirmAndDeleteDataset(row)) closeDataset();
  };

  /**
   * Read the dataset's upstream again, as a job. The job is kept, not discarded (J2-F11): the
   * dataset stays READY and keeps serving its previous copy while the refresh runs, so nothing on
   * the row would change for minutes. Its card appears above the tabs, with stages, and re-reads
   * the row and the freshness when the job ends. Awaited until the job is in the store, where
   * `datasetBusyLabel` keeps every refresh button disabled ("Refreshing…") until it ends.
   */
  const startRefresh = async (refreshed: AggregatedDataset) => {
    const { jobId } = await api.refreshDataset(refreshed.projectId, refreshed.repositoryId, refreshed.id);
    await useJobsStore.getState().started(jobId, () => {
      void refreshDataset(refreshed);
      void loadRefreshPolicy(refreshed);
    });
    await loadRefreshPolicy(refreshed);
  };

  /** The page header's Refresh (J2-F14); a refusal is said, never swallowed. */
  const [headerRefreshing, setHeaderRefreshing] = useState(false);
  const refreshFromHeader = async (row: AggregatedDataset) => {
    setHeaderRefreshing(true);
    try {
      await startRefresh(row);
    } catch (err: unknown) {
      showToast(`Refresh of ${datasetShownName(row)} could not start: ${errorMessage(err, 'the request failed.')}`, 'error');
    } finally {
      setHeaderRefreshing(false);
    }
  };

  /** Ask, naming what the delete reaches, then delete. True when the dataset is gone. */
  const confirmAndDeleteDataset = async (row: AggregatedDataset): Promise<boolean> => {
    // J8-F14 / J2-F15: name what the delete does. detachDataset rejects the dataset's alignments
    // in EVERY project and flags those models for a rebuild; a live dataset's queries fail at once
    // (nothing is left to read), an upload's keep reading the active schema's snapshot until the
    // next promoted rebuild drops its classes. The lake copy is not deleted.
    const live = readsLive(repositories.find((r) => r.id === row.repositoryId), row);
    const ok = await confirm({
      title: `Delete dataset ${datasetShownName(row)}?`,
      confirmLabel: 'Delete dataset',
      testId: 'dataset-delete',
      // C4: the alignments, models and classes it reaches, named — and its name typed back when
      // it reaches any, or when the check cannot finish (J2-F15).
      // C1: also the products that read it — the same reading its "Used by" tab lists (J2-F14).
      impact: () => datasetsImpact([row.id], {
        projects,
        getModel: (id) => api.getModel(id),
        catalog: () => api.queryEngineCatalog(row.projectId),
        productReferences: () => api.listProductReferences(),
      }),
      escalateTo: row.name,
      consequences: [
        'Its registration and its source schema are removed.',
        'Every alignment that uses it is rejected, in every project, and those integration models need a full rebuild.',
        ...(live
          ? [
              'It is read live, so queries, products and constraints over the classes it feeds fail from now on.',
              'Its lake copy, if any, is kept.',
            ]
          : ['Its rows stay queryable until the next promoted rebuild, and its lake copy is not deleted.']),
      ],
    });
    if (!ok) {
      return false;
    }

    setDeletingDatasetId(row.id);
    try {
      // Announced by `http.ts`: the cached list re-reads itself (C7).
      await api.deleteDataset(row.projectId, row.repositoryId, row.id);
      showToast(`Dataset ${datasetShownName(row)} removed successfully.`);
      return true;
    } catch (err: unknown) {
      showToast(errorMessage(err, 'Failed to delete dataset.'), 'error');
      return false;
    } finally {
      setDeletingDatasetId(null);
    }
  };

  /**
   * Bootstrap the dataset (if not already done / forced) then load and display its source graph.
   * If the graph is already in Fuseki (tripleCount > 0) we skip bootstrapping.
   */
  const openLocalGraph = async (e: React.MouseEvent, row: AggregatedDataset) => {
    e.stopPropagation();
    if (!row.snapshotId) {
      showToast('Cannot bootstrap: dataset has no bound snapshot.', 'error');
      return;
    }

    setGraphDataset(row);
    setGraphData(null);
    setGraphSelectedNode(null);
    setGraphLoading(true);

    try {
      const existing = await api.fetchSourceGraph(row.id);

      if (existing.empty) {
        // Say which of the three it is — the question this used to ask back was the user's (J2-F5).
        const shown = resolveDatasetStatus(row.bootstrapStatus, datasetJob(row.id));
        showToast(
          shown.status === 'FAILED'
            ? `No source graph: the bootstrap failed${shown.reason ? ` — ${shown.reason}` : ''}.`
            : shown.status === 'PENDING'
              ? 'No source graph yet: the bootstrap is still running.'
              : 'No source graph for this dataset yet.',
          'error',
        );
        setGraphDataset(null);
        setGraphLoading(false);
        return;
      }

      setGraphData({ nodes: existing.nodes, edges: existing.edges, tripleCount: existing.tripleCount });
    } catch (err: unknown) {
      showToast(errorMessage(err, 'Failed to load source graph.'), 'error');
      setGraphDataset(null);
    } finally {
      setGraphLoading(false);
      setBootstrapLoading(null);
    }
  };

  /**
   * Re-bootstrap the open dataset — but check first what that would break.
   *
   * Re-bootstrapping used to clear the source graph unconditionally, so a renamed column took
   * every mapping that referenced it with no warning. Now the drift check runs first and only a
   * BREAKING verdict interrupts: warnings and additions apply straight through, because a dialog
   * that appears on every added column is one people learn to click past.
   *
   * A dataset with a new version held for review (J2-F23) always goes to the review instead: the
   * check reads the HELD version's bytes, so a clean verdict says nothing about the copy a plain
   * bootstrap would re-read — and re-reading that copy would leave the held version undecided.
   * The review's clean branch offers "Apply new version" and Discard, the decision actually
   * waiting (C3 review).
   */
  const reBootstrapGraph = async () => {
    if (!graphDataset?.snapshotId) return;
    const target = graphDataset;

    setDriftChecking(true);
    let report: DriftReport;
    try {
      report = await api.checkDatasetDrift(target.projectId, target.repositoryId, target.id);
    } catch (err: unknown) {
      // A drift check that cannot run is not permission to skip the gate: the whole point is to
      // stop writing blind, and proceeding here would be exactly that.
      showToast(errorMessage(err, 'Could not check for schema drift — nothing was changed.'), 'error');
      setDriftChecking(false);
      return;
    }
    setDriftChecking(false);

    if (hasHeldVersion(target) || decide(report).action === 'review') {
      // Pre-tick the renames: they are the repair the user almost always wants, and the panel
      // shows the column names so an unwanted one is one click to drop.
      setSelectedRenames(repairableRenames(report).map((r) => r.fromIri));
      setDriftReview({ dataset: target, report });
      setDatasets((prev) =>
        prev.map((d) => (d.id === target.id ? { ...d, bootstrapStatus: 'DRIFTED' } : d))
      );
      return;
    }
    await startBootstrapJob(target, false);
  };

  /**
   * A failed row's Retry (J2-F5): the failed job's own operation again (`retryFor` — a bootstrap,
   * or the refresh that re-reads an import's upstream), or, when that job is no longer in the
   * jobs list, a re-bootstrap of the snapshot the dataset has. Nothing is offered that cannot run.
   */
  const datasetRetry = (row: AggregatedDataset, job: Job | null) => {
    if (job && isFailure(job)) {
      const again = retryFor(job, api);
      if (again) return again;
    }
    if (row.snapshotId) {
      return { label: 'Retry bootstrap', run: () => api.bootstrapDataset(row.id) };
    }
    return null;
  };

  const runDatasetRetry = async (row: AggregatedDataset, retry: RetryAction) => {
    try {
      const { jobId } = await retry.run();
      useJobsStore.getState().started(jobId);
      showToast(`${retry.label} started for ${datasetShownName(row)}.`);
    } catch (err: unknown) {
      showToast(errorMessage(err, `Could not retry ${datasetShownName(row)}.`), 'error');
    }
  };

  /**
   * "Review changes" (J2-F16): read what re-reading the source would change and show the report,
   * whatever it says — a user who asked to review is owed the answer, including "nothing changed".
   * Works for a live dataset too (the drift probe reads a federated source through the same scan
   * queries use); the Network icon it used to require is only offered for snapshot datasets.
   * Exemplars: dbt Cloud and Fivetran surface schema changes as a reviewable list on the object,
   * not as a hover title on a badge.
   */
  const reviewDrift = async (target: AggregatedDataset) => {
    setDriftChecking(true);
    let report: DriftReport;
    try {
      report = await api.checkDatasetDrift(target.projectId, target.repositoryId, target.id);
    } catch (err: unknown) {
      showToast(errorMessage(err, 'Could not check the source for schema changes.'), 'error');
      return;
    } finally {
      setDriftChecking(false);
    }
    setSelectedRenames(repairableRenames(report).map((r) => r.fromIri));
    setDriftReview({ dataset: target, report });
    // A BREAKING report has already marked the dataset DRIFTED on the server; say so here too,
    // or "Keep current schema" leaves a row reading READY until the next reload.
    const status = statusAfterDriftCheck(target.bootstrapStatus, report);
    if (status !== target.bootstrapStatus) {
      setDatasets((prev) => prev.map((d) => (d.id === target.id ? { ...d, bootstrapStatus: status } : d)));
      setSelectedDataset((prev) => (prev && prev.id === target.id ? { ...prev, bootstrapStatus: status } : prev));
    }
  };

  /** Submit a job that rewrites the dataset's source graph, and follow it in the bootstrap overlay. */
  const startOverlayJob = async (
    target: AggregatedDataset, submit: () => Promise<{ jobId: string }>, failure: string,
  ) => {
    setBootstrapTarget(target);
    setBootstrapLoading(target.id);
    setGraphData(null);
    setGraphSelectedNode(null);
    try {
      const { jobId } = await submit();
      useJobsStore.getState().started(jobId);
      setBootstrapJobs((prev) => ({ ...prev, [target.id]: jobId }));
    } catch (err: unknown) {
      showToast(errorMessage(err, failure), 'error');
      setBootstrapLoading(null);
      setBootstrapTarget(null);
    }
  };

  /** Submit the bootstrap job itself. `force` applies a schema the drift gate withheld. */
  const startBootstrapJob = (target: AggregatedDataset, force: boolean) =>
    startOverlayJob(target, () => (force ? api.forceBootstrapDataset(target.id) : api.bootstrapDataset(target.id)),
      'Failed to re-bootstrap.');

  /**
   * Apply a new version held for review (J2-F23): attach it and bootstrap with the gate overridden,
   * as a job whose card the bootstrap overlay follows.
   */
  const startApplyVersionJob = (target: AggregatedDataset) =>
    startOverlayJob(target, () => api.applyPendingVersion(target.projectId, target.repositoryId, target.id),
      'Could not apply the new version.');

  /** Apply the withheld schema as-is, leaving the affected mappings dangling for now. */
  const applyDriftAnyway = async () => {
    if (!driftReview) return;
    const target = driftReview.dataset;
    setDriftReview(null);
    // A held new version is what was reviewed: applying means attaching THAT version (J2-F23).
    if (target.pendingVersion) await startApplyVersionJob(target);
    else await startBootstrapJob(target, true);
  };

  /**
   * Discard a held new version: the dataset keeps the version it serves (J2-F23).
   *
   * Asked first, naming the file and what is lost (J8-F14's one ConfirmDialog): the server deletes
   * the held row, so nothing in Aran can reach that upload again — applying it later means finding
   * and uploading the file again. Cancel takes the initial focus. Exemplar: Dataiku's and dbt
   * Cloud's discard confirmations, which name the thing discarded and say it cannot be undone.
   */
  const discardPendingVersion = async () => {
    if (!driftReview) return;
    const target = driftReview.dataset;
    const held = target.pendingVersion;
    const file = held?.filename ?? null;
    const ok = await confirm({
      title: file ? `Discard ${file}?` : 'Discard the new version?',
      body: held
        ? `The new version of ${datasetShownName(target)}${file ? ` (${file})` : ''}, uploaded ${formatDateTime(held.uploadedAt)}, is held for review.`
        : undefined,
      confirmLabel: 'Discard new version',
      testId: 'drift-discard',
      consequences: [
        `${datasetShownName(target)} keeps serving its current version; its schema, alignments and queries do not change.`,
        `The held version is forgotten: to apply ${file ?? 'this file'} later you will have to upload it again.`,
        'Its uploaded bytes are not deleted from the lake.',
      ],
    });
    if (!ok) return;
    setDriftBusy(true);
    try {
      await api.discardPendingVersion(target.projectId, target.repositoryId, target.id);
      showToast(`Discarded the new version of ${datasetShownName(target)}; it keeps the version it serves.`);
      setDriftReview(null);
      void refreshDataset(target);
    } catch (err: unknown) {
      showToast(errorMessage(err, 'Could not discard the new version.'), 'error');
    } finally {
      setDriftBusy(false);
    }
  };

  /**
   * Repoint the confirmed renames, then apply.
   *
   * Order matters: repairing first means that by the time the new graph lands, the mappings
   * already name the columns it contains. Applying first would leave a window in which the
   * active schema references columns the source no longer has.
   */
  const repairDriftAndApply = async () => {
    if (!driftReview) return;
    const target = driftReview.dataset;
    const renames = repairableRenames(driftReview.report)
      .filter((r) => selectedRenames.includes(r.fromIri))
      .map((r) => ({ fromIri: r.fromIri, toIri: r.toIri }));
    if (renames.length === 0) return;

    setDriftBusy(true);
    try {
      const result = await api.repairDatasetDrift(
        target.projectId, target.repositoryId, target.id, renames,
      );
      showToast(`Repointed ${result.rewritten} alignment${result.rewritten === 1 ? '' : 's'}.`);
    } catch (err: unknown) {
      // Nothing is applied when the repair fails — the old graph is still live and still correct.
      showToast(errorMessage(err, 'Repair failed — the schema was left unchanged.'), 'error');
      setDriftBusy(false);
      return;
    }
    setDriftBusy(false);
    setDriftReview(null);
    if (target.pendingVersion) await startApplyVersionJob(target);
    else await startBootstrapJob(target, true);
  };

  /** The re-bootstrap job finished: refresh the row, then the graph it just rewrote. */
  const handleBootstrapJobDone = async (target: AggregatedDataset, job: Job) => {
    setBootstrapLoading(null);
    setBootstrapTarget(null);
    await refreshDataset(target);

    if (job.status !== 'SUCCEEDED') {
      showToast(job.errorMessage ?? 'Re-bootstrap failed.', 'error');
      return;
    }

    // The job succeeded but the operator withheld the schema. This is reachable without going
    // through the review panel — a bootstrap started elsewhere (a fresh upload, an API call) hits
    // the same gate — so the outcome has to be legible here too, not only where we prompted.
    if (job.result?.applied === 'false') {
      showToast(job.result.driftSummary ?? 'Schema drift: the new schema was not applied.', 'error');
      return;
    }

    if (selectedDataset?.id === target.id) void loadSourceSchema(target);
    try {
      const updated = await api.fetchSourceGraph(target.id);
      setGraphData({ nodes: updated.nodes, edges: updated.edges, tripleCount: updated.tripleCount });
      showToast(`${datasetShownName(target)}'s new schema is applied. Queries read it after the next rebuild and promote.`);
    } catch (err: unknown) {
      showToast(errorMessage(err, 'Failed to load the rebuilt source graph.'), 'error');
    }
  };

  // Unified Detail Panel Handlers.
  // `selectDataset` seeds the detail state; `openDataset` additionally puts the dataset
  // in the URL — the detail is a routed page (/datasets/:datasetId), so it can be
  // linked, refreshed and opened in a second tab. The URL→state effect below calls
  // selectDataset directly so a deep link doesn't re-navigate.
  const selectDataset = (row: AggregatedDataset, tab: typeof activeDetailTab = 'metadata') => {
    setSelectedDataset(row);
    // Fetched from the event that opens the panel rather than from an effect watching
    // selectedDataset: opening is the thing that needs the policy, and an effect would be a
    // second, indirect statement of the same trigger (react.dev/learn/you-might-not-need-an-effect).
    // Nothing is cleared here — the answer carries its dataset id, so the panel simply shows no
    // freshness block until the one for THIS dataset arrives.
    void loadRefreshPolicy(row);
    setActiveDetailTab(tab);
    // One view serves /datasets/A → /datasets/B: a preview still out for A is dropped when it
    // answers, and B's own is not held back by A's loading flag (review 3 of C1).
    previewRunRef.current += 1;
    setDetailPreviewData(null);
    setDetailPreviewError(null);
    setDetailPreviewLoading(false);

    void loadSourceSchema(row);
    void loadProfiles(row, true);
  };

  // The URL is the ONLY writer of which dataset is open. The event handlers below navigate
  // and stash the requested tab; the URL→state effect performs the selection when the route
  // commits. The previous shape — handlers eagerly calling selectDataset/setSelectedDataset(null)
  // AND navigating, with the effect also writing selection — was two writers racing: React
  // Router processes navigate() asynchronously, so for a render or more the effect saw the OLD
  // route with the NEW selection and "corrected" it (a just-opened detail flash-closed via the
  // !routeDatasetId branch; a just-closed one flash-reopened). Under load the e2e suite caught
  // both directions as a visible dataset-detail with no name, or a detail that reopened after
  // close (v32/v34 hangs, 2026-08-27).
  const pendingDetailTab = React.useRef<typeof activeDetailTab | null>(null);

  const openDataset = (row: AggregatedDataset, tab: typeof activeDetailTab = 'metadata') => {
    pendingDetailTab.current = tab;
    if (routeDatasetId !== row.id) {
      navigate(datasetPath(row.id, tab === 'metadata' ? undefined : tab));
    } else {
      // Already on the route (e.g. a second action button on the open row): the effect will
      // not re-fire, so apply the tab directly.
      selectTab(tab);
      pendingDetailTab.current = null;
    }
  };

  /**
   * Close by navigating only — the URL is the source of truth for which dataset is open, and the
   * URL→state effect above clears the selection when `routeDatasetId` goes away.
   *
   * **V49b: clearing the state here as well made the panel flicker back open.** `navigate` does not
   * land in the same commit as a `setState`, so for one render the state said "nothing selected"
   * while the URL still said `/datasets/:id` — and that effect, whose whole job is to re-derive the
   * selection from the URL, dutifully re-opened the panel. It then closed again when the navigation
   * landed. Watched in a Playwright trace: `close()` asserted the panel gone, `open()` found it
   * visible ~100 ms later and therefore skipped its own row click, and the click that followed
   * waited ten minutes for a tab on a panel that had gone for good.
   */
  const closeDataset = () => {
    navigate(`/datasets${listSearchRef.current}`);
  };

  /** A detail tab, mirrored into the address (`?tab=`), so a reload or a link opens the same tab. */
  const selectTab = (tab: typeof activeDetailTab) => {
    setActiveDetailTab(tab);
    setTabParam(tab === 'metadata' ? '' : tab);
  };

  // URL → state: a deep link, browser back/forward, or a handler's navigate() above drives the
  // detail. Runs after the aggregate fetch so a refresh on /datasets/:id can actually find its row.
  useEffect(() => {
    if (!routeDatasetId) {
      // Back to the list (browser back included): drop the selection.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSelectedDataset((prev) => (prev ? null : prev));
      return;
    }
    if (selectedDataset?.id === routeDatasetId) return;
    const row = datasets.find((d) => d.id === routeDatasetId);
    if (row) {
      selectDataset(row, pendingDetailTab.current ?? detailTabOf(tabParam));
      pendingDetailTab.current = null;
    }
    // selectDataset is a plain function re-created every render; keying on it would
    // re-run this on every render. The three real inputs are listed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeDatasetId, datasets, selectedDataset?.id]);

  // The open dataset's name for the crumbs and the tab title (J8-F16) — never its id.
  usePageObject(routeDatasetId && selectedDataset ? datasetShownName(selectedDataset) : null);

  // "Not found" is a claim about the whole list, so it is made only when the list loaded; with
  // the read failed, the dataset may be in it (J8-F2).
  const listComplete = !loading && !error;
  const registerBlockedReason = loading
    ? 'Loading your projects and repositories…'
    : error ? 'Unavailable until your datasets load' : null;
  // Someone who may change none of their projects has nowhere to register into. The reason is
  // said once, in the note that names the project, and the button points at it.
  const readOnlyProjectId = !registerBlockedReason && projects.length > 0 && changeableProjects.length === 0
    ? preferredProjectId(projects, storeActiveProjectId) : null;
  // Not while the list re-reads under a cached answer: a dataset registered since that answer is
  // in the one on its way, and "not found" or "couldn't load" said meanwhile would be false (C7).
  const routeDatasetAbsent = !!routeDatasetId && !loading && !refreshing && !datasets.some((d) => d.id === routeDatasetId);
  const routeDatasetMissing = routeDatasetAbsent && listComplete;
  const routeDatasetUnknown = routeDatasetAbsent && !listComplete;
  // Meanwhile the page says what it is doing: the list is hidden under a detail route, so a deep
  // link the first load or a re-read has not answered yet was a blank body (review of C7).
  const routeDatasetSeeking = !!routeDatasetId && (loading || refreshing) && !datasets.some((d) => d.id === routeDatasetId);

  const handleRowClick = (row: AggregatedDataset) => openDataset(row, 'metadata');

  const loadDetailPreview = async (dataset: AggregatedDataset, force = false) => {
    if (!force && (detailPreviewData || detailPreviewLoading)) return;
    const run = ++previewRunRef.current;
    setDetailPreviewLoading(true);
    setDetailPreviewError(null);
    try {
      const res = await api.previewDatasetById(dataset.projectId, dataset.repositoryId, dataset.id);
      if (run !== previewRunRef.current) return;
      setDetailPreviewData(res);
    } catch (err: unknown) {
      if (run !== previewRunRef.current) return;
      // A failed preview shows the source's own message. It never falls back to rows.
      setDetailPreviewData(null);
      setDetailPreviewError(errorMessage(err, 'Failed to retrieve preview.'));
    } finally {
      if (run === previewRunRef.current) setDetailPreviewLoading(false);
    }
  };

  /**
   * Profile the dataset's snapshot, then re-read what was stored. The tab shows the persisted
   * profile, never the run's raw payload: the payload of a partly failed run is what crashed the
   * page (J3-F9), and it is not what the planner and discovery read anyway.
   */
  const runDetailProfiling = async (dataset: AggregatedDataset) => {
    const id = dataset.id;
    setProfilingRuns((prev) => ({ ...prev, [id]: true }));
    setProfileRunErrors((prev) => without(prev, id));
    try {
      const res = await api.runOperatorJob('profiling', profilingRequest(dataset), {
        // The job's own card replaces the tab's scripted narration, and the job stays findable
        // after a navigation (J3-F7).
        onSubmitted: (jobId) => useJobsStore.getState().started(jobId),
      });
      if (res.success) {
        const errors = runErrorsOf(res.data?.profile);
        setProfileRunErrors((prev) => ({ ...prev, [id]: errors }));
        const failed = Object.keys(errors).length;
        // Named, because the user may be looking at another dataset by now.
        showToast(failed === 0
          ? `Profiled ${datasetShownName(dataset)}.`
          : `Profiled ${datasetShownName(dataset)}; ${failed} column${failed === 1 ? '' : 's'} could not be profiled.`,
          failed === 0 ? 'success' : 'error');
      } else {
        showToast(`Profiling ${datasetShownName(dataset)} failed: ${res.errorMessage || 'no reason was reported.'}`, 'error');
      }
    } catch (err: unknown) {
      showToast(`Profiling ${datasetShownName(dataset)} failed: ${errorMessage(err, 'the request failed.')}`, 'error');
    } finally {
      setProfilingRuns((prev) => without(prev, id));
      void loadProfiles(dataset, false);
    }
  };

  useEffect(() => {
    if (selectedDataset && activeDetailTab === 'preview') {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      loadDetailPreview(selectedDataset);
    }
    // loadDetailPreview is a plain function re-created every render, not memoized —
    // depending on it would re-run this on every render regardless of tab/dataset.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDataset, activeDetailTab]);

  // Save the edited wrapper onto the selected class's model_source row; compile writes it back
  // over the class's nx:wrapperSql, which is what the query engine executes (M6).
  // Two wrapper fields now, since Dataset.wrapper was dropped.
  // In-flight, timeout and re-read handling live in the session (modelSession.ts: saveWrapper).
  const handleSaveWrapper = () => void session.getState().saveWrapper();

  // Enrol the dataset in the project's model — seeds one editable wrapper per source class.
  const handleEnrollDataset = () => void session.getState().enrol();

  /**
   * Validate (J4-F13): Save's own checks, run dry on the server, beside the wrapper's rows. Both
   * answers stay pinned to the text they ran on — a refusal no longer fades with a toast — and a
   * dataset read live, with no copy to preview, is only checked (against its source, as Save is).
   *
   * Each answer lands as soon as it arrives (review of C1): the preview is a LIMIT read and answers
   * in a moment, while the check runs verify-wrapper — a COUNT(*) and a row hash over the whole
   * copy, or the whole source table — so waiting for both held the rows back as long as a full
   * verify. The check says it is still running, beside the rows, until it answers. The button
   * stays busy until both have, so a second click never starts a second verify.
   */
  const handlePreviewWrapper = async () => {
    const ds = selectedDataset;
    const classIri = selectedWrapperClass;
    const selection = wrapperSeedSelection(ds?.id, classIri);
    if (!ds || classIri === null || selection === null) return;
    const run = ++validateRunRef.current;
    setPreviewingSelection(selection);
    const sql = wrapperText;
    const hasCopy = Boolean(ds.snapshotId);
    setWrapperPreview({
      selection,
      sql,
      data: null,
      validation: {
        check: null, checkError: null, previewError: null,
        checking: true, previewing: hasCopy, checkReads: hasCopy ? 'copy' : 'source',
      },
    });
    const land = (update: (current: WrapperPreviewState) => WrapperPreviewState) => {
      if (validateRunRef.current !== run) return;
      setWrapperPreview((current) =>
        current !== null && current.selection === selection && current.sql === sql ? update(current) : current);
    };
    const checked = api.checkModelWrapper(ds.projectId, ds.id, classIri, sql).then(
      (check) => land((c) => ({ ...c, validation: { ...c.validation, check, checking: false } })),
      (err: unknown) => land((c) => ({
        ...c, validation: { ...c.validation, checkError: errorMessage(err, 'the check did not answer'), checking: false },
      })),
    );
    const previewed = hasCopy
      ? api.previewWrapper(ds.projectId, ds.repositoryId, ds.id, sql).then(
        (data) => land((c) => ({ ...c, data, validation: { ...c.validation, previewing: false } })),
        (err: unknown) => land((c) => ({
          ...c, validation: { ...c.validation, previewError: errorMessage(err, 'Failed to preview wrapper.'), previewing: false },
        })),
      )
      : Promise.resolve();
    await Promise.allSettled([checked, previewed]);
    if (validateRunRef.current === run) {
      setPreviewingSelection((current) => (current === selection ? null : current));
    }
  };

  /** The dataset a running bootstrap job belongs to, wherever it was started from (J2-F16). */
  const overlayTarget = bootstrapTarget ?? graphDataset;
  // What the wrapper editor is editing: the dataset the route has open and its selected class.
  // Every keyed piece of wrapper state is read through it.
  const wrapperSelection = wrapperSeedSelection(selectedDataset?.id, selectedWrapperClass);

  /** One tab of the open dataset's page: the panels the detail always had, by id. */
  const renderDetailTab = (selectedDataset: AggregatedDataset, tab: DetailTab) => (
    <>
        {tab === 'metadata' && (
          <DatasetOverviewTab
            dataset={selectedDataset}
            schema={sourceSchema}
            onRetrySchema={() => void loadSourceSchema(selectedDataset)}
            refreshPolicy={refreshPolicyState?.policy ?? null}
            // Withheld until the answer for THIS dataset has arrived, so the panel never
            // shows another dataset's policy or claims "no upstream" while still loading.
            refreshReady={refreshPolicyState?.datasetId === selectedDataset.id}
            refreshBusyLabel={datasetBusyLabel(selectedDatasetJob)}
            onRefreshNow={() => startRefresh(selectedDataset)}
            onSetRefreshPolicy={async (policy, intervalSeconds) => {
              const row = selectedDataset;
              const seq = ++refreshPolicySeqRef.current;
              const saved = await api.setRefreshPolicy(row.projectId, row.repositoryId, row.id, policy, intervalSeconds);
              if (seq !== refreshPolicySeqRef.current) {
                // A read was issued while this write was in flight — a settling job re-reads the
                // policy (J2-F11) — and the sequence calls it newer, but it may have reached the
                // server BEFORE the write and carry the old policy, which would then stand over the
                // schedule just saved (a6-refresh on Tier D's gate: "on request only" after
                // "every hour" was saved, no next run). A fresh read, newest of all, settles it from
                // the server — unless another dataset has been opened since, whose own read owns
                // the state now.
                if (selectedDatasetIdRef.current === row.id) void loadRefreshPolicy(row);
                return;
              }
              setRefreshPolicyState({ datasetId: row.id, policy: saved });
            }}
          />
        )}

        {tab === 'preview' && (
          <DatasetPreviewTab
            datasetName={selectedDataset.name}
            loading={detailPreviewLoading}
            data={detailPreviewData}
            error={detailPreviewError}
            onRetry={() => loadDetailPreview(selectedDataset, true)}
          />
        )}

        {tab === 'profile' && (
          <DatasetProfileTab
            readOnlyReason={permissionsOf(selectedDataset.projectId).readOnlyReason}
            // Keyed by dataset: the tab's own selection (which generation, which column)
            // belongs to one dataset and must not carry over to the next (J3-F8).
            key={selectedDataset.id}
            datasetId={selectedDataset.id}
            load={profileLoad}
            running={!!profilingRuns[selectedDataset.id] || (!!profileJob && isLive(profileJob))}
            runErrors={profileRunErrors[selectedDataset.id] ?? null}
            hasSnapshot={!!selectedDataset.snapshotId}
            readsLive={readsLive(repositories.find((r) => r.id === selectedDataset.repositoryId), selectedDataset)}
            onRunProfiling={() => void runDetailProfiling(selectedDataset)}
            onRetry={() => void loadProfiles(selectedDataset, true)}
            profilingSkipped={skippedProfiling}
            activity={profileJob && (
              <JobCard
                jobId={profileJob.id}
                onRetried={() => undefined}
                retryReadOnly={readOnlyProps(permissionsOf(selectedDataset.projectId).readOnlyReason, DATASET_READ_ONLY_NOTE)}
                onDismiss={() => useJobsStore.getState().dismiss(profileJob.id)}
              />
            )}
          />
        )}

        {tab === 'constraints' && (
          <DatasetConstraintsTab
            readOnlyReason={permissionsOf(selectedDataset.projectId).readOnlyReason}
            modelLoading={modelLoading}
            modelError={modelError ?? catalogError}
            onRetryModel={() => void session.getState().reload()}
            datasetClasses={datasetClasses}
            selectedConstraintClass={selectedConstraintClass}
            setSelectedConstraintClass={(iri) => session.getState().selectConstraintClass(iri)}
            modelConstraints={modelConstraints}
            orphanedConstraints={orphanedConstraints}
            {...constraints}
          />
        )}

        {tab === 'wrapper' && (
          <DatasetWrapperTab
            readOnlyReason={permissionsOf(selectedDataset.projectId).readOnlyReason}
            modelLoading={modelLoading}
            modelError={modelError}
            onRetryModel={() => void session.getState().reload()}
            modelSources={modelSources}
            onEnrollDataset={handleEnrollDataset}
            enrolling={selectedDataset.id in enrollingDatasets}
            enrolCheck={enrolChecks[selectedDataset.id] ?? null}
            checkingEnrol={selectedDataset.id in checkingEnrols}
            onCheckEnrol={() => void session.getState().recheckEnrol()}
            savingWrapper={wrapperSelection !== null && wrapperSelection in savingWrappers}
            projectId={selectedDataset.projectId}
            saveCheck={wrapperSelection === null ? null : (saveChecks[wrapperSelection]?.check ?? null)}
            checkingSave={wrapperSelection !== null && wrapperSelection in checkingSaves}
            onCheckSave={() => void session.getState().recheckWrapperSave()}
            selectedWrapperClass={selectedWrapperClass}
            setSelectedWrapperClass={(iri) => session.getState().selectWrapperClass(iri)}
            wrapperText={wrapperText}
            // Keyed off the dataset the ROUTE has open, not the session's: for the one render
            // between a route change and the effect that opens it, the editor stays read-only.
            wrapperSeeded={seededSelection !== null && seededSelection === wrapperSelection}
            setWrapperText={(sql) => session.getState().setWrapperText(sql)}
            wrapperPreviewLoading={wrapperSelection !== null && previewingSelection === wrapperSelection}
            wrapperPreviewData={wrapperPreview !== null && wrapperPreview.selection === wrapperSelection && wrapperPreview.sql === wrapperText ? wrapperPreview.data : null}
            wrapperValidation={wrapperPreview !== null && wrapperPreview.selection === wrapperSelection && wrapperPreview.sql === wrapperText ? wrapperPreview.validation : null}
            saveRefusal={wrapperSelection !== null && saveRefusals[wrapperSelection]?.sql === wrapperText ? saveRefusals[wrapperSelection].message : null}
            previewUnavailable={selectedDataset.snapshotId ? null
              : 'This dataset is read live and has no copy in the lake to preview. Validate checks the wrapper against the source itself, as Save does — it reads the whole source table, so on a large table it takes as long as a full scan.'}
            onPreviewWrapper={handlePreviewWrapper}
            onSaveWrapper={handleSaveWrapper}
            enforcedConstraintClasses={datasetClasses
              .filter(c => c.enforcedConstraintCount > 0)
              .map(c => c.name)}
          />
        )}

        {tab === 'used-by' && (
          <DatasetUsedByTab
            load={usageQuery.data ? { status: 'ready', usage: usageQuery.data } : { status: 'loading' }}
            onRetry={() => void usageQuery.refetch()}
          />
        )}

        {tab === 'history' && (
          <DatasetHistoryTab
            jobs={jobList
              .filter((j) => isDatasetJob(j, selectedDataset.id) || isProfilingJob(j, selectedDataset.id))
              .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))}
            jobsRead={jobsRead}
            refreshPolicy={refreshPolicyState?.datasetId === selectedDataset.id ? refreshPolicyState.policy : null}
          />
        )}
    </>
  );

  /** The dataset page's tabs, in the object-page anatomy's order (lib/objectAnatomy.ts). */
  const datasetTabs = (ds: AggregatedDataset): ObjectTab[] =>
    DETAIL_TAB_META.map((t) => ({ ...t, render: () => renderDetailTab(ds, t.id) }));

  return (
    <div className="flex-grow flex flex-col p-4 sm:p-6 gap-6 min-h-0 relative">
      {/* Toast popup */}
      <Toast toast={toast} onDismiss={dismissToast} testId="datasets-toast" />

      {/* List (toolbar + grid) — hidden while a dataset detail route is open: the
          detail is a page now, not an overlay on top of the list. Names are selectable text
          (J2-F28 — the page was select-none). */}
      {!routeDatasetId && (<>
      {/* Toolbar */}
      <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-4 shrink-0">
        <ListSearchBox
          label="Search datasets"
          testId="datasets-search"
          placeholder="Search datasets..."
          value={search}
          onChange={setSearch}
          shown={filteredDatasets.length}
          total={datasets.length}
        />

        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10.5px]">
          <ProjectScopeFilter noun="datasets" testIdPrefix="datasets" />
          <KindFilter value={filterType} onChange={setFilterType} noun="datasets" testIdPrefix="datasets" />

          {/* Why Register is disabled, tied to the button and announced when it changes. */}
          <BlockedReason id="datasets-register-reason" reason={registerBlockedReason} />
          <button
            type="button"
            id="tour-datasets-new"
            data-testid="datasets-register-button"
            onClick={handleRegisterClick}
            disabled={registerBlockedReason !== null || readOnlyProjectId !== null}
            aria-describedby={registerBlockedReason ? 'datasets-register-reason'
              : readOnlyProjectId ? readOnlyNoteId('datasets', readOnlyProjectId) : undefined}
            className="ml-1 inline-flex items-center gap-1.5 h-8 px-4 rounded-md bg-primary font-semibold text-primary-foreground hover:bg-primary/90 transition-colors text-[12.5px] disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {loading ? <Loader2 size={12} className="animate-spin" aria-hidden="true" /> : <Plus size={12} aria-hidden="true" />}
            <span>Add datasets</span>
          </button>
        </div>
      </div>

      <ReadOnlyProjectsNote idPrefix="datasets" projectIds={datasets.map((d) => d.projectId).concat(readOnlyProjectId ?? [])} className="shrink-0" />

      {registerNotice === 'no-project' && projects.length === 0 && (
        <div role="status" data-testid="datasets-no-project" className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-muted/20 px-4 py-2.5 text-xs shrink-0">
          <span className="text-foreground">A dataset lives in a repository inside a project, and you have no project yet.</span>
          <Link to="/projects" state={{ create: true }} className="font-semibold text-primary underline underline-offset-2">
            Create a project
          </Link>
        </div>
      )}

      {registerNotice === 'repository-not-found' && (
        <div role="status" data-testid="datasets-add-repository-missing" className="flex flex-wrap items-center gap-3 rounded-md border border-warning/40 bg-warning/10 px-4 py-2.5 text-xs shrink-0">
          <span className="text-foreground">
            The repository this link adds datasets to was not found
            {error ? ' among the repositories that could be read' : ''} — it may
            have been deleted, or it is in a project you are not a member of.
          </span>
          <button type="button" onClick={handleRegisterClick} disabled={registerBlockedReason !== null || readOnlyProjectId !== null}
            className="font-semibold text-primary underline underline-offset-2 disabled:opacity-50">
            Choose a repository
          </button>
          <button type="button" onClick={() => setRegisterNotice(null)} aria-label="Dismiss this notice"
            className="ml-auto text-muted-foreground hover:text-foreground">
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}

      {addRefused && (
        <div role="status" data-testid="datasets-add-read-only" className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-muted/20 px-4 py-2.5 text-xs shrink-0">
          <span className="text-foreground">
            Datasets cannot be added to {addRefused.repository} here. {addRefused.reason}
          </span>
          <button type="button" onClick={() => setAddRefused(null)} aria-label="Dismiss this notice"
            className="ml-auto text-muted-foreground hover:text-foreground">
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Grid Content */}
      <div id="tour-datasets-list" className="flex-grow overflow-y-auto">
        <DataTable
          command="Datasets"
          info={CONCEPTS.bootstrapping}
          columns={columns}
          rows={filteredDatasets}
          onRowClick={handleRowClick}
          getRowTestId={(row) => `datasets-row-${row.name}`}
          sort={sort}
          onSortChange={(next) => setSortParam(formatSort(next) ?? '')}
          emptyMessage={
            <ListEmptyBody
              claim={emptyListClaim({ loading, error, loaded: datasets.length })}
              noun="datasets"
              loadingLabel="Aggregating schemas..."
              errorTitle="Couldn't load your datasets"
              error={error}
              onRetry={retryList}
              errorTestId="datasets-load-error"
            >
              <ListOnboarding
                icon={Table}
                title="No datasets found"
                body="Add datasets from your connected repositories to preview data, profile columns, and discover constraints."
                actionLabel="Add datasets"
                onAction={handleRegisterClick}
              />
            </ListEmptyBody>
          }
          renderCell={{
            // One line, cut with an ellipsis and the whole text on hover: a description is the one
            // free-text column and used to set the table's width (D1).
            description: (row) => (
              <span className="block max-w-[22rem] truncate" title={row.description || undefined}>
                {row.description || '—'}
              </span>
            ),
            name: (row) => {
              const rowJob = datasetJob(row.id);
              return (
                <DatasetNameCell
                  row={row}
                  job={rowJob}
                  retry={datasetRetry(row, rowJob)}
                  onRetry={(retry) => void runDatasetRetry(row, retry)}
                  retryReadOnly={rowReadOnly(row.projectId)}
                  reviewing={driftChecking}
                  onReviewDrift={() => void reviewDrift(row)}
                />
              );
            },
            repoType: (row) => <OChip label={REPOSITORY_KIND_SHORT[row.repoType]} type="class" />,
            accessMode: (row) => <AccessBadge mode={row.accessMode} testId={`datasets-access-${row.name}`} />,
            freshness: (row) => <DatasetFreshnessCell row={row} />,
            projectName: (row) => (
              <span className="font-mono text-xs text-foreground/90 flex items-center gap-1.5 max-w-[120px] truncate">
                <span
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{ backgroundColor: row.projectColor }}
                />
                {row.projectName}
              </span>
            ),
            actions: (row) => (
              <div className="flex justify-end gap-1">
                <button
                  type="button"
                  title="Preview data"
                  aria-label={`Preview the data of ${datasetShownName(row)}`}
                  onClick={(e) => { e.stopPropagation(); openDataset(row, 'preview'); }}
                  className="w-[26px] h-[26px] rounded-md border border-border/80 bg-muted/10 text-primary hover:bg-primary/10 transition-colors flex items-center justify-center"
                >
                  <Eye size={12} />
                </button>
                {row.snapshotId && (
                  <>
                    <button
                      type="button"
                      data-testid={`datasets-graph-${row.name}`}
                      aria-label={`Local graph of ${datasetShownName(row)}`}
                      title="Local Graph — view bootstrapped source schema"
                      disabled={bootstrapLoading === row.id || graphLoading}
                      onClick={(e) => openLocalGraph(e, row)}
                      className="w-[26px] h-[26px] rounded-md border border-primary/40 bg-primary/10 text-primary hover:bg-primary/20 transition-colors disabled:opacity-40 flex items-center justify-center"
                    >
                      {bootstrapLoading === row.id ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : (
                        <Network size={12} />
                      )}
                    </button>
                    {/* The list does not know whether a profile is stored (that is one read per row);
                        the tab does. This used to guess from Dataset.columns, a field never sent,
                        so it always offered "Run profiling" (J2-F13). */}
                    <button
                      type="button"
                      title="Open column profile"
                      aria-label={`Open the column profile of ${datasetShownName(row)}`}
                      onClick={(e) => { e.stopPropagation(); openDataset(row, 'profile'); }}
                      className="w-[26px] h-[26px] rounded-md border border-border/80 bg-muted/10 text-primary hover:bg-primary/10 transition-colors flex items-center justify-center"
                    >
                      <Sparkles size={12} />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  data-testid={`datasets-edit-${row.name}`}
                  aria-label={`Edit ${datasetShownName(row)}`}
                  title="Edit Metadata"
                  {...rowReadOnly(row.projectId)}
                  onClick={(e) => handleEditClick(e, row)}
                  className="w-[26px] h-[26px] rounded-md border border-border/80 bg-muted/10 text-muted-foreground hover:text-foreground transition-colors disabled:opacity-40 flex items-center justify-center"
                >
                  <Pencil size={12} />
                </button>
                <button
                  type="button"
                  title="Remove Dataset"
                  aria-label={`Remove dataset ${datasetShownName(row)}`}
                  data-testid={`datasets-delete-${row.name}`}
                  disabled={deletingDatasetId !== null}
                  {...rowReadOnly(row.projectId)}
                  onClick={(e) => deleteDatasetDirect(e, row)}
                  className="w-[26px] h-[26px] rounded-md border border-border/80 bg-muted/10 text-error hover:bg-error/10 transition-colors disabled:opacity-40 flex items-center justify-center"
                >
                  {deletingDatasetId === row.id ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <Trash2 size={12} />
                  )}
                </button>
              </div>
            ),
          }}
        />
      </div>
      </>)}

      {/* Deep link the list has not answered yet: neither "not found" nor a blank page. */}
      {routeDatasetSeeking && !selectedDataset && (
        <div
          role="status"
          data-testid="dataset-detail-seeking"
          className="flex items-center justify-center gap-2 py-16 font-mono text-xs text-muted-foreground"
        >
          <Loader2 size={14} className="animate-spin" aria-hidden="true" />
          Looking for this dataset…
        </div>
      )}

      {/* Deep link, but the list could not be read: the dataset may be in it. */}
      {routeDatasetUnknown && !selectedDataset && (
        <ErrorNotice
          testId="dataset-detail-load-error"
          title="Couldn't load this dataset"
          error={error}
          onRetry={retryList}
        >
          <button type="button" onClick={closeDataset} className="text-xs text-primary underline underline-offset-2">
            ← back to datasets
          </button>
        </ErrorNotice>
      )}

      {/* Deep link to a dataset this tenant doesn't have (or one just deleted). */}
      {routeDatasetMissing && !selectedDataset && (
        <div className="flex flex-col items-center justify-center gap-3 py-16 font-mono">
          <span className="text-sm text-foreground font-semibold">Dataset not found</span>
          <span className="text-xs text-muted-foreground">It may have been removed, or it is in a project you cannot open.</span>
          <button
            type="button"
            onClick={closeDataset}
            className="mt-2 rounded border border-border px-4 py-1.5 text-xs uppercase tracking-widest text-muted-foreground hover:text-foreground transition-colors"
          >
            ← back to datasets
          </button>
        </div>
      )}

      {/* The dataset's object page (UI Tier C1) — a routed page (/datasets/:datasetId), not a modal:
          linkable, refreshable, browser back works, and wrapper SQL gets real height (redesign
          brief, datasets HIGH #2). The header carries what can be done to the dataset — Refresh,
          Edit, Delete — which the page used not to offer at all (J2-F14). */}
      {selectedDataset && (
        <ObjectPage
          testId="dataset-detail"
          idPrefix="dataset"
          kind="Dataset"
          // The label over the identifier (C3, UI-OD8): DatasetTitle carries `dataset-detail-name`
          // on the identifier and `dataset-detail-label` on a label, so the page sets no name test id.
          name={<DatasetTitle dataset={selectedDataset} />}
          icon={<Table size={14} className="text-primary" aria-hidden="true" />}
          back={{ label: 'Datasets', onClick: closeDataset }}
          onClose={closeDataset}
          closeTestId="dataset-close"
          subtitle={
            <span data-testid="dataset-where">
              in{' '}
              <Link className="text-foreground hover:underline underline-offset-2" to={repositoryPath(selectedDataset.repositoryId)}>
                {selectedDataset.repoName}
              </Link>
              {' · project '}
              <Link className="text-foreground hover:underline underline-offset-2" to={projectPath(selectedDataset.projectId)}>
                {selectedDataset.projectName}
              </Link>
            </span>
          }
          status={
            <>
              <DatasetStatusChip resolved={resolveDatasetStatus(selectedDataset.bootstrapStatus, selectedDatasetJob)} />
              <AccessBadge mode={selectedDataset.accessMode} testId="dataset-header-access" />
            </>
          }
          actions={
            <>
              {/* An upload has no source to change, so its check could only answer "not changed";
                  it is offered once the policy read says there is an upstream, or a review waits. */}
              {(selectedDataset.bootstrapStatus === 'READY' || selectedDataset.bootstrapStatus === 'DRIFTED')
                && (awaitsReview(selectedDataset) || !(selectedDataset.accessMode !== 'LIVE'
                  && refreshPolicyState?.datasetId === selectedDataset.id && refreshPolicyState.policy === null)) && (
                <button
                  type="button"
                  data-testid="dataset-review-drift"
                  disabled={driftChecking}
                  onClick={() => void reviewDrift(selectedDataset)}
                  title="Read the source's schema now and show what it would change, before anything is applied"
                  className={`rounded border px-3 py-1 font-mono text-[10px] uppercase tracking-wider transition-colors disabled:opacity-50 ${
                    awaitsReview(selectedDataset)
                      ? 'border-warning/40 text-warning hover:bg-warning/10'
                      : 'border-border text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {driftChecking ? 'Checking the source…' : awaitsReview(selectedDataset) ? 'Review changes' : 'Check for schema changes'}
                </button>
              )}
              {/* Only a dataset with an upstream to read again has a refresh (its policy says so);
                  disabled with its reason while one of its jobs runs. */}
              {refreshPolicyState?.datasetId === selectedDataset.id && refreshPolicyState.policy && (
                <button
                  type="button"
                  data-testid="dataset-header-refresh"
                  disabled={datasetBusyLabel(selectedDatasetJob) !== null || headerRefreshing}
                  title={datasetBusyLabel(selectedDatasetJob) ?? 'Read the source again now; the dataset keeps serving its current copy meanwhile'}
                  {...readOnlyProps(permissionsOf(selectedDataset.projectId).readOnlyReason, DATASET_READ_ONLY_NOTE)}
                  onClick={() => void refreshFromHeader(selectedDataset)}
                  className="inline-flex items-center gap-1.5 rounded border border-border px-3 py-1 font-mono text-[10px] uppercase tracking-wider text-muted-foreground hover:text-foreground disabled:opacity-50"
                >
                  <RefreshCw size={11} aria-hidden="true" />
                  {datasetBusyLabel(selectedDatasetJob) ?? (headerRefreshing ? 'Starting…' : 'Refresh')}
                </button>
              )}
              <button
                type="button"
                data-testid="dataset-header-edit"
                {...readOnlyProps(permissionsOf(selectedDataset.projectId).readOnlyReason, DATASET_READ_ONLY_NOTE)}
                onClick={(e) => handleEditClick(e, selectedDataset)}
                className="inline-flex items-center gap-1.5 rounded border border-border px-3 py-1 font-mono text-[10px] uppercase tracking-wider text-muted-foreground hover:text-foreground disabled:opacity-50"
              >
                <Pencil size={11} aria-hidden="true" />
                Edit
              </button>
              <button
                type="button"
                data-testid="dataset-header-delete"
                disabled={deletingDatasetId !== null}
                {...readOnlyProps(permissionsOf(selectedDataset.projectId).readOnlyReason, DATASET_READ_ONLY_NOTE)}
                onClick={() => void deleteFromPage(selectedDataset)}
                className="inline-flex items-center gap-1.5 rounded border border-error/40 px-3 py-1 font-mono text-[10px] uppercase tracking-wider text-error hover:bg-error/10 disabled:opacity-50"
              >
                {deletingDatasetId === selectedDataset.id
                  ? <Loader2 size={11} className="animate-spin" aria-hidden="true" />
                  : <Trash2 size={11} aria-hidden="true" />}
                Delete…
              </button>
            </>
          }
          notice={<>
            <ReadOnlyNote id={DATASET_READ_ONLY_NOTE} reason={permissionsOf(selectedDataset.projectId).readOnlyReason} className="mx-5 mt-3" />
            {/* The dataset's latest bootstrap, import or refresh: running, or failed and not yet
                dismissed — the job, not a guess about it. Found in the jobs store by dataset id, so
                it is still here after a navigation or reload (J2-F5, J2-F11, J2-F24). */}
            {detailJob && (
              <div className="px-5 py-3 border-b border-border bg-muted/10 shrink-0" data-testid="dataset-job">
                <JobCard
                  jobId={detailJob.id}
                  onRetried={() => void refreshDataset(selectedDataset)}
                  retryReadOnly={readOnlyProps(permissionsOf(selectedDataset.projectId).readOnlyReason, DATASET_READ_ONLY_NOTE)}
                  onDismiss={() => useJobsStore.getState().dismiss(detailJob.id)}
                  onReview={() => void reviewDrift(selectedDataset)}
                />
              </div>
            )}
          </>}
          tabs={datasetTabs(selectedDataset)}
          activeTab={activeDetailTab}
          onSelectTab={(id) => selectTab(detailTabOf(id))}
        />
      )}

      {/* Add datasets (C3, J2-F8/J2-F9): one sheet, the project and repository chosen in place. */}
      {addSheet && (
        <RegisterDatasetDialog
          projects={changeableProjects}
          repositories={repositories}
          registeredIn={(repositoryId) => new Map(datasets
            .filter((d) => d.repositoryId === repositoryId)
            .map((d) => [d.name, d.id] as const))}
          initialProjectId={addSheet.projectId}
          initialRepositoryId={addSheet.repositoryId}
          onClose={() => setAddSheet(null)}
          onStarted={handleDatasetsStarted}
          onChooseProject={setStoreActiveProject}
        />
      )}

      {/* Label and description over the immutable identifier (UI-OD8). */}
      {editingDataset && (
        <EditDatasetDialog
          dataset={editingDataset}
          onClose={() => setEditingDataset(null)}
          onSaved={(updated) => {
            setEditingDataset(null);
            // Only what the edit changed: a single-dataset answer carries no list facts (its
            // held version and freshness are null there), and spreading it would wipe them.
            const edited = { displayLabel: updated.displayLabel ?? null, description: updated.description };
            setDatasets((prev) => prev.map((d) => (d.id === updated.id ? { ...d, ...edited } : d)));
            setSelectedDataset((prev) => (prev && prev.id === updated.id ? { ...prev, ...edited } : prev));
            showToast(`Dataset ${datasetShownName(updated)} updated.`);
          }}
        />
      )}

      {/* ─── Local Graph Modal ──────────────────────────────────────────────── */}
      {graphDataset && (
        <LocalGraphModal
          dataset={graphDataset}
          graphData={graphData}
          selectedNode={graphSelectedNode}
          onNodeSelect={setGraphSelectedNode}
          instanceRef={graphInstanceRef}
          graphLoading={graphLoading}
          bootstrapLoading={!!bootstrapLoading || driftChecking}
          onReBootstrap={reBootstrapGraph}
          readOnlyReason={permissionsOf(graphDataset.projectId).readOnlyReason}
          onClose={() => { setGraphDataset(null); setGraphData(null); graphInstanceRef.current?.destroy(); graphInstanceRef.current = null; }}
          isDark={isDark}
        />
      )}

      {/* The bootstrap overlay, then the drift review. After the graph in the DOM: every dialog
          shares one layer, so document order is what puts them on top of the graph a re-bootstrap
          starts from, and the review must close back onto it rather than onto the list. */}
      <DriftReviewDialogs
        overlay={bootstrapLoading && !graphData && overlayTarget
          ? { target: overlayTarget, jobId: bootstrapJobs[bootstrapLoading] }
          : null}
        onBootstrapDone={(target, job) => void handleBootstrapJobDone(target, job)}
        review={driftReview}
        isDark={isDark}
        selectedRenames={selectedRenames}
        onToggleRename={(fromIri) => setSelectedRenames((prev) =>
          prev.includes(fromIri) ? prev.filter((i) => i !== fromIri) : [...prev, fromIri])}
        onApplyAnyway={() => void applyDriftAnyway()}
        onRepairAndApply={() => void repairDriftAndApply()}
        onDiscardVersion={() => void discardPendingVersion()}
        onClose={() => setDriftReview(null)}
        busy={driftBusy}
        readOnlyReason={driftReview ? permissionsOf(driftReview.dataset.projectId).readOnlyReason : null}
      />

      {/* Last: every dialog shares one layer, so document order is what stacks them, and a
          confirmation is asked from inside another dialog (discarding a held version from the
          drift review) — it must sit above whatever asked it. */}
      {confirmDialog}
    </div>
  );
};
