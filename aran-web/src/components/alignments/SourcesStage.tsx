import React, { useEffect, useId, useRef } from 'react';
import { AlertCircle, Check, Database } from 'lucide-react';
import { CmdHeader } from '@/components/CmdHeader';
import { DatasetPickHint, type DatasetPickState } from '@/components/alignments/DatasetPickHint';
import { Table, type TableColumn } from '@/components/ui/Table';
import type { Dataset, DatasetReach, ModelSource } from '@/services/types';
import { useReadOnly } from '@/hooks/useProjectPermissions';
import { BatchOutcomes } from '@/components/ui/BatchOutcomes';
import { hasSchema, modelEnrolRows, modelEnrolSummary, type ModelEnrolOutcome } from '@/lib/modelEnrolment';

/**
 * Stage 1 — Enroll: which of the project's datasets this model compiles (UI audit J4-F15, J4-F14).
 *
 * Enrolment is a decision, made here or with "Enroll in model" beside a schema in Align — never a
 * side effect of looking. Picking the live `orders` table only to browse it used to enrol it, and
 * every rebuild then profiled production and re-verified its wrapper against the remote. Each row
 * says what being in the model means for that dataset (its source classes, its edited wrappers),
 * and removing one goes through the confirmation that names what it discards.
 *
 * Several can be ticked and enrolled at once. Nothing is ticked for the person: every enrolled
 * source is read, profiled and re-checked at each rebuild, so each one is still chosen.
 */
interface SourcesStageProps {
  datasets: Array<Dataset & { repoName: string }>;
  sources: ModelSource[];
  /** A dataset id that is being enrolled right now. */
  enrolling: ReadonlySet<string>;
  onEnrol: (datasetId: string) => void;
  onRemove: (datasetId: string) => void;
  onBrowse: (datasetId: string) => void;
  /** The model could not be read: the enrolled set is unknown, never shown as "none". */
  modelError: string | null;
  /** The model has been read at least once; until then no row claims "Not enrolled". */
  modelRead: boolean;
  /** A failed enrol or un-enrol, said here beside the list it concerns (J4-F14). */
  actionError: string | null;
  /**
   * What the project's dataset list may claim (J4-F24): `pick` when it holds rows; otherwise
   * loading, failed or truly empty — a failed read is never "no datasets yet" or "0 in the project".
   */
  listState: DatasetPickState;
  /** The datasets ticked for "Enroll selected". */
  selected: ReadonlySet<string>;
  onSelectedChange: (next: ReadonlySet<string>) => void;
  /** The last "Enroll selected" run, one outcome per dataset; null before one. */
  enrolRun: ModelEnrolOutcome[] | null;
  enrollingMany: boolean;
  /** Enrol these, in this order. */
  onEnrolSelected: (datasetIds: string[]) => void;
  onOpenCompile: () => void;
}

/** One dataset of the list: the project's, or one enrolled that the list does not show. */
interface EnrolRow {
  id: string;
  name: string;
  /** Its repository, or why an unlisted row has no name. */
  repo: string;
  /** Its source classes in the model; none means not enrolled. */
  sources: ModelSource[];
  /** Its bootstrap left a schema to enrol (a listed dataset only). */
  hasSchema: boolean;
  /** Whether queries read it yet (a listed dataset only). */
  reach?: DatasetReach | null;
}

/**
 * Whether the ACTIVE schema holds it, beside its enrolment: enrolling changes nothing queries read
 * until a rebuild that includes it is promoted. Nothing when the list did not say.
 */
function ActiveSchemaNote({ reach, name }: { reach: DatasetReach | null | undefined; name: string }) {
  if (!reach || reach.state === 'UNKNOWN') return null;
  const live = reach.state === 'LIVE' || reach.state === 'LIVE_OLDER_COPY' || reach.state === 'LIVE_LEAVING';
  return (
    <span className="text-muted-foreground" data-testid={`align-sources-active-${name}`}>
      {live ? ` · in v${reach.versionNumber}` : ' · not in the active schema yet'}
    </span>
  );
}

const SELECT_COLUMN: TableColumn<EnrolRow> = { key: 'select', label: '', srLabel: 'Select' };

const COLUMNS: TableColumn<EnrolRow>[] = [
  { key: 'dataset', label: 'Dataset', sortValue: (d) => d.name },
  { key: 'enrolment', label: 'In this model' },
  { key: 'actions', label: '', srLabel: 'Actions', align: 'right', sticky: 'right' },
];

export const SourcesStage: React.FC<SourcesStageProps> = ({
  datasets, sources, enrolling, onEnrol, onRemove, onBrowse, modelError, modelRead, actionError, listState,
  selected, onSelectedChange, enrolRun, enrollingMany, onEnrolSelected, onOpenCompile,
}) => {
  const readOnly = useReadOnly();
  const ids = useId();
  const selectAllRef = useRef<HTMLInputElement>(null);
  const enrolmentKnown = !modelError && modelRead;
  const enrolledIds = new Set(sources.map((s) => s.datasetId));
  // Enrolled datasets the project's list does not show (another project's, or a list that failed)
  // are still in the model — they are listed, never silently dropped.
  const unlisted = [...enrolledIds].filter((id) => !datasets.some((d) => d.id === id));
  // Why such a row has no name: a list that was read in full does not hold it; one that failed or
  // is loading cannot say (review 2 of C2).
  const unlistedWhy = listState === 'error' ? 'name unknown — the dataset list could not be read'
    : listState === 'loading' ? 'name unknown — the dataset list is still loading'
      : 'not in this project’s list';
  // The counts say only what was read: a list that failed or is still loading has no count, and a
  // model that could not be read has no enrolled set.
  const enrolledCount = modelError ? 'enrollment unknown'
    : !modelRead ? 'reading the model' : `${enrolledIds.size} enrolled`;
  const projectCount = listState === 'loading' ? 'project’s datasets loading'
    : listState === 'error' ? 'project’s datasets unread'
      : `${datasets.length} in the project`;
  const rows: EnrolRow[] = [
    ...datasets.map((d) => ({ id: d.id, name: d.name, repo: d.repoName, hasSchema: hasSchema(d), reach: d.reach })),
    ...unlisted.map((id) => ({ id, name: id.slice(0, 8), repo: unlistedWhy, hasSchema: false })),
  ].map((d) => ({ ...d, sources: sources.filter((s) => s.datasetId === d.id) }));

  // An unread model offers no selection: "not enrolled" would be a guess.
  const pickable = enrolmentKnown ? rows.filter((r) => r.sources.length === 0 && r.hasSchema) : [];
  const picked = pickable.filter((r) => selected.has(r.id));
  const allState = picked.length === 0 ? 'none' : picked.length === pickable.length ? 'all' : 'some';
  const offerSelection = enrolmentKnown && rows.some((r) => r.sources.length === 0);
  const selectDisabled = enrollingMany || !!readOnly.reason;
  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = allState === 'some';
  }, [allState, offerSelection]);
  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onSelectedChange(next);
  };
  const toggleAll = () => onSelectedChange(allState === 'all' ? new Set() : new Set(pickable.map((r) => r.id)));
  const runEnrolled = enrolRun?.filter((o) => o.status === 'enrolled').length ?? 0;
  const runFailed = enrolRun?.some((o) => o.status === 'failed') ?? false;

  return (
    <div className="flex flex-col rounded-md border border-border bg-card overflow-hidden" data-testid="align-sources">
      <CmdHeader
        command="Datasets this project’s schema is built from"
        right={<span className="text-[10px] text-muted-foreground" data-testid="align-sources-counts">{enrolledCount} · {projectCount}</span>}
      />
      <p className="px-4 py-2 text-[11.5px] text-muted-foreground border-b border-border/50">
        A rebuild reads every enrolled source — its schema, and its data for profiling and wrapper checks.
        Browsing a schema in Align does not enroll it.
      </p>
      {modelError && (
        <p role="alert" className="px-4 py-2 text-[11.5px] text-error flex items-center gap-1.5">
          <AlertCircle size={12} aria-hidden="true" /> The model could not be read, so what is enrolled is unknown: {modelError}
        </p>
      )}
      {actionError && (
        <p role="alert" data-testid="align-unenrol-error" className="px-4 py-2 text-[11.5px] text-error flex items-center gap-1.5">
          <AlertCircle size={12} aria-hidden="true" /> {actionError}
        </p>
      )}
      {offerSelection && (
        <div className="flex flex-wrap items-center gap-3 px-4 py-2 border-b border-border/50" data-testid="align-sources-selection">
          <label className="flex items-center gap-2 text-[11.5px] text-muted-foreground">
            <input
              ref={selectAllRef}
              type="checkbox"
              data-testid="align-sources-select-all"
              checked={allState === 'all'}
              disabled={selectDisabled || pickable.length === 0}
              onChange={toggleAll}
              {...readOnly.props}
              className="accent-primary"
            />
            All {pickable.length} ready to enroll
          </label>
          <button
            type="button"
            data-testid="align-sources-enrol-selected"
            onClick={() => onEnrolSelected(picked.map((r) => r.id))}
            disabled={picked.length === 0 || enrollingMany}
            {...readOnly.props}
            className="h-7 px-2.5 rounded border border-primary/40 bg-primary/10 text-primary text-[11px] font-semibold hover:bg-primary/20 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {enrollingMany ? 'Enrolling…' : `Enroll selected (${picked.length})`}
          </button>
        </div>
      )}
      {enrolRun && (
        <div className="px-4 py-2 border-b border-border/50">
          <BatchOutcomes
            testId="align-enrol-results"
            rowTestIdPrefix="align-enrol-result-"
            rows={modelEnrolRows(enrolRun)}
            summary={
              <>
                {modelEnrolSummary(enrolRun)}
                {!enrollingMany && runEnrolled > 0 && (
                  <>
                    . A rebuild compiles {runFailed ? 'the enrolled ones' : 'them'}: open{' '}
                    <button type="button" data-testid="align-enrol-open-compile" onClick={onOpenCompile}
                      className="underline text-primary hover:no-underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm">
                      Compile · Promote
                    </button>.
                  </>
                )}
              </>
            }
          />
        </div>
      )}
      <span id={`${ids}-enrolled`} hidden>Already enrolled in this model.</span>
      <span id={`${ids}-no-schema`} hidden>No schema yet: its bootstrap has not finished or failed.</span>
      {datasets.length === 0 && unlisted.length === 0 ? (
        <div className="p-4 text-center" data-testid="align-sources-empty" data-state={listState}>
          <DatasetPickHint state={listState} />
        </div>
      ) : (
        <Table
          caption="The project’s datasets and whether this model compiles them"
          className="min-w-[32rem]"
          columns={offerSelection ? [SELECT_COLUMN, ...COLUMNS] : COLUMNS}
          rows={rows}
          rowKey={(d) => d.id}
          getRowTestId={(d) => `align-sources-row-${d.name}`}
          getRowAttributes={(d) => ({ 'data-enrolled': d.sources.length > 0 || undefined })}
          renderCell={{
            select: (d) => {
              const enrolled = d.sources.length > 0;
              const canPick = !enrolled && d.hasSchema;
              return (
                <input
                  type="checkbox"
                  data-testid={`align-sources-select-${d.name}`}
                  aria-label={`Select ${d.name}`}
                  checked={canPick && selected.has(d.id)}
                  disabled={!canPick || selectDisabled}
                  onChange={() => toggle(d.id)}
                  aria-describedby={canPick ? undefined : `${ids}-${enrolled ? 'enrolled' : 'no-schema'}`}
                  {...readOnly.props}
                  className="accent-primary"
                />
              );
            },
            dataset: (d) => (
              <>
                <div className="flex items-center gap-2 font-mono">
                  <Database size={12} className="text-muted-foreground shrink-0" aria-hidden="true" />
                  <span className="font-semibold text-foreground select-text">{d.name}</span>
                </div>
                <div className="text-[10.5px] text-muted-foreground pl-5">{d.repo}</div>
              </>
            ),
            enrolment: (d) => {
              const enrolled = d.sources.length > 0;
              const edited = d.sources.filter((r) => r.wrapperEdited).length;
              return (
                <span className="text-[11.5px]">
                  {modelError ? (
                    <span className="text-warning" data-testid={`align-sources-unknown-${d.name}`}>
                      Unknown — the model could not be read
                    </span>
                  ) : !modelRead ? (
                    <span className="text-muted-foreground">Reading the model…</span>
                  ) : enrolled ? (
                    <span className="inline-flex items-center gap-1 text-success">
                      <Check size={11} aria-hidden="true" />
                      Enrolled — {d.sources.length} source class{d.sources.length === 1 ? '' : 'es'}
                      {edited > 0 ? `, ${edited} edited wrapper${edited === 1 ? '' : 's'}` : ''}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">Not enrolled</span>
                  )}
                  {!modelError && modelRead && <ActiveSchemaNote reach={d.reach} name={d.name} />}
                </span>
              );
            },
            actions: (d) => (
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  data-row-primary
                  onClick={() => onBrowse(d.id)}
                  className="h-7 px-2.5 rounded border border-border text-[11px] hover:border-primary hover:text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  aria-label={`Browse ${d.name} in Align`}
                >
                  Browse
                </button>
                {!enrolmentKnown ? null : d.sources.length > 0 ? (
                  <button
                    type="button"
                    data-testid={`align-sources-remove-${d.name}`}
                    onClick={() => onRemove(d.id)}
                    {...readOnly.props}
                    className="h-7 px-2.5 rounded border border-error/30 text-error text-[11px] hover:bg-error/10 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label={`Remove ${d.name} from this model`}
                  >
                    Remove…
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid={`align-sources-enrol-${d.name}`}
                    onClick={() => onEnrol(d.id)}
                    disabled={enrolling.has(d.id) || !!modelError}
                    {...readOnly.props}
                    className="h-7 px-2.5 rounded border border-primary/40 bg-primary/10 text-primary text-[11px] font-semibold hover:bg-primary/20 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label={`Enroll ${d.name} in this model`}
                  >
                    {enrolling.has(d.id) ? 'Enrolling…' : 'Enroll'}
                  </button>
                )}
              </div>
            ),
          }}
        />
      )}
    </div>
  );
};
