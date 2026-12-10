import React, { useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import useProjectsStore, { preferredProjectId } from '@/stores/projectsStore';
import { ProjectScopeFilter } from '@/components/ProjectScopeFilter';
import { useProjectScope } from '@/hooks/useProjectScope';
import { api } from '@/services/api';
import { emptyListClaim } from '@/lib/listLoads';
import { useDatasets, useRepositoryList } from '@/hooks/queries';
import { queries } from '@/services/queries';
import { useQueryClient } from '@tanstack/react-query';
import { RepositoryPage } from './RepositoryPage';
import { ListEmptyBody } from '@/components/ListEmptyBody';
import { ListOnboarding } from '@/components/ListOnboarding';
import { ListSearchBox } from '@/components/ListSearchBox';
import { BlockedReason } from '@/components/BlockedReason';
import { DataTable, Column } from '@/components/DataTable';
import { CONCEPTS } from '@/lib/concepts';
import { RepositoryDetailPanel } from '@/components/RepositoryDetailPanel';
import { RegisterRepositoryDialog } from '@/components/RegisterRepositoryDialog';
import { OChip } from '@/components/OChip';
import { StatusDot } from '@/components/StatusDot';
import { Dialog } from '@/components/ui/Dialog';
import { Toast } from '@/components/ui/Toast';
import { useToast } from '@/hooks/useToast';
import { Plus, X, Pencil, Trash2, Activity, Loader2, Database } from 'lucide-react';
import type { DataRepository } from '@/services/types';
import { errorMessage } from '@/lib/errors';
import { REPOSITORIES_EMPTY_STATE } from '@/lib/repositoryKinds';
import {
  checkFromError,
  checkFromRepository,
  checkFromResult,
  connectionStatusView,
  type RowCheck,
} from '@/lib/connectionStatus';
import { useConfirm } from '@/components/ui/useConfirm';
import { repositoryImpact } from '@/lib/impact';
import { searchWith, useUrlChoice, useUrlState, useUrlText } from '@/hooks/useUrlState';
import { KindFilter } from '@/components/KindFilter';
import { KIND_FILTER_VALUES, REPOSITORY_KIND_SHORT } from '@/lib/repositoryKinds';
import { formatSort, parseSort } from '@/lib/tableSort';
import { useProjectPermissionsOf } from '@/hooks/useProjectPermissions';
import { ReadOnlyProjectsNote } from '@/components/ReadOnlyNote';
import { projectShownName, readOnlyNoteId, readOnlyProps } from '@/lib/projectAccess';
import { canReadLive } from '@/lib/enrolment';
import { repositoryPath } from '@/lib/objectPaths';
import { without } from '@/lib/records';

export const RepositoriesListView: React.FC = () => {
  // Selected field by field: `load()` fires several separate `set()` calls, and a
  // whole-store subscription re-renders this whole view on each one.
  const projects = useProjectsStore((s) => s.projects);
  const storeActiveProjectId = useProjectsStore((s) => s.activeProjectId);
  // The repository dialog while it is open: `existing` for an edit, absent for a new repository.
  const [repositoryForm, setRepositoryForm] = useState<{ existing?: DataRepository } | null>(null);

  // The list is server state in the query cache (UI Tier C7, D8), read once for every visible
  // project (J8-F2) and re-read underneath a return visit (J8-F18). `loading` is true until it
  // has answered: the Register button must not be live before the list it reads exists (F9,
  // J1-F16) — pressing it during the first load used to answer "Create a project first" to a
  // user with projects, and the e2e suite retried the click to cope. A failed load is rendered,
  // not discarded: it used to fall through to the "No connections found" onboarding screen,
  // telling a user with real repositories they had none (redesign brief, repositories HIGH #1;
  // J8-F2, §6.3 "reachability"). The workspace read answers whole or fails whole, so no project
  // is ever missing from a list that loaded.
  const {
    repositories, loading, error, datasetCounts, knownDatasetCounts, datasetCountsState, datasetCountsReadAt, retry: retryList,
  } = useRepositoryList();
  // The open repository's datasets, by name, for its sheet (C1, J2-F14) — the cached workspace read.
  const allDatasets = useDatasets().data;
  const { repositoryId } = useParams<{ repositoryId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [noProjectNotice, setNoProjectNotice] = useState(false);

  // Search, kind filter, order and the open repository live in the URL (C4, J8-P5): a reload or
  // a shared link shows the same list with the same repository open.
  const location = useLocation();
  const [search, setSearch] = useUrlText('q');
  const [filterType, setFilterType] = useUrlChoice('kind', KIND_FILTER_VALUES, 'all');
  const [sortParam, setSortParam] = useUrlState('sort');
  const [repoParam, setRepoParam] = useUrlState('repo');

  const selectedRepo = repositories.find((r) => r.id === repoParam) ?? null;
  const setSelectedRepo = (repo: DataRepository | null) => setRepoParam(repo?.id ?? '');
  const [isProjectSelectOpen, setIsProjectSelectOpen] = useState(false);
  const [activeProjectId, setActiveProjectId] = useState<string>('');

  const [testingRepoIds, setTestingRepoIds] = useState<ReadonlySet<string>>(new Set());
  const [deletingRepoId, setDeletingRepoId] = useState<string | null>(null);
  // J8-F8: a success hides itself; an error stays until dismissed or replaced (lib/toast.ts).
  const { toast, show: showToast, dismiss: dismissToast } = useToast();
  /**
   * Each repository's last connection test: the one recorded server-side (V46), replaced by any
   * test run on this page. Nothing is probed on load (UI audit J2-F19) — the old page-load probe
   * ran every tap's discovery and a JDBC connection per database for a glance at the list, and,
   * posting the GET body back, dialed the '********' mask as the password (J2-F1).
   */
  const [checkOverrides, setChecks] = useState<Record<string, RowCheck | null>>({});
  const checks = useMemo<Record<string, RowCheck | null>>(
    () => Object.fromEntries(repositories.map((r) => [
      r.id, r.id in checkOverrides ? checkOverrides[r.id] : checkFromRepository(r),
    ])),
    [repositories, checkOverrides],
  );
  const [confirm, confirmDialog] = useConfirm();
  // Rows belong to several projects; a row's test, edit and delete follow the caller's role in its
  // project, and only projects they may change are offered to register into.
  const permissionsOf = useProjectPermissionsOf();
  const rowReadOnly = (projectId: string) => readOnlyProps(permissionsOf(projectId).readOnlyReason, readOnlyNoteId('repos', projectId));
  const changeableProjects = projects.filter((p) => permissionsOf(p.id).canChange);

  /**
   * Test one stored repository with its stored credentials. Resolves with the row's new check;
   * a test that did not answer is "could not check", never a verdict about the source.
   */
  const testRepository = async (repo: DataRepository): Promise<RowCheck> => {
    setTestingRepoIds((prev) => new Set(prev).add(repo.id));
    let check: RowCheck;
    try {
      check = checkFromResult(await api.testStoredConnection(repo.projectId, repo.id));
    } catch (err: unknown) {
      check = checkFromError(err);
    }
    setChecks((prev) => ({ ...prev, [repo.id]: check }));
    setTestingRepoIds((prev) => {
      const next = new Set(prev);
      next.delete(repo.id);
      return next;
    });
    return check;
  };

  /** "Test all" — the explicit form of what page load used to do unasked. */
  const testAll = async () => {
    await Promise.all(
      repositories
        .filter((r) => connectionStatusView(r.type, null, false).testable && permissionsOf(r.projectId).canChange)
        .map((r) => testRepository(r)),
    );
  };


  const projectScope = useProjectScope();
  const filteredRepos = useMemo(() => {
    return repositories.filter((r) => {
      const matchesSearch =
        r.name.toLowerCase().includes(search.toLowerCase()) ||
        r.description.toLowerCase().includes(search.toLowerCase());

      const matchesType = filterType === 'all' || r.type === filterType;

      const matchesProject = projectScope.projectId === null || r.projectId === projectScope.projectId;

      return matchesSearch && matchesType && matchesProject;
    });
  }, [repositories, search, filterType, projectScope.projectId]);

  const rows = useMemo(() => {
    return filteredRepos.map((r, index) => {
      const proj = projects.find((p) => p.id === r.projectId);

      let endpoint = '';
      if (r.type === 'RELATIONAL_DB') {
        endpoint = `${r.engine.toLowerCase()}://${r.host}:${r.port}/${r.database}`;
      } else if (r.type === 'OBJECT_STORAGE') {
        endpoint = `${r.provider.toLowerCase()}://${r.bucketName}`;
      } else if (r.type === 'FILE_SYSTEM') {
        endpoint = 'uploads only';
      } else if (r.type === 'ICEBERG_REST') {
        endpoint = r.catalogUri;
      } else if (r.type === 'SINGER_TAP') {
        // A tap has no address to show: the endpoint is whatever the tap's own code dials.
        // Naming the tap is the only honest thing this column can say about it.
        endpoint = `tap://${r.tapId}`;
      }

      return {
        ...r,
        idx: String(index + 1).padStart(2, '0'),
        projectName: proj ? projectShownName(proj, projects) : 'Unknown',
        projectColor: proj?.color || '#8B5CF6',
        endpointStr: endpoint,
        connStatus: connectionStatusView(r.type, checks[r.id] ?? null, testingRepoIds.has(r.id)),
      };
    });
  }, [filteredRepos, projects, checks, testingRepoIds]);

  const columns: Column<(typeof rows)[number]>[] = [
    { key: 'idx',          label: '', srLabel: 'Row', width: '28px', num: true, mono: true, rowNumber: true },
    // Only the actions are pinned, as before D1: a name pinned beside them would leave a phone no
    // window to scroll the row in (Table), and a connection's name is short enough not to need it.
    { key: 'name',         label: 'connection', mono: true, sortValue: true },
    { key: 'type',         label: 'type',       width: '120px', sortValue: (r) => REPOSITORY_KIND_SHORT[r.type] },
    { key: 'projectName',  label: 'project',    width: '140px', sortValue: true },
    { key: 'endpointStr',  label: 'endpoint',   mono: true, sortValue: true },
    { key: 'connStatus',   label: 'last test',  width: '150px' },
    { key: 'actions',      label: '', srLabel: 'Actions', width: '140px', align: 'right', sticky: 'right' },
  ];
  const sort = parseSort(sortParam, columns.filter((c) => c.sortValue).map((c) => c.key));

  const handleRowClick = (row: { id: string }) => {
    const repo = repositories.find((r) => r.id === row.id) || null;
    setSelectedRepo(repo);
  };

  // Someone who may change none of their projects has nowhere to register into: the reason is the
  // active project's own sentence (or the first project's), as every other page words it.
  const readOnlyEverywhere = projects.length > 0 && changeableProjects.length === 0;
  const registerBlockedReason = loading
    ? 'Loading your projects…'
    : error != null ? 'Unavailable until your repositories load' : null;
  // The read-only reason is said once, in the note that names the project; the buttons point at it.
  const readOnlyProjectId = !registerBlockedReason && readOnlyEverywhere
    ? preferredProjectId(projects, storeActiveProjectId) : null;
  const noteProjectIds = repositories.map((r) => r.projectId).concat(readOnlyProjectId ?? []);
  const readOnlyRepoNotes = [...new Set(repositories.map((r) => r.projectId))]
    .filter((id) => permissionsOf(id).readOnlyReason !== null)
    .map((id) => readOnlyNoteId('repos', id));
  const testAllReadOnly = !repositories.some((r) => permissionsOf(r.projectId).canChange) && readOnlyRepoNotes.length > 0;

  const handleAddClick = () => {
    setSelectedRepo(null);
    if (projects.length === 0) {
      // Only reachable once the list has loaded (the button is disabled until then), so this
      // is a true "no project" — said in place with the way on, not in a toast that fades.
      setNoProjectNotice(true);
      return;
    }
    // One project to register into is a question with one answer: the form opens on it and names it.
    if (changeableProjects.length === 1) {
      setActiveProjectId(changeableProjects[0].id);
      setRepositoryForm({});
      return;
    }
    setActiveProjectId(preferredProjectId(changeableProjects, storeActiveProjectId));
    setIsProjectSelectOpen(true);
  };

  // The project picker closes in the same commit the repository dialog opens: its Dialog hands
  // focus back to Register before the new one records that as the control to return to.
  const handleProjectSelectConfirm = () => {
    setIsProjectSelectOpen(false);
    setRepositoryForm({});
  };

  const editRepository = (repo: DataRepository) => {
    setSelectedRepo(null);
    setActiveProjectId(repo.projectId);
    setRepositoryForm({ existing: repo });
  };

  const testConnectionDirect = async (repo: DataRepository) => {
    const check = await testRepository(repo);
    if (check.state === 'ok') {
      showToast(check.message || `Connection to ${repo.name} succeeded.`, 'success');
    } else if (check.state === 'failed') {
      const detail = check.details ? ` — ${check.details}` : '';
      showToast(`${repo.name}: ${check.message}${detail}`, 'error');
    } else {
      showToast(`Could not check ${repo.name}: ${check.message}`, 'error');
    }
  };

  const deleteRepositoryDirect = async (repo: DataRepository) => {
    // J8-F14 / J2-F2: "Its datasets stop refreshing" was false — the V7 cascade deletes them, and
    // detachDataset rejects their alignments in every project first. Typed name: it is the widest
    // delete in the product and cannot be undone.
    const count = datasetCounts[repo.id];
    const ok = await confirm({
      title: `Delete the repository ${repo.name}?`,
      confirmLabel: 'Delete repository',
      testId: 'repository-delete',
      typeToConfirm: repo.name,
      // C4: its datasets by name, and the alignments, models and classes they reach.
      // The datasets come from the workspace-wide read the list already shares (C7, J8-F2), not a
      // request of their own per repository (C5, C6).
      impact: () => repositoryImpact(async () => (await queryClient.fetchQuery(queries.datasets())).filter((d) => d.repositoryId === repo.id), {
        projects,
        getModel: (id) => api.getModel(id),
        catalog: () => api.queryEngineCatalog(repo.projectId),
        // C1: the products its datasets feed — the reading its page's Used by shows.
        productReferences: () => queryClient.fetchQuery(queries.productReferences()),
      }),
      consequences: [
        count === undefined
          ? 'Every dataset registered in it is deleted with it.'
          : `Its ${count} dataset${count === 1 ? ' is' : 's are'} deleted with it.`,
        'Every alignment that uses those datasets is rejected, in every project, and those integration models need a full rebuild.',
        'Queries over its datasets read live fail at once. The rows of the others stay queryable until the next promoted rebuild, and their lake copies are not deleted.',
        'Stored credentials are deleted.',
      ],
    });
    if (!ok) {
      return false;
    }

    setDeletingRepoId(repo.id);
    try {
      // Announced by `http.ts`: the cached lists re-read themselves (C7).
      await api.deleteRepository(repo.projectId, repo.id);
      showToast(`Repository ${repo.name} deleted.`);
      return true;
    } catch (err: unknown) {
      showToast(errorMessage(err, 'Failed to delete connection.'), 'error');
      return false;
    } finally {
      setDeletingRepoId(null);
    }
  };

  // Mounted only once the repository sheet is gone: closing the sheet is a router navigation,
  // which commits after this plain state update, so a dialog mounted beside the sheet records the
  // sheet's Edit as the control to return to — and focus falls to <body> when it closes. Mounting
  // in the commit that removes the sheet lets the sheet hand focus back to its row link first.
  const formProject = projects.find((p) => p.id === activeProjectId);
  const registerDialog = repositoryForm && !selectedRepo && (
    <RegisterRepositoryDialog
      // Namespaced: on a repository's page this dialog is a sibling of the page, which is keyed
      // by the same id, and two children under one key make React re-render without end.
      key={`repository-form:${repositoryForm.existing?.id ?? 'new'}`}
      projectId={activeProjectId}
      projectName={formProject ? projectShownName(formProject, projects) : undefined}
      existing={repositoryForm.existing}
      onClose={() => setRepositoryForm(null)}
      onSave={(saved) => {
        showToast('Repository saved.');
        // Save, then test — the saved configuration, once, because a person just asked for it
        // (Fivetran's "Save & Test"). A save forgets the previous check server-side, so without
        // this the row would read "Not tested" right after the dialog said it connected. The
        // list re-reads itself (the save was announced by `http.ts`); a check from before the
        // save no longer describes the repository, so it goes too.
        setChecks((prev) => without(prev, saved.id));
        if (connectionStatusView(saved.type, null, false).testable) void testRepository(saved);
      }}
    />
  );

  // A repository's own page (UI Tier C1, J2-F14): this route component renders it, as the
  // dataset and product lists render theirs, so it shares the list's test, edit and delete.
  if (repositoryId) {
    return (
      <div className="flex flex-col gap-4 p-4 max-w-6xl mx-auto w-full flex-grow min-h-0">
        {confirmDialog}
        <Toast toast={toast} onDismiss={dismissToast} testId="repos-toast" />
        <RepositoryPage
          // Keyed by id, as the class and product pages are: the page's own state (a copy's
          // outcome, a delete in flight) is this repository's, not the next one's (review 2 of C1).
          key={repositoryId}
          repositoryId={repositoryId}
          repositories={repositories}
          loading={loading}
          error={error}
          onRetry={retryList}
          connection={(r) => connectionStatusView(r.type, checks[r.id] ?? null, testingRepoIds.has(r.id))}
          onTest={(r) => void testConnectionDirect(r)}
          onEdit={editRepository}
          onDelete={deleteRepositoryDirect}
          onDeleted={() => navigate('/repositories')}
        />
        {registerDialog}
      </div>
    );
  }

  return (
    <div className="flex-grow flex flex-col p-4 sm:p-6 gap-6 min-h-0 relative">
      {confirmDialog}
      {/* Toast */}
      <Toast toast={toast} onDismiss={dismissToast} testId="repos-toast" />

      {/* Toolbar */}
      <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-4 shrink-0">
        <ListSearchBox
          label="Search repositories"
          testId="repos-search"
          placeholder="Search repositories…"
          value={search}
          onChange={setSearch}
          shown={rows.length}
          total={repositories.length}
        />

        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10.5px]">
          <ProjectScopeFilter noun="repositories" testIdPrefix="repos" />
          <KindFilter value={filterType} onChange={setFilterType} noun="repositories" testIdPrefix="repos" />

          {/* Why Register is disabled, tied to the button and announced when it changes. */}
          <BlockedReason id="repos-register-reason" reason={registerBlockedReason} className="text-[11px] normal-case tracking-normal text-muted-foreground" />
          <button
            type="button"
            data-testid="repos-test-all"
            onClick={() => void testAll()}
            disabled={testingRepoIds.size > 0 || !repositories.some((r) => permissionsOf(r.projectId).canChange)}
            aria-describedby={testAllReadOnly ? readOnlyRepoNotes.join(' ') : undefined}
            title="Test every repository's stored connection now. Nothing is tested on page load."
            className="ml-1 inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-border/60 bg-muted/10 font-semibold text-muted-foreground hover:text-foreground uppercase tracking-wider transition-all disabled:opacity-50"
          >
            {testingRepoIds.size > 0 ? <Loader2 size={12} className="animate-spin" /> : <Activity size={12} />}
            {testingRepoIds.size > 0 ? `Testing ${testingRepoIds.size}…` : 'Test all'}
          </button>

          <button
            type="button"
            id="tour-repos-new"
            onClick={handleAddClick}
            data-testid="repos-new-button"
            disabled={registerBlockedReason !== null || readOnlyProjectId !== null}
            aria-describedby={registerBlockedReason ? 'repos-register-reason'
              : readOnlyProjectId ? readOnlyNoteId('repos', readOnlyProjectId) : undefined}
            className="ml-1 inline-flex items-center gap-1.5 h-8 px-4 rounded-md bg-primary font-semibold text-primary-foreground hover:bg-primary/90 transition-colors uppercase tracking-wider disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {loading ? <Loader2 size={12} className="animate-spin" aria-hidden="true" /> : <Plus size={12} aria-hidden="true" />}
            Register repository
          </button>
        </div>
      </div>

      <ReadOnlyProjectsNote idPrefix="repos" projectIds={noteProjectIds} className="shrink-0" />

      {noProjectNotice && projects.length === 0 && (
        <div
          role="status"
          data-testid="repos-no-project"
          className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-muted/20 px-4 py-2.5 text-xs shrink-0"
        >
          <span className="text-foreground">A repository belongs to a project, and you have none yet.</span>
          <Link to="/projects" state={{ create: true }} className="font-semibold text-primary underline underline-offset-2">
            Create a project
          </Link>
        </div>
      )}

      {/* Table */}
      <div className="flex-grow overflow-y-auto">
        <DataTable
          command="Repositories"
          info={CONCEPTS.repository}
          columns={columns}
          rows={rows}
          onRowClick={handleRowClick}
          getRowTestId={(row) => `repos-row-${row.name}`}
          sort={sort}
          onSortChange={(next) => setSortParam(formatSort(next) ?? '')}
          emptyMessage={
            // Broken must never masquerade as empty: only a load that answered, empty, gets the
            // onboarding screen and its Register.
            <ListEmptyBody
              claim={emptyListClaim({ loading, error, loaded: repositories.length })}
              noun="repositories"
              loadingLabel="Aggregating sources..."
              errorTitle="Couldn't load your repositories"
              error={error}
              onRetry={retryList}
              errorTestId="repos-load-error"
            >
              <ListOnboarding
                icon={Database}
                title="No repositories yet"
                body={REPOSITORIES_EMPTY_STATE}
                actionLabel="Register repository"
                onAction={handleAddClick}
              />
            </ListEmptyBody>
          }
          renderCell={{
            // A link that opens the repository's panel (`?repo=`, J2-F28): reachable by keyboard,
            // shareable, and the row's arrow-key target. Replace, as every list-state write is.
            name: (row) => (
              <Link
                to={{ search: searchWith(location.search, 'repo', row.id) }}
                replace
                data-row-primary
                data-testid={`repos-open-${row.name}`}
                className="text-foreground hover:underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
              >
                {row.name}
              </Link>
            ),
            type: (row) => (
              <span className="inline-flex items-center gap-1.5">
                <OChip label={REPOSITORY_KIND_SHORT[row.type]} type="class" />
                {/* A source whose datasets are read live (J2-F17) — a federated database, an
                    Iceberg catalog — says so on the row, where a person deciding to import or not
                    looks. The title words it per kind: what reads live differs. */}
                {canReadLive(row, null) && (
                  <span
                    data-testid={`repos-live-${row.name}`}
                    title={row.type === 'ICEBERG_REST'
                      ? 'Its tables can be read live: one registered without importing it is read from the catalog by every query, as it is then.'
                      : 'Federated: every query over its datasets reads this database live, as it happens.'}
                    className="font-mono text-[9px] uppercase tracking-wider font-bold px-1.5 py-0.5 rounded-sm border bg-primary/10 text-primary border-primary/30"
                  >
                    {row.type === 'ICEBERG_REST' ? 'reads live' : 'live'}
                  </span>
                )}
              </span>
            ),
            projectName: (row) => (
              <span className="font-mono text-xs text-foreground/90 inline-flex items-center gap-1.5 max-w-[120px]">
                <span
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{ backgroundColor: row.projectColor }}
                />
                <span className="truncate">{row.projectName}</span>
              </span>
            ),
            connStatus: (row) => (
              // The title carries the whole story — what was checked, what it said, when.
              <span
                className="inline-flex items-center gap-2"
                title={row.connStatus.title}
                data-testid={`repos-status-${row.name}`}
              >
                <StatusDot
                  variant={row.connStatus.variant}
                  label={row.connStatus.label}
                  blink={row.connStatus.variant === 'accent'}
                />
                {row.connStatus.when && (
                  <span className="font-mono text-[10px] text-muted-foreground whitespace-nowrap">
                    {row.connStatus.when}
                  </span>
                )}
                <span className="sr-only">{row.connStatus.title}</span>
              </span>
            ),
            actions: (row) => (
              <div className="flex justify-end gap-1">
                {/* Add datasets from here, the repository already chosen (J2-F9). A project the
                    caller may not change gets the same square, disabled, with its reason. */}
                {!permissionsOf(row.projectId).canChange ? (
                  <button
                    type="button"
                    aria-label={`Add datasets from ${row.name}`}
                    data-testid={`repos-add-datasets-${row.name}`}
                    {...rowReadOnly(row.projectId)}
                    className="w-[26px] h-[26px] rounded-md border border-border/80 bg-muted/10 text-primary disabled:opacity-40 flex items-center justify-center"
                  >
                    <Plus size={12} aria-hidden="true" />
                  </button>
                ) : <Link
                  to={`/datasets?add=${row.id}`}
                  title={`Add datasets from ${row.name}`}
                  aria-label={`Add datasets from ${row.name}`}
                  data-testid={`repos-add-datasets-${row.name}`}
                  onClick={(e) => e.stopPropagation()}
                  className="w-[26px] h-[26px] rounded-md border border-border/80 bg-muted/10 text-primary hover:bg-primary/10 transition-colors flex items-center justify-center"
                >
                  <Plus size={12} aria-hidden="true" />
                </Link>}
                {row.connStatus.testable && (
                  <button
                    type="button"
                    title={`Test ${row.name}'s stored connection`}
                    aria-label={`Test ${row.name}'s stored connection`}
                    data-testid={`repos-test-${row.name}`}
                    disabled={testingRepoIds.has(row.id)}
                    {...rowReadOnly(row.projectId)}
                    onClick={(e) => { e.stopPropagation(); void testConnectionDirect(row); }}
                    className="w-[26px] h-[26px] rounded-md border border-border/80 bg-muted/10 text-primary hover:bg-primary/10 transition-colors disabled:opacity-40 flex items-center justify-center"
                  >
                    {testingRepoIds.has(row.id)
                      ? <Loader2 size={12} className="animate-spin" />
                      : <Activity size={12} />}
                  </button>
                )}
                <button
                  type="button"
                  title="Edit Connection"
                  aria-label={`Edit ${row.name}`}
                  disabled={deletingRepoId !== null || testingRepoIds.has(row.id)}
                  {...rowReadOnly(row.projectId)}
                  onClick={(e) => { e.stopPropagation(); editRepository(row); }}
                  className="w-[26px] h-[26px] rounded-md border border-border/80 bg-muted/10 text-muted-foreground hover:text-foreground transition-colors disabled:opacity-40 flex items-center justify-center"
                >
                  <Pencil size={12} />
                </button>
                <button
                  type="button"
                  title="Delete Connection"
                  aria-label={`Delete ${row.name}`}
                  data-testid={`repos-delete-${row.name}`}
                  disabled={deletingRepoId !== null}
                  {...rowReadOnly(row.projectId)}
                  onClick={(e) => { e.stopPropagation(); void deleteRepositoryDirect(row); }}
                  className="w-[26px] h-[26px] rounded-md border border-border/80 bg-muted/10 text-error hover:bg-error/10 transition-colors disabled:opacity-40 flex items-center justify-center"
                >
                  {deletingRepoId === row.id
                    ? <Loader2 size={12} className="animate-spin" />
                    : <Trash2 size={12} />}
                </button>
              </div>
            ),
          }}
        />
      </div>

      {/* Detail panel */}
      {/* J2-F25: the shared Dialog as a sheet, below the top bar — a click on Copy inside no
          longer closes it, and Escape does. */}
      {selectedRepo && (
        <Dialog
          open
          variant="sheet"
          onClose={() => setSelectedRepo(null)}
          label={`Repository ${selectedRepo.name}`}
        >
          <RepositoryDetailPanel
            repository={selectedRepo}
            project={projects.find((p) => p.id === selectedRepo.projectId)}
            datasetCount={knownDatasetCounts[selectedRepo.id]}
            datasetCountState={datasetCountsState}
            datasetCountReadAt={datasetCountsReadAt}
            datasets={knownDatasetCounts[selectedRepo.id] === undefined ? undefined
              : (allDatasets ?? []).filter((d) => d.repositoryId === selectedRepo.id).sort((a, b) => a.name.localeCompare(b.name))}
            pagePath={repositoryPath(selectedRepo.id)}
            connection={connectionStatusView(
              selectedRepo.type, checks[selectedRepo.id] ?? null, testingRepoIds.has(selectedRepo.id))}
            onClose={() => setSelectedRepo(null)}
            onEdit={editRepository}
            onDelete={(r) => {
              setSelectedRepo(null);
              void deleteRepositoryDirect(r);
            }}
          />
        </Dialog>
      )}

      {/* Project selector modal */}
      {isProjectSelectOpen && (
        <Dialog
          open
          onClose={() => setIsProjectSelectOpen(false)}
          label="Which project is this repository for?"
          maxWidth="max-w-sm"
        >
            <div className="flex items-center justify-between border-b border-border bg-muted/20 px-5 py-3">
              <h2 className="text-sm text-foreground font-semibold">
                Which project is this repository for?
              </h2>
              <button
                type="button"
                onClick={() => setIsProjectSelectOpen(false)}
                className="text-muted-foreground hover:text-foreground transition-colors"
              >
                <X size={16} />
              </button>
            </div>
            <div className="px-5 py-4 space-y-2">
              <div className="space-y-1.5 max-h-52 overflow-y-auto">
                {changeableProjects.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setActiveProjectId(p.id)}
                    data-testid={`repos-project-${p.name}`}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-md border text-left transition-all ${
                      activeProjectId === p.id
                        ? 'border-primary/50 bg-primary/10 text-primary'
                        : 'border-border/60 bg-muted/5 text-foreground hover:bg-muted/20'
                    }`}
                  >
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: p.color || '#8B5CF6' }}
                    />
                    <span className="font-mono text-xs font-medium truncate flex-1">{projectShownName(p, projects)}</span>
                    {p.description && (
                      <span className="text-[10px] text-muted-foreground truncate max-w-[100px]">
                        {p.description}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3 bg-muted/5">
              <button
                type="button"
                onClick={() => setIsProjectSelectOpen(false)}
                className="rounded-md border border-border px-4 py-1.5 font-mono text-xs uppercase tracking-widest text-muted-foreground hover:text-foreground transition-colors"
              >
                cancel
              </button>
              <button
                type="button"
                onClick={handleProjectSelectConfirm}
                data-testid="repos-project-confirm"
                className="rounded-md bg-primary px-4 py-1.5 font-mono text-xs uppercase tracking-widest text-primary-foreground hover:bg-primary/90 transition-colors"
              >
                continue
              </button>
            </div>
        </Dialog>
      )}

      {/* Register dialog */}
      {registerDialog}
    </div>
  );
};
