import React, { useContext, useEffect, useMemo, useState } from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { Loader2, RefreshCw, X } from 'lucide-react';
import { Dialog } from '@/components/ui/Dialog';
import { StatusDot } from '@/components/StatusDot';
import { api } from '@/services/api';
import type { Dataset, DatasetAccessMode, Job } from '@/services/types';
import { queryKeys } from '@/services/queryKeys';
import { NEW_COPY_NOTE } from '@/lib/datasetReach';
import { useJobsStore } from '@/stores/jobsStore';
import { useProjectsStore } from '@/stores/projectsStore';
import { useNow } from '@/hooks/useNow';
import { formatDuration, formatInstantTitle, formatRelative } from '@/lib/format';
import { errorMessage } from '@/lib/errors';
import { projectShownNames } from '@/lib/projectAccess';
import { without } from '@/lib/records';
import {
  awaitsDecision,
  heldVersionPending,
  decisionReason,
  isFailure,
  jobDot,
  jobDurationMs,
  jobFailureReason,
  jobDatasetId,
  jobHref,
  jobKind,
  jobObjectLabel,
  jobSections,
  profilingSkipped,
  readsNewCopyLater,
  retryFor,
  type RetryAction,
} from '@/lib/jobs';

/**
 * Every job you can see, in one place, from every page (UI audit J8-F7 — "nothing ever says
 * whether it finished or why it failed; the docs send users to curl"). Running, failed and recent
 * jobs, each with its kind, the object it ran on (a link to it), when it started, how long it ran,
 * the stage it reported or the reason it failed, and a Retry that re-invokes the same operation
 * where one exists. Databricks' job-runs list, dbt Cloud's run history and Snowsight's query
 * history are the exemplars: one list, filterable by state, where a failure keeps its reason.
 *
 * No cancel — nothing can stop a running job (D7), and the footer says so rather than letting the
 * absence of a button be read as an oversight.
 */
interface JobsDrawerProps {
  open: boolean;
  onClose: () => void;
}

export const JobsDrawer: React.FC<JobsDrawerProps> = ({ open, onClose }) => {
  const jobs = useJobsStore((s) => s.jobs);
  const loadState = useJobsStore((s) => s.loadState);
  const loadError = useJobsStore((s) => s.loadError);
  const refresh = useJobsStore((s) => s.refresh);
  const started = useJobsStore((s) => s.started);
  const projects = useProjectsStore((s) => s.projects);
  const loadProjects = useProjectsStore((s) => s.load);
  const setActiveProject = useProjectsStore((s) => s.setActiveProject);
  const navigate = useNavigate();
  // How a dataset is read, from the list this tab already holds: never a read of its own, and no
  // claim about a dataset the list does not hold. Read without a hook that throws outside a provider.
  const queries = useContext(QueryClientContext);
  const accessOf = (datasetId: string): DatasetAccessMode | undefined =>
    queries?.getQueryData<Dataset[]>(queryKeys.datasets)?.find((d) => d.id === datasetId)?.accessMode;
  const pendingOf = (datasetId: string, finishedAt: string | null): boolean | undefined =>
    heldVersionPending(queries?.getQueryState<Dataset[]>(queryKeys.datasets), datasetId, finishedAt);
  const now = useNow(open);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [retryErrors, setRetryErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    // A job's project names only it by id; the list of projects names it in words.
    if (open && useProjectsStore.getState().projects.length === 0) void loadProjects();
  }, [open, loadProjects]);

  const projectNames = useMemo(
    () => projectShownNames(projects),
    [projects],
  );

  const retry = async (job: Job, action: RetryAction) => {
    setRetrying(job.id);
    setRetryErrors((prev) => without(prev, job.id));
    try {
      const { jobId } = await action.run();
      started(jobId);
    } catch (err: unknown) {
      setRetryErrors((prev) => ({ ...prev, [job.id]: errorMessage(err, 'Could not start the job again.') }));
    } finally {
      setRetrying(null);
    }
  };

  const open_ = (job: Job) => {
    const href = jobHref(job);
    if (!href) return;
    if (job.projectId) setActiveProject(job.projectId);
    onClose();
    navigate(href);
  };

  return (
    <Dialog open={open} onClose={onClose} label="Jobs" variant="sheet" maxWidth="max-w-md" testId="jobs-drawer">
      <JobsDrawerView
        jobs={Object.values(jobs)}
        loadState={loadState}
        loadError={loadError}
        now={now}
        projectNames={projectNames}
        retrying={retrying}
        retryErrors={retryErrors}
        onRefresh={() => void refresh()}
        onClose={onClose}
        onOpen={open_}
        onRetry={(job, action) => void retry(job, action)}
        accessOf={accessOf}
        pendingOf={pendingOf}
      />
    </Dialog>
  );
};

interface JobsDrawerViewProps {
  jobs: Job[];
  loadState: 'idle' | 'loading' | 'ready' | 'error';
  loadError: string | null;
  now: number | null;
  projectNames: Record<string, string>;
  retrying: string | null;
  retryErrors: Record<string, string>;
  onRefresh: () => void;
  onClose: () => void;
  onOpen: (job: Job) => void;
  onRetry: (job: Job, action: RetryAction) => void;
  /** How a dataset is read, when this tab knows. */
  accessOf?: (datasetId: string) => DatasetAccessMode | undefined;
  /** Whether a dataset still holds a version for review, when this tab knows. */
  pendingOf?: (datasetId: string, finishedAt: string | null) => boolean | undefined;
}

/** The drawer's contents for one state of the jobs list — no store, no clock, no fetch. */
export const JobsDrawerView: React.FC<JobsDrawerViewProps> = ({
  jobs, loadState, loadError, now, projectNames, retrying, retryErrors,
  onRefresh, onClose, onOpen, onRetry, accessOf, pendingOf,
}) => {
  const sections = jobSections(jobs);
  const neverLoaded = jobs.length === 0 && (loadState === 'idle' || loadState === 'loading');
  return (
    <>
      <div className="h-12 shrink-0 flex items-center justify-between px-4 border-b border-border bg-muted/20">
        <h2 className="text-sm font-semibold text-foreground">Jobs</h2>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onRefresh}
            aria-label="Reload the jobs list"
            title="Reload the jobs list"
            className="p-1.5 rounded text-muted-foreground hover:text-foreground"
          >
            <RefreshCw size={14} className={loadState === 'loading' ? 'animate-spin' : ''} />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close jobs"
            className="p-1.5 rounded text-muted-foreground hover:text-foreground"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {loadState === 'error' && (
          // A failed list is said as such — never shown as "no jobs" (UI audit J8-F2's rule).
          <div role="alert" data-testid="jobs-drawer-error"
            className="rounded border border-error/40 bg-destructive text-destructive-foreground p-3 text-xs space-y-2">
            <div className="font-semibold">Couldn't load jobs{jobs.length > 0 ? ' — showing what this page last knew' : ''}.</div>
            <div className="font-mono text-[11px]">{loadError}</div>
            <button type="button" onClick={onRefresh}
              className="h-7 px-3 rounded border border-destructive-foreground/40 uppercase tracking-wider text-[10px] font-semibold hover:bg-destructive-foreground/10">
              Retry
            </button>
          </div>
        )}

        {neverLoaded && (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 size={14} className="animate-spin" /> Loading jobs…
          </div>
        )}

        {!neverLoaded && loadState !== 'error' && jobs.length === 0 && (
          <p className="text-xs text-muted-foreground" data-testid="jobs-drawer-empty">
            No jobs yet. Imports, bootstraps, refreshes, profiling, rebuilds and materializations
            appear here while they run and after they finish.
          </p>
        )}

        <JobSection title="Running" testId="jobs-running" jobs={sections.running} now={now}
          projectNames={projectNames} retrying={retrying} retryErrors={retryErrors} onOpen={onOpen} onRetry={onRetry} />
        <JobSection title="Failed" testId="jobs-failed" jobs={sections.failed} now={now}
          projectNames={projectNames} retrying={retrying} retryErrors={retryErrors} onOpen={onOpen} onRetry={onRetry} />
        <JobSection title="Recent" testId="jobs-recent" jobs={sections.recent} now={now}
          projectNames={projectNames} retrying={retrying} retryErrors={retryErrors} onOpen={onOpen} onRetry={onRetry}
          accessOf={accessOf} pendingOf={pendingOf} />
      </div>

      <p className="shrink-0 border-t border-border px-4 py-3 text-[11px] text-muted-foreground">
        Jobs run on the server: leaving a page or closing this panel does not stop them, and a
        running job cannot be cancelled.
      </p>
    </>
  );
};

interface JobSectionProps {
  title: string;
  testId: string;
  jobs: Job[];
  now: number | null;
  projectNames: Record<string, string>;
  retrying: string | null;
  retryErrors: Record<string, string>;
  onOpen: (job: Job) => void;
  onRetry: (job: Job, action: RetryAction) => void;
  accessOf?: (datasetId: string) => DatasetAccessMode | undefined;
  pendingOf?: (datasetId: string, finishedAt: string | null) => boolean | undefined;
}

const JobSection: React.FC<JobSectionProps> = ({
  title, testId, jobs, now, projectNames, retrying, retryErrors, onOpen, onRetry, accessOf, pendingOf,
}) => {
  if (jobs.length === 0) return null;
  return (
    <section aria-label={`${title} jobs`} data-testid={testId} className="space-y-2">
      <h3 className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">
        {title} · {jobs.length}
      </h3>
      <ul className="space-y-2">
        {jobs.map((job) => {
          const kind = jobKind(job.jobType);
          const object = jobObjectLabel(job, projectNames);
          const href = jobHref(job);
          const startedIso = job.startedAt ?? job.createdAt;
          const duration = job.finishedAt || now != null ? jobDurationMs(job, now ?? 0) : null;
          const action = retryFor(job, api);
          const failed = isFailure(job);
          // Held for review: listed with what finished, said in the warning tone, never counted failed.
          const held = awaitsDecision(job);
          // A held new version's job is frozen when it ends; whether its decision still waits is
          // the dataset's, and without this the drawer kept asking for a review already made.
          const heldId = held && job.result?.held === 'true' ? jobDatasetId(job) : null;
          const stillHeld = heldId && pendingOf ? pendingOf(heldId, job.finishedAt) : undefined;
          return (
            <li key={job.id} data-testid={`jobs-item-${job.id}`} data-job-status={job.status}
              className="rounded border border-border bg-muted/10 p-3 text-xs space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate">
                  <span className="font-semibold text-foreground">{kind.label}</span>
                  <span className="text-muted-foreground"> · </span>
                  {href ? (
                    <button type="button" onClick={() => onOpen(job)}
                      className="font-mono text-primary hover:underline" title={`Open ${object}`}>
                      {object}
                    </button>
                  ) : (
                    <span className="font-mono text-foreground">{object}</span>
                  )}
                </span>
                <StatusDot {...jobDot(job)} blink={job.status === 'RUNNING'} />
              </div>
              <div className="flex items-center gap-3 font-mono text-[10.5px] text-muted-foreground">
                <span title={formatInstantTitle(startedIso)}>
                  {job.startedAt ? 'started' : 'queued'} {now != null ? formatRelative(startedIso, now) : ''}
                </span>
                {duration != null && <span>ran {formatDuration(duration)}</span>}
                {job.projectId && projectNames[job.projectId] && job.subject?.kind !== 'project' && (
                  <span className="truncate">{projectNames[job.projectId]}</span>
                )}
              </div>
              {!failed && job.progressStage && job.status !== 'SUCCEEDED' && (
                <div className="text-[11px] text-foreground">{job.progressStage}</div>
              )}
              {held && (
                <div className="text-[11px] text-foreground" data-testid={`jobs-held-${job.id}`}>
                  <span className="font-mono font-semibold">held for review: </span>
                  <span className="select-text break-words">{decisionReason(job).message}</span>
                  {stillHeld === true && href && (
                    <>
                      {' '}
                      <button type="button" data-testid={`jobs-held-review-${job.id}`} onClick={() => onOpen(job)}
                        className="text-primary underline underline-offset-2 hover:no-underline">
                        Open the dataset to review it
                      </button>
                    </>
                  )}
                  {stillHeld === false && (
                    <div className="mt-1 text-muted-foreground" data-testid={`jobs-held-resolved-${job.id}`}>
                      Resolved: the held version was applied or discarded.
                    </div>
                  )}
                </div>
              )}
              {readsNewCopyLater(job, datasetAccess(job, accessOf)) && (
                <div className="text-[11px] text-foreground" data-testid={`jobs-new-copy-${job.id}`}>
                  {NEW_COPY_NOTE}{' '}
                  <button type="button" onClick={() => onOpen(job)}
                    className="text-primary underline underline-offset-2 hover:no-underline">
                    Open the dataset
                  </button>
                </div>
              )}
              {profilingSkipped(job) && (
                <div className="text-[11px] text-warning select-text break-words" data-testid={`jobs-profiling-skipped-${job.id}`}>
                  {profilingSkipped(job)}
                </div>
              )}
              {failed && (
                <div className="text-[11px] text-error space-y-1.5">
                  <div>
                    {job.errorCode && <span className="font-mono font-semibold">{job.errorCode}: </span>}
                    <span className="select-text break-words">{jobFailureReason(job)}</span>
                  </div>
                  {action && (
                    <button type="button" data-testid={`jobs-retry-${job.id}`}
                      onClick={() => onRetry(job, action)} disabled={retrying === job.id}
                      className="h-7 px-3 rounded border border-error/50 text-error hover:bg-error/10 uppercase tracking-wider text-[10px] font-semibold disabled:opacity-50">
                      {retrying === job.id ? 'Starting…' : action.label}
                    </button>
                  )}
                  {retryErrors[job.id] && <div role="alert">{retryErrors[job.id]}</div>}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
};

function datasetAccess(job: Job, accessOf?: (datasetId: string) => DatasetAccessMode | undefined): DatasetAccessMode | undefined {
  const id = jobDatasetId(job);
  return id && accessOf ? accessOf(id) : undefined;
}
