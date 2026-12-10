import React from 'react';
import { Link } from 'react-router-dom';
import { FileText, Table } from 'lucide-react';
import type { Job } from '@/services/types';
import { datasetShownName } from '@/lib/datasetName';
import { awaitsReview } from '@/lib/driftModel';
import { jobDurationMs, resolveDatasetStatus, type RetryAction } from '@/lib/jobs';
import { formatDuration } from '@/lib/format';
import { DATASET_STATUS_TONE } from '@/lib/statusTone';
import { Chip } from '@/components/ui/Chip';
import { datasetPath } from '@/lib/objectPaths';
import type { readOnlyProps } from '@/lib/projectAccess';
import { DatasetName } from './DatasetName';
import { DatasetFailureNote } from './DatasetFailureNote';
import { DatasetReachLine } from './DatasetReachLine';
import type { AggregatedDataset } from './types';

/**
 * The datasets list's name cell: the link to the dataset's page, its file kind, and its status —
 * the badge, a live job's stage, a failure's reason with its Retry, and Review changes when a
 * drift waits for a decision. `retry` is offered only while the row reads Failed. Under them, on
 * a line of its own, whether queries read it yet (`DatasetReachLine`, short form).
 */
export const DatasetNameCell: React.FC<{
  row: AggregatedDataset;
  /** The row's latest job, which corrects its stored status. */
  job: Job | null;
  retry: RetryAction | null;
  onRetry: (retry: RetryAction) => void;
  /** What the Retry takes when the row's project is read-only to the caller (`readOnlyProps`). */
  retryReadOnly?: ReturnType<typeof readOnlyProps>;
  /** A drift check is running, so Review changes waits for it. */
  reviewing: boolean;
  onReviewDrift: () => void;
}> = ({ row, job, retry, onRetry, retryReadOnly, reviewing, onReviewDrift }) => {
  const parts = row.name.split('.');
  const ext = parts.length > 1 ? parts[parts.length - 1].toLowerCase() : '';
  const isFile = ['csv', 'json', 'tsv', 'parquet', 'avro'].includes(ext);
  // The row's own status, corrected by its latest job (register F5, J2-F5): a PENDING
  // row whose job failed is Failed, and a Failed row carries the job's reason.
  const shown = resolveDatasetStatus(row.bootstrapStatus, job);
  const rowRetry = shown.status === 'FAILED' ? retry : null;
  const rowDuration = shown.live && job ? jobDurationMs(job) : null;
  return (
    // Two lines on a phone, one where it fits (J8-F15): the identity, then the status
    // group. The cell is the only place a row's status, failure reason, Retry and Review
    // can be read where nothing is pinned over them, so they sit with the name — under it
    // below 768 px (inside a box a 320 px screen holds), beside it from there for as long
    // as the pair fits, and under it again where it does not. From 1024 px the name is
    // pinned and Table bounds the cell at 22 rem: a long name is cut (the whole name on
    // hover and on the dataset's page) and a failed row's reason, Retry and chip wrap
    // below it — the first fix put them all on the name's line and a failed row's cell
    // grew to ~650 px, so the pinned actions covered its Retry at every scroll.
    <span className="font-mono text-xs text-foreground flex flex-col items-start gap-1 md:flex-row md:flex-wrap md:items-center md:gap-x-1.5 md:gap-y-1">
      <span className="flex items-center gap-1.5 min-w-0 max-w-full">
        {isFile ? (
          <FileText size={12} className="text-info shrink-0" aria-hidden="true" />
        ) : (
          <Table size={12} className="text-primary shrink-0" aria-hidden="true" />
        )}
        {/* A link to the dataset's page (J2-F28): reachable by keyboard, opens in a new
            tab with Ctrl/⌘-click, and the row's arrow-key target. */}
        <Link
          to={datasetPath(row.id)}
          data-row-primary
          data-testid={`datasets-open-${row.name}`}
          className="flex min-w-0 items-baseline overflow-hidden text-foreground hover:underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
          title={datasetShownName(row) === row.name ? row.name : `${datasetShownName(row)} (${row.name})`}
        >
          {/* The label gives way, the identifier stays (UI-OD8): two datasets labelled
              alike must stay apart in a cell bounded at 22 rem. */}
          <DatasetName dataset={row} fit />
        </Link>
        {isFile && (
          <Chip tone="info">{ext}</Chip>
        )}
      </span>
      <span className="flex flex-wrap items-center gap-1.5 max-w-[13rem] md:max-w-full">
        {shown.status === 'PENDING' && (
          <Chip data-testid={`datasets-status-${row.name}`} tone={DATASET_STATUS_TONE.PENDING} className="animate-pulse" title="Bootstrapping in progress...">
            Bootstrapping…
          </Chip>
        )}
        {shown.status === 'FAILED' && (
          <Chip data-testid={`datasets-status-${row.name}`} tone={DATASET_STATUS_TONE.FAILED} title={shown.reason ? `Failed: ${shown.reason}` : 'Failed. Open the dataset for the last job’s details.'}>
            Failed
          </Chip>
        )}
        {/* What a live job is doing, and for how long — beside the badge, never inside
            it: the badge's literal text is an e2e contract. */}
        {shown.live && job && (
          <span data-testid={`datasets-stage-${row.name}`} className="font-mono text-[9.5px] text-muted-foreground truncate max-w-[220px]">
            {job.progressStage ?? (job.status === 'PENDING' ? 'queued' : 'running')}
            {rowDuration != null ? ` · ${formatDuration(rowDuration)}` : ''}
          </span>
        )}
        {shown.status === 'FAILED' && (
          <DatasetFailureNote
            name={row.name}
            reason={shown.reason}
            retryLabel={rowRetry?.label}
            onRetry={rowRetry ? () => onRetry(rowRetry) : undefined}
            retryProps={retryReadOnly}
          />
        )}
        {shown.status === 'READY' && (
          <Chip data-testid={`datasets-status-${row.name}`} tone={DATASET_STATUS_TONE.READY} title="Source graph ready">
            Ready
          </Chip>
        )}
        {shown.status === 'DRIFTED' && (
          // Not a failure: the dataset is serving its previous schema perfectly well.
          // The new one was withheld because applying it would break something mapped.
          <Chip
            data-testid={`datasets-status-${row.name}`}
            tone={DATASET_STATUS_TONE.DRIFTED}
            title="The source has changed shape in a way that breaks existing alignments. The previous schema is still live until you decide."
          >
            SCHEMA DRIFT
          </Chip>
        )}
        {awaitsReview(row) && (
          // The badge's only instruction used to be its hover title, and the review sat
          // behind a Network icon scrolled out of view — absent altogether for a live
          // dataset (J2-F16). A sibling of the badge, so its testid still reads only
          // "SCHEMA DRIFT" (d1-schema-drift).
          <button
            type="button"
            data-testid={`datasets-review-drift-${row.name}`}
            disabled={reviewing}
            onClick={(e) => { e.stopPropagation(); onReviewDrift(); }}
            // The warning token, not orange-400: it has a light-theme value that keeps
            // this, the row's only instruction, at AA on a white card.
            className="font-mono text-[9px] uppercase tracking-wider font-semibold px-1.5 py-0.5 rounded-sm border border-warning/40 text-warning hover:bg-warning/10 disabled:opacity-50"
          >
            Review changes
          </button>
        )}
      </span>
      {/* Its own line, apart from the badge: the badge's text is an e2e contract. */}
      <DatasetReachLine dataset={row} short testId={`datasets-reach-${row.name}`} className="md:basis-full" />
    </span>
  );
};
