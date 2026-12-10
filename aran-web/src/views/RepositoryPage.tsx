import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, Database, Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import { queryKeys } from '@/services/queryKeys';
import { cachedImpactSources } from '@/services/impactSources';
import { useDatasetList } from '@/hooks/queries';
import { useObjectTab } from '@/hooks/useObjectTab';
import { usePageObject } from '@/stores/navigationStore';
import { useJobsStore } from '@/stores/jobsStore';
import { useJobsRead } from '@/hooks/useJobsRead';
import useProjectsStore from '@/stores/projectsStore';
import { ObjectPage, Fact, Facts, SectionTitle, type ObjectTab } from '@/components/objectPage/ObjectPage';
import { ConnectionDetails } from '@/components/RepositoryDetailPanel';
import { DatasetUsedByTab } from '@/components/datasets/DatasetUsedByTab';
import { DatasetHistoryTab } from '@/components/datasets/DatasetHistoryTab';
import { DatasetStatusChip } from '@/components/datasets/DatasetStatusChip';
import { DatasetReachLine } from '@/components/datasets/DatasetReachLine';
import { AccessBadge } from '@/components/datasets/DatasetOverviewTab';
import { StatusDot } from '@/components/StatusDot';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { Table, type TableColumn } from '@/components/ui/Table';
import { datasetUsage } from '@/lib/impact';
import { errorMessage } from '@/lib/errors';
import { isDatasetJob, isProfilingJob, latestJob, resolveDatasetStatus } from '@/lib/jobs';
import { REPOSITORY_TYPE_LABELS } from '@/lib/repositoryKinds';
import type { ConnectionStatusView } from '@/lib/connectionStatus';
import type { DataRepository, Dataset, Job } from '@/services/types';
import { datasetShownName } from '@/lib/datasetName';
import { datasetPath, projectPath } from '@/lib/objectPaths';
import { DatasetName } from '@/components/datasets/DatasetName';
import { useProjectPermissions } from '@/hooks/useProjectPermissions';
import { ReadOnlyNote } from '@/components/ReadOnlyNote';
import { readOnlyProps } from '@/lib/projectAccess';

/**
 * A repository's own page (UI Tier C1, audit J2-F14: "the repository panel says 'Registered
 * datasets 1' and lists none"): the one object-page anatomy — a header with its kind, its last
 * connection test and its actions; Overview (where it connects), Datasets (each a link to its
 * page), Used by (what its datasets feed, read once for all of them — the reading its delete names)
 * and History (its datasets' jobs).
 *
 * The list's sheet (`?repo=`) stays the quick look; this is the page it opens. Exemplars:
 * Fivetran's and Airbyte's connection page (status, schema/streams, sync history), Databricks'
 * external location page (its tables, its usage).
 */
const TABS = [
  { id: 'overview', label: 'Overview', testId: 'repo-tab-overview' },
  { id: 'datasets', label: 'Datasets', testId: 'repo-tab-datasets' },
  { id: 'used-by', label: 'Used by', testId: 'repo-tab-used-by' },
  { id: 'history', label: 'History', testId: 'repo-tab-history' },
] as const;
type RepositoryTab = (typeof TABS)[number]['id'];
const TAB_IDS: readonly RepositoryTab[] = TABS.map((t) => t.id);

const actionClass =
  'inline-flex items-center gap-1.5 rounded border border-border px-3 py-1 font-mono text-[10px] uppercase tracking-wider text-muted-foreground hover:text-foreground disabled:opacity-50 disabled:cursor-not-allowed';

export interface RepositoryPageProps {
  repositoryId: string;
  repositories: readonly DataRepository[];
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  connection: (repo: DataRepository) => ConnectionStatusView;
  onTest: (repo: DataRepository) => void;
  onEdit: (repo: DataRepository) => void;
  /** Asks, deletes, and resolves whether it was deleted. */
  onDelete: (repo: DataRepository) => Promise<boolean>;
  /** After a confirmed delete: back to the list. */
  onDeleted: () => void;
}

// By identifier until a heading is pressed; the heading sorts by the name a row shows first.
const DATASET_COLUMNS: TableColumn<Dataset>[] = [
  { key: 'dataset', label: 'dataset', mono: true, sortValue: (d) => datasetShownName(d) },
  { key: 'status', label: 'status' },
  { key: 'read', label: 'read' },
];

export const RepositoryPage: React.FC<RepositoryPageProps> = ({
  repositoryId, repositories, loading, error, onRetry, connection, onTest, onEdit, onDelete, onDeleted,
}) => {
  const repo = repositories.find((r) => r.id === repositoryId) ?? null;
  usePageObject(repo?.name ?? null);
  const [tab, setTab] = useObjectTab(TAB_IDS);
  const projects = useProjectsStore((s) => s.projects);
  const queryClient = useQueryClient();
  const datasetList = useDatasetList();
  const datasets = useMemo(
    () => datasetList.datasets.filter((d) => d.repositoryId === repositoryId).sort((a, b) => a.name.localeCompare(b.name)),
    [datasetList.datasets, repositoryId],
  );
  const datasetIds = useMemo(() => datasets.map((d) => d.id), [datasets]);
  const datasetsKnown = !datasetList.loading && datasetList.error == null;
  const storeJobs = useJobsStore((s) => s.jobs);
  const jobsRead = useJobsRead();
  const jobList = useMemo(() => Object.values(storeJobs), [storeJobs]);
  const [deleting, setDeleting] = useState(false);
  const { readOnlyReason } = useProjectPermissions(repo?.projectId);
  const readOnly = readOnlyProps(readOnlyReason, 'repo-page-read-only');

  const usageQuery = useQuery({
    queryKey: queryKeys.repositoryUsage(repositoryId, datasetIds),
    queryFn: () => datasetUsage(datasetIds, cachedImpactSources(projects, queryClient, repo!.projectId)),
    enabled: !!repo && tab === 'used-by' && datasetsKnown && datasetIds.length > 0,
  });

  if (!repo) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 py-16 font-mono text-xs text-muted-foreground" data-testid="repo-page-state">
        {error != null ? (
          <ErrorBanner
            title="Couldn’t read the repositories"
            onRetry={onRetry}
          >
            {errorMessage(error, 'the request failed')}
          </ErrorBanner>
        ) : loading ? (
          <p role="status" className="flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Reading the repositories…</p>
        ) : (
          <>
            <span className="text-sm text-foreground font-semibold">Repository not found</span>
            <span>It may have been deleted, or it belongs to a project you are not a member of.</span>
            <Link to="/repositories" className="text-primary hover:underline">← all repositories</Link>
          </>
        )}
      </div>
    );
  }

  const project = projects.find((p) => p.id === repo.projectId);
  const addDatasetsPath = `/datasets?add=${repo.id}`;
  const status = connection(repo);
  const nameOf = new Map(datasets.map((d) => [d.id, datasetShownName(d)]));
  const jobDataset = (job: Job): string | null => {
    for (const id of datasetIds) if (isDatasetJob(job, id) || isProfilingJob(job, id)) return nameOf.get(id) ?? null;
    return null;
  };

  const deleteFromPage = async () => {
    setDeleting(true);
    try {
      if (await onDelete(repo)) onDeleted();
    } finally {
      setDeleting(false);
    }
  };

  // The datasets read's failure, with its Retry — on every tab that is built from that list.
  const datasetsFailure = datasetList.error != null ? (
    <ErrorBanner
      title="Couldn’t read its datasets"
      testId="repo-page-datasets-error"
      onRetry={datasetList.retry}
    >
      {errorMessage(datasetList.error, 'the request failed')}
    </ErrorBanner>
  ) : null;

  const tabs: ObjectTab[] = TABS.map((t) => ({
    ...t,
    badge: t.id === 'datasets' && datasetsKnown ? String(datasets.length) : undefined,
    render: () => {
      switch (t.id) {
        case 'overview':
          return (
            <div className="space-y-5 text-[12px]">
              <Facts>
                <Fact label="Kind">{REPOSITORY_TYPE_LABELS[repo.type] ?? repo.type}</Fact>
                <Fact label="Project">
                  {project
                    ? <Link to={projectPath(project.id)} className="text-primary hover:underline">{project.name}</Link>
                    : <span className="text-muted-foreground">a project you are not shown</span>}
                </Fact>
                {repo.description && <Fact label="Description">{repo.description}</Fact>}
              </Facts>
              <section data-testid="repo-page-last-test">
                <SectionTitle>Last connection test</SectionTitle>
                <div className="flex items-center gap-2">
                  <StatusDot variant={status.variant} label={status.label} />
                  {status.when && <span className="text-[11px] font-mono text-muted-foreground">{status.when}</span>}
                </div>
                <p className="mt-1 text-foreground/80 break-words">{status.title}</p>
              </section>
              <section className="space-y-2.5">
                <SectionTitle>Connection</SectionTitle>
                <ConnectionDetails repository={repo} />
              </section>
            </div>
          );
        case 'datasets':
          return datasetsFailure ?? (!datasetsKnown ? (
            <p role="status" className="text-[12px] text-muted-foreground">Reading its datasets…</p>
          ) : datasets.length === 0 ? (
            <p className="text-[12px] text-muted-foreground" data-testid="repo-page-no-datasets">
              No dataset is registered in it yet.{' '}
              {readOnlyReason ? (
                <button type="button" {...readOnly} className="text-primary disabled:opacity-50 disabled:cursor-not-allowed">
                  Add datasets from it
                </button>
              ) : (
                <Link to={addDatasetsPath} className="text-primary hover:underline">Add datasets from it</Link>
              )}
            </p>
          ) : (
            <Table
              caption="The repository’s datasets"
              testId="repo-page-datasets"
              className="min-w-[36rem]"
              columns={DATASET_COLUMNS}
              rows={datasets}
              rowKey={(d) => d.id}
              getRowTestId={(d) => `repo-page-dataset-${d.name}`}
              renderCell={{
                dataset: (d) => (
                  <Link to={datasetPath(d.id)} data-row-primary className="text-primary hover:underline"><DatasetName dataset={d} /></Link>
                ),
                status: (d) => (
                  <span className="flex flex-col items-start gap-0.5">
                    <DatasetStatusChip resolved={resolveDatasetStatus(d.bootstrapStatus, latestJob(jobList, (j) => isDatasetJob(j, d.id)))} />
                    <DatasetReachLine dataset={d} short testId={`repo-page-reach-${d.name}`} />
                  </span>
                ),
                read: (d) => <AccessBadge mode={d.accessMode} />,
              }}
            />
          ));
        case 'used-by':
          // Every tab that needs its datasets says so when they could not be read (review of C1),
          // rather than "Reading what uses this repository…" for ever.
          return datasetsFailure ?? (datasetsKnown && datasets.length === 0 ? (
            <p className="text-[12px] text-muted-foreground">Nothing — it has no dataset for anything to read.</p>
          ) : usageQuery.error != null && !usageQuery.isFetching ? (
            <ErrorBanner
              title="Couldn’t read what uses this repository"
              testId="repo-page-used-by-error"
              onRetry={() => void usageQuery.refetch()}
            >
              {errorMessage(usageQuery.error, 'the request failed')}
            </ErrorBanner>
          ) : (
            <DatasetUsedByTab
              subject="repository"
              load={usageQuery.data ? { status: 'ready', usage: usageQuery.data } : { status: 'loading' }}
              onRetry={() => void usageQuery.refetch()}
            />
          ));
        case 'history':
          return datasetsFailure ?? (
            <DatasetHistoryTab
              subject="repository"
              jobs={jobList.filter((j) => jobDataset(j) !== null).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))}
              // Its datasets must be read too before "no job of its datasets" is a claim.
              jobsRead={{ ...jobsRead, loaded: jobsRead.loaded && datasetsKnown }}
              refreshPolicy={null}
              datasetOf={jobDataset}
            />
          );
      }
    },
  }));

  return (
    <ObjectPage
      testId="repo-page"
      idPrefix="repo"
      kind="Repository"
      name={repo.name}
      nameTestId="repo-page-name"
      icon={<Database size={14} className="text-primary" aria-hidden="true" />}
      back={{ label: 'Repositories', to: '/repositories' }}
      subtitle={project ? <>in {project.name}</> : undefined}
      status={<StatusDot variant={status.variant} label={status.label} />}
      actions={
        <>
          {/* Adding datasets opens the sheet with this repository chosen, as its sheet's button does. */}
          {readOnlyReason ? (
            <button type="button" data-testid="repo-page-add-datasets" className={actionClass} {...readOnly}>
              <Plus size={11} aria-hidden="true" /> Add datasets
            </button>
          ) : (
            <Link to={addDatasetsPath} data-testid="repo-page-add-datasets" className={actionClass}>
              <Plus size={11} aria-hidden="true" /> Add datasets
            </Link>
          )}
          {status.testable && (
            <button type="button" data-testid="repo-page-test" className={actionClass} {...readOnly} onClick={() => onTest(repo)}>
              <Activity size={11} aria-hidden="true" /> Test connection
            </button>
          )}
          <button type="button" data-testid="repo-page-edit" className={actionClass} {...readOnly} onClick={() => onEdit(repo)}>
            <Pencil size={11} aria-hidden="true" /> Edit
          </button>
          <button
            type="button"
            data-testid="repo-page-delete"
            disabled={deleting}
            {...readOnly}
            className="inline-flex items-center gap-1.5 rounded border border-error/40 px-3 py-1 font-mono text-[10px] uppercase tracking-wider text-error hover:bg-error/10 disabled:opacity-50"
            onClick={() => void deleteFromPage()}
          >
            <Trash2 size={11} aria-hidden="true" /> Delete…
          </button>
        </>
      }
      notice={<ReadOnlyNote id="repo-page-read-only" reason={readOnlyReason} className="mx-5 mt-3" />}
      tabs={tabs}
      activeTab={tab}
      onSelectTab={(id) => setTab(id)}
    />
  );
};
