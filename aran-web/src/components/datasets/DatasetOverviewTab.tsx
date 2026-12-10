import React from 'react';
import { useProjectPermissions } from '@/hooks/useProjectPermissions';
import { OChip } from '@/components/OChip';
import { Table, type TableColumn } from '@/components/ui/Table';
import { AlertTriangle, ShieldAlert } from 'lucide-react';
import { DatasetFreshness } from './DatasetFreshness';
import { DatasetReachLine } from './DatasetReachLine';
import { UploadVersionControl } from './UploadVersionControl';
import type { DatasetRefreshPolicy } from '@/services/types';
import { DATASET_READ_ONLY_NOTE, type AggregatedDataset } from './types';
import type { SourceSchemaColumn } from './sourceSchema';
import { accessLabel, accessNote } from '@/lib/datasetAccess';
import { REPOSITORY_KIND_SHORT } from '@/lib/repositoryKinds';

/**
 * The dataset's source schema as loaded for the Overview. Carries the dataset it is FOR: an answer
 * for a dataset the user has already left must not render against the one now open, and "still
 * loading" must not read as "no schema" (the refresh-policy state's precedent in DatasetsListView).
 */
export type SourceSchemaState =
  | { datasetId: string; status: 'loading' }
  | { datasetId: string; status: 'error'; message: string }
  | { datasetId: string; status: 'ready'; columns: SourceSchemaColumn[] };

// In `sourceSchemaColumns`' order (by class, then property) until a heading is pressed.
const SCHEMA_COLUMNS: TableColumn<SourceSchemaColumn>[] = [
  { key: 'className', label: 'Class', sortValue: true },
  { key: 'property', label: 'Property', sortValue: true },
  { key: 'datatype', label: 'Recorded type', sortValue: true },
];

interface DatasetOverviewTabProps {
  dataset: AggregatedDataset;
  /** The dataset's refresh policy, or null when it has no upstream to refresh from. */
  refreshPolicy?: DatasetRefreshPolicy | null;
  /**
   * Whether {@link refreshPolicy} is the answer for THIS dataset yet. False while the request is
   * in flight, because a null policy is a claim ("nothing to refresh from") rather than a
   * placeholder, and making that claim early is worse than saying nothing.
   */
  refreshReady?: boolean;
  onRefreshNow?: () => Promise<void>;
  /** The dataset's live job, in words ("Refreshing…"); null when none runs. */
  refreshBusyLabel?: string | null;
  onSetRefreshPolicy?: (policy: 'MANUAL' | 'EVERY', intervalSeconds?: number) => Promise<void>;
  /** The bootstrapped source schema (J2-F13); null until a load for this dataset starts. */
  schema?: SourceSchemaState | null;
  onRetrySchema?: () => void;
}

/**
 * The dataset's access mode as a chip, shared by the list and the Overview (J2-F3). Live is the
 * one a user most needs to notice — every query reaches the source — so it carries the accent.
 */
export function AccessBadge({ mode, testId }: { mode: AggregatedDataset['accessMode']; testId?: string }) {
  const live = mode === 'LIVE' || mode === 'LIVE_WITH_COPY';
  return (
    <span
      data-testid={testId}
      title={accessNote(mode)}
      className={`font-mono text-[9px] uppercase tracking-wider font-bold px-1.5 py-0.5 rounded-sm border ${live
        ? 'bg-primary/10 text-primary border-primary/30'
        : 'bg-muted/20 text-muted-foreground border-border'}`}
    >
      {accessLabel(mode)}
    </span>
  );
}

/** Why a dataset has no schema yet, in terms of its own lifecycle — never "run profiling" (J2-F13). */
function noSchemaReason(status: string | undefined): string {
  if (status === 'PENDING') return 'Its columns are being read; the schema appears here when that finishes.';
  if (status === 'FAILED') return 'Its columns could not be read, so no schema was recorded. Re-read the source schema from the dataset list.';
  return 'No source schema recorded for this dataset. Aran records it when it reads the dataset\'s columns.';
}

/** Metadata & schema tab: identifying fields on the left, the bootstrapped source schema on the right. */
export const DatasetOverviewTab: React.FC<DatasetOverviewTabProps> = ({
  dataset,
  refreshPolicy = null,
  refreshReady = false,
  onRefreshNow,
  refreshBusyLabel = null,
  onSetRefreshPolicy,
  schema = null,
  onRetrySchema,
}) => {
  const ownSchema = schema && schema.datasetId === dataset.id ? schema : null;
  // A viewer sees the schedule and the refresh, disabled; the page's note says why.
  const { canChange } = useProjectPermissions(dataset.projectId);
  return (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-6 flex-1 overflow-auto">
      {/* First: whether queries read it yet. The Copy ID below is the row's newest
          copy, which is not what queries read until a rebuild that includes it is promoted. */}
      <DatasetReachLine dataset={dataset} testId="dataset-reach"
        className="md:col-span-3 border border-border rounded px-3 py-2 bg-muted/10" />
      {/* Left Metadata Pane */}
      <div className="md:col-span-1 space-y-4 border-b md:border-b-0 md:border-r border-border/40 pb-6 md:pb-0 md:pr-6 overflow-y-auto">
        <div className="space-y-1.5">
          <div className="text-[10px] text-muted-foreground uppercase">Dataset ID</div>
          <div className="text-xs text-foreground font-mono bg-muted/20 px-2.5 py-1.5 rounded border border-border/50 select-all">{dataset.id}</div>
        </div>
        <div className="space-y-1.5">
          <div className="text-[10px] text-muted-foreground uppercase">Identifier</div>
          <div className="text-xs text-foreground font-semibold font-mono select-all" data-testid="dataset-overview-identifier">{dataset.name}</div>
          <div className="text-[10px] text-muted-foreground font-mono leading-relaxed">
            Fixed at registration: its classes and properties are named from it.
          </div>
        </div>
        <div className="space-y-1.5">
          <div className="text-[10px] text-muted-foreground uppercase">Label</div>
          <div className="text-xs text-foreground" data-testid="dataset-overview-label">
            {dataset.displayLabel ?? <span className="text-muted-foreground italic font-mono">none — the identifier is shown</span>}
          </div>
        </div>
        <div className="space-y-1.5">
          <div className="text-[10px] text-muted-foreground uppercase">Description</div>
          <div className="text-xs text-muted-foreground font-mono whitespace-pre-wrap">{dataset.description || 'No description provided.'}</div>
        </div>
        <div className="space-y-1.5">
          <div className="text-[10px] text-muted-foreground uppercase">Associated Project</div>
          <div className="text-xs text-foreground flex items-center gap-1.5 font-mono">
            <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: dataset.projectColor }} />
            {dataset.projectName}
          </div>
        </div>
        <div className="space-y-1.5">
          <div className="text-[10px] text-muted-foreground uppercase">Source Repository</div>
          <div className="text-xs text-foreground font-mono">{dataset.repoName}</div>
        </div>
        <div className="space-y-1.5">
          <div className="text-[10px] text-muted-foreground uppercase">Repository Type</div>
          <div className="text-xs text-foreground font-mono">
            <OChip label={REPOSITORY_KIND_SHORT[dataset.repoType]} type="class" />
          </div>
        </div>
        <div className="space-y-1.5">
          <div className="text-[10px] text-muted-foreground uppercase">Access</div>
          <div className="text-xs text-foreground font-mono flex items-center gap-2" data-testid="dataset-access">
            <AccessBadge mode={dataset.accessMode} />
          </div>
          <div className="text-[10px] text-muted-foreground font-mono leading-relaxed">{accessNote(dataset.accessMode)}</div>
        </div>
        <div className="space-y-1.5">
          <div className="text-[10px] text-muted-foreground uppercase">Copy ID</div>
          <div className="text-xs text-foreground font-mono">
            {dataset.snapshotId ? (
              <span className="text-success font-bold bg-success/10 border border-success/25 px-2 py-0.5 rounded text-[10px]">{dataset.snapshotId}</span>
            ) : (
              <span className="text-muted-foreground italic text-[10px]">
                {dataset.accessMode === 'LIVE' ? 'none — read live' : 'none'}
              </span>
            )}
          </div>
        </div>
        {/* Only when the parent can actually act — a control that reports a policy it cannot change
            is worse than no control. */}
        {refreshReady && onRefreshNow && onSetRefreshPolicy && (
          <DatasetFreshness
            policy={refreshPolicy}
            accessMode={dataset.accessMode}
            onRefreshNow={onRefreshNow}
            onSetPolicy={onSetRefreshPolicy}
            busyLabel={refreshBusyLabel}
            disabled={!canChange}
            disabledNoteId={canChange ? undefined : DATASET_READ_ONLY_NOTE}
            pendingVersion={dataset.pendingVersion ?? null}
            // Only an upload has a file to replace (J2-F23); a live dataset has no copy at all.
            uploadVersion={dataset.accessMode === 'SNAPSHOT'
              ? <UploadVersionControl dataset={dataset} busyLabel={refreshBusyLabel} />
              : null}
          />
        )}
      </div>

      {/* Right: the source schema bootstrap extracted (J2-F13). It used to read Dataset.columns,
          a wire field the backend never sent, so every dataset said "No schema properties stored". */}
      <div className="md:col-span-2 flex flex-col min-h-0 text-foreground" data-testid="dataset-source-schema">
        <h3 className="text-[10px] text-muted-foreground uppercase mb-2 shrink-0">Source schema</h3>
        {!ownSchema || ownSchema.status === 'loading' ? (
          <div className="p-8 border border-dashed border-border rounded flex-1 text-center text-xs text-muted-foreground">
            Loading the source schema…
          </div>
        ) : ownSchema.status === 'error' ? (
          <div role="alert" className="flex flex-col items-center justify-center gap-2 p-8 border border-dashed border-border rounded flex-1 text-center text-xs text-foreground">
            <AlertTriangle size={18} className="text-warning" aria-hidden="true" />
            <div>Could not load the source schema: {ownSchema.message}</div>
            {onRetrySchema && (
              <button type="button" onClick={onRetrySchema}
                className="rounded border border-border px-3 py-1 text-[11px] uppercase tracking-wider hover:bg-muted/20">
                Retry
              </button>
            )}
          </div>
        ) : ownSchema.columns.length > 0 ? (
          <>
          <Table
            caption="Source schema properties"
            className="font-mono"
            scrollBoxClassName="border border-border rounded flex-1"
            columns={SCHEMA_COLUMNS}
            rows={ownSchema.columns}
            rowKey={(col) => col.iri}
            renderCell={{
              className: (col) => <span className="text-muted-foreground">{col.className}</span>,
              // The property's IRI on hover, where the name it shortens is.
              property: (col) => <span className="text-foreground font-semibold select-text" title={col.iri}>{col.property}</span>,
              datatype: (col) => col.datatype
                ? <OChip label={col.datatype} type="datatype" />
                : <span className="text-muted-foreground">type not recorded</span>,
            }}
          />
          {/* A CSV column is recorded as text whatever its values look like, so the Profile tab's
              type can differ; without this, three types for one column read as a contradiction. */}
          <p className="mt-2 text-[11px] text-muted-foreground" data-testid="dataset-schema-types-note">
            Queries read each column as its recorded type. The Profile tab shows the type detected in the data, which can differ.
          </p>
          </>
        ) : (
          <div className="flex flex-col items-center justify-center p-8 border border-dashed border-border rounded flex-1 text-center text-xs text-muted-foreground space-y-2">
            <ShieldAlert size={20} className="text-muted-foreground opacity-60" aria-hidden="true" />
            <div>{noSchemaReason(dataset.bootstrapStatus)}</div>
          </div>
        )}
      </div>
    </div>
  );
};
