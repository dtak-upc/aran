import React from 'react';
import { formatDateTime, formatDuration } from '@/lib/format';
import { Time } from '@/components/ui/Time';
import { historyLabel, isFailure, isLive, jobDurationMs, jobFailureReason } from '@/lib/jobs';
import { JobsReadState } from '@/components/JobsReadState';
import type { JobsRead } from '@/hooks/useJobsRead';
import type { DatasetRefreshPolicy, Job } from '@/services/types';

/**
 * What happened to this dataset (UI Tier C1): its bootstraps, imports, refreshes and profiling
 * runs among the workspace's recent jobs, newest first, each with its outcome and — when it
 * failed — its reason; and the last refresh its policy recorded. Exemplar: dbt Cloud's run
 * history on a model, Fivetran's sync history on a connector.
 */
export const DatasetHistoryTab: React.FC<{
  jobs: readonly Job[];
  /** The workspace's jobs read: until it has answered, "no job" is not a claim the tab can make. */
  jobsRead: JobsRead;
  refreshPolicy: DatasetRefreshPolicy | null;
  /** A repository's page lists the jobs of all its datasets (C1); it words and prefixes the list. */
  subject?: 'dataset' | 'repository';
  /** Which of its datasets a job was about, when the list spans several. */
  datasetOf?: (job: Job) => string | null;
}> = ({ jobs, jobsRead, refreshPolicy, subject = 'dataset', datasetOf }) => (
  <div className="space-y-4 text-[12px]" data-testid={`${subject}-history`}>
    {refreshPolicy?.lastRefreshAt && (
      <p>
        Last refreshed {formatDateTime(refreshPolicy.lastRefreshAt)}
        {refreshPolicy.lastError ? <span className="text-error"> — the last attempt failed: {refreshPolicy.lastError}</span> : null}
      </p>
    )}
    {!jobsRead.loaded ? (
      <JobsReadState read={jobsRead} testId={`${subject}-history-jobs-error`} />
    ) : jobs.length === 0 ? (
      <p className="text-muted-foreground">
        {subject === 'dataset' ? 'No job of this dataset' : 'No job of its datasets'} is among the workspace’s recent jobs.
      </p>
    ) : (
      <ol className="space-y-2">
        {jobs.map((job) => {
          const failed = isFailure(job);
          const running = isLive(job);
          const duration = jobDurationMs(job);
          const about = datasetOf?.(job);
          return (
            <li key={job.id} className="border border-border rounded px-3 py-2" data-testid={`${subject}-history-job`}>
              <div className="flex flex-wrap items-baseline gap-x-3">
                <span className="text-foreground">{historyLabel(job.jobType)}</span>
                {about && <span className="font-mono text-foreground/80">{about}</span>}
                <span className={failed ? 'text-error font-semibold' : running ? 'text-warning' : 'text-muted-foreground'}>
                  {failed ? 'failed' : running ? (job.progressStage ?? 'running') : 'done'}
                </span>
                <Time at={job.finishedAt ?? job.startedAt ?? job.createdAt} className="text-muted-foreground" />
                {duration != null && <span className="text-muted-foreground">{running ? 'for ' : 'in '}{formatDuration(duration)}</span>}
              </div>
              {failed && <div className="text-error mt-1">{jobFailureReason(job)}</div>}
            </li>
          );
        })}
      </ol>
    )}
    <p className="text-[11px] text-muted-foreground">Listed from the workspace’s most recent jobs; an older one is not shown here.</p>
  </div>
);
