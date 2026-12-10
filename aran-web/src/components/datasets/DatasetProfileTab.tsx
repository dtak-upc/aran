import React, { useMemo, useState } from 'react';
import { AlertTriangle, Info, Loader2, RefreshCw, ShieldAlert, Sparkles } from 'lucide-react';
import { OChip } from '@/components/OChip';
import { InfoTip } from '@/components/InfoTip';
import { Table, type TableColumn } from '@/components/ui/Table';
import { CONCEPTS } from '@/lib/concepts';
import type { ProfileGroup, StoredColumnProfile } from '@/services/types';
import { formatCount, formatDecimal, formatEstimate, formatPercent } from '@/lib/format';
import {
  emptyGenerationNote, filterOverview, keyEvidenceNote, leftOut, overviewRows,
  runSummaryLine, subjectLabel, type OverviewRow, type ProfileLoad,
} from './profileModel';
import { readOnlyProps } from '@/lib/projectAccess';
import { DATASET_READ_ONLY_NOTE } from './types';

interface DatasetProfileTabProps {
  /** The dataset the tab is showing. A `load` for any other dataset is not rendered (J3-F8). */
  datasetId: string;
  /** The stored profile (J3-F1), read from `GET …/datasets/{id}/profiles`. */
  load: ProfileLoad | null;
  /** A profiling run for THIS dataset is in flight. */
  running: boolean;
  /** Columns the last run for this dataset could not profile, with freyja's reason (J3-F9). */
  runErrors: Record<string, string> | null;
  hasSnapshot: boolean;
  /**
   * The dataset is read live from its source (a federated table, an Iceberg table, an object
   * read in place), so it has no stored snapshot BY DESIGN — which is not a failure and must not
   * read as one (UI audit J3-F11).
   */
  readsLive?: boolean;
  onRunProfiling: () => void;
  onRetry: () => void;
  /**
   * The sentence saying the last bootstrap, import or refresh did not profile, and why
   * (`profilingSkipped`), or null. Without it an empty tab could only guess at the cause.
   */
  profilingSkipped?: string | null;
  /**
   * The profiling job's own card, when one is running or failed (J3-F7): its real stages in place
   * of a scripted narration, and its failure kept on screen with a Retry.
   */
  activity?: React.ReactNode;
  /** Why the caller may not profile (a viewer's sentence); null when they may. */
  readOnlyReason?: string | null;
}

function Row({ label, value, tone }: { label: string; value: React.ReactNode; tone?: 'warn' }) {
  return (
    <div className="flex justify-between py-1">
      <span className="text-muted-foreground">{label}</span>
      <span className={`font-bold ${tone === 'warn' ? 'text-error' : 'text-foreground'}`}>{value}</span>
    </div>
  );
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="border border-border bg-card rounded p-4 font-mono space-y-2">
      <h3 className="font-mono text-[10px] font-bold text-primary uppercase border-b border-border/50 pb-1.5 tracking-wider">{title}</h3>
      <div className="divide-y divide-border/20 text-[11px] pt-1.5">{children}</div>
    </div>
  );
}

/**
 * One column's metrics. A HARVESTED row carries the catalog's distinct-count estimate and a
 * derived uniqueness and nothing else — every other field is a structural zero, and a zero is not
 * "no evidence" to a reader (ColumnProfile.measuredOverSnapshotRows' javadoc) — so only what the
 * catalog actually said is shown, marked as an estimate.
 */
function ColumnMetrics({ group, col }: { group: ProfileGroup; col: StoredColumnProfile }) {
  if (group.subject === 'HARVESTED') {
    return (
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card title="Catalog estimates">
          <Row label="Distinct values (est.)" value={formatEstimate(col.cardinality)} />
          <Row label="Uniqueness (derived)" value={formatPercent(col.uniqueness, 2)} />
          <Row label="Null fraction" value={formatPercent(col.incompleteness, 2)} />
        </Card>
        <div className="text-[11px] text-muted-foreground leading-relaxed font-mono self-center">
          The source database's statistics carry no value distribution, lengths or common values, so
          none are shown.
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card title="Cardinality & information">
          <Row label="Cardinality count" value={formatCount(col.cardinality)} />
          <Row label="Entropy (bits)" value={formatDecimal(col.entropy, 4)} />
          <Row label="Uniqueness ratio" value={formatPercent(col.uniqueness, 2)} />
          <Row label="Incompleteness (nulls)" value={formatPercent(col.incompleteness, 2)} />
        </Card>
        <Card title="Frequency & distribution">
          <Row label="Constancy" value={formatPercent(col.constancy, 2)} />
          <Row label="Average frequency" value={formatDecimal(col.frequencyAvg)} />
          <Row label="Frequency bounds" value={`[${formatCount(col.frequencyMin)} – ${formatCount(col.frequencyMax)}]`} />
          <Row label="Frequency std dev" value={formatDecimal(col.frequencySd)} />
        </Card>
        <Card title="Text boundaries & lengths">
          <Row label="First value (lowercased)" value={<span className="max-w-[150px] truncate inline-block align-bottom">{col.firstWord ?? '—'}</span>} />
          <Row label="Last value (lowercased)" value={<span className="max-w-[150px] truncate inline-block align-bottom">{col.lastWord ?? '—'}</span>} />
          <Row label="Average word length" value={`${formatDecimal(col.lenAvgWord)} chars`} />
          <Row label="Word length range" value={`[${formatCount(col.lenMinWord)} – ${formatCount(col.lenMaxWord)}] chars`} />
        </Card>
        <Card title="Words & flags">
          {/* No "Empty column" row: a column with no value at all gets no profile (it is listed
              under "left out"), so a stored profile's flag was always "no" — a row that could only
              ever contradict the "(column is empty)" line beside it (J3-F10). */}
          <Row label="Binary column" value={col.binaryColumn ? 'yes' : 'no'} />
          <Row label="Average words per value" value={formatDecimal(col.wordsCntAvg)} />
          <Row label="Total words" value={formatCount(col.numberWords)} />
        </Card>
      </div>
      <div className="border border-border bg-muted/5 rounded p-4 font-mono space-y-3">
        <h3 className="font-mono text-[10px] font-bold text-primary uppercase border-b border-border/50 pb-1.5 tracking-wider">
          Most common values
        </h3>
        {col.commonValues && col.commonValues.length > 0 ? (
          <div className="flex flex-wrap gap-1.5 pt-1">
            {col.commonValues.map((val, vidx) => (
              <span key={vidx} className="text-[10px] font-semibold bg-success/10 text-success border border-success/20 rounded px-2.5 py-1 select-text">
                {val === '' ? <span className="italic font-medium">[blank]</span> : val}
              </span>
            ))}
          </div>
        ) : (
          <div className="text-xs text-muted-foreground py-2 italic text-center">No common values were recorded.</div>
        )}
      </div>
    </div>
  );
}

/** A 0–1 share as a number and a bar. The number is the information; the bar only helps the eye scan a column of them. */
function ShareCell({ value, tone }: { value: number | null; tone?: 'warn' }) {
  if (value === null) return <>—</>;
  const pct = Math.max(0, Math.min(1, value)) * 100;
  return (
    <span className="inline-flex items-center gap-2 justify-end">
      <span className={tone === 'warn' ? 'text-warning font-semibold' : undefined}>{formatPercent(value, 2)}</span>
      <span aria-hidden="true" className="inline-block h-1.5 w-12 rounded bg-border/40 overflow-hidden">
        <span className={`block h-full ${tone === 'warn' ? 'bg-warning' : 'bg-primary/70'}`} style={{ width: `${pct}%` }} />
      </span>
    </span>
  );
}

/**
 * The generation on screen: its run's facts, the columns left out, an overview grid of every
 * column, and the detail of the one picked (J3-F10).
 *
 * The grid comes first because the question a person opens a profile with is "which column is it?"
 * — the join key, the empty one, the one with the odd values — and sixteen metrics for each of
 * thirty columns, one click apiece, is no way to ask it. The first column is picked on open, so the
 * detail below the grid is never blank. Exemplars: Dataiku's Explore tab, Databricks' Data Profile,
 * Snowsight's column statistics (all show every column at once, detail on demand).
 */
function ProfileOverview({
  groups, running, runErrors, hasSnapshot, onRunProfiling, readOnlyReason = null,
}: {
  readOnlyReason?: string | null;
  groups: ProfileGroup[];
  running: boolean;
  runErrors: Record<string, string> | null;
  hasSnapshot: boolean;
  onRunProfiling: () => void;
}) {
  const [groupIdx, setGroupIdx] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);
  const [filter, setFilter] = useState('');

  const group = groups[Math.min(groupIdx, groups.length - 1)];
  const note = keyEvidenceNote(group);
  const rows = useMemo(() => overviewRows(group), [group]);
  const shown = filterOverview(rows, filter);
  const selected = rows.find((r) => r.key === picked) ?? rows[0] ?? null;
  const left = leftOut(group.run, group.subject === 'SNAPSHOT' ? runErrors : null);
  const emptyNote = emptyGenerationNote(group);
  const freshFailures = group.subject === 'SNAPSHOT' && Object.keys(runErrors ?? {}).length > 0;

  const columns: TableColumn<OverviewRow>[] = [
    { key: 'name', label: 'Column', sortValue: (r) => r.name },
    { key: 'type', label: 'Detected type', sortValue: (r) => r.type },
    { key: 'distinct', label: group.subject === 'HARVESTED' ? 'Distinct (est.)' : 'Distinct', num: true, align: 'right', sortValue: (r) => r.distinct },
    { key: 'uniqueness', label: 'Unique', num: true, align: 'right', sortValue: (r) => r.uniqueness },
    // The share of NULLs (`incompleteness`) — not of blank strings, which are values: headed
    // "Empty", a column of '' read 0 % beside its "[blank]" example (Tier D review).
    { key: 'nulls', label: 'Null', num: true, align: 'right', sortValue: (r) => r.nulls },
    { key: 'top', label: 'Most common (lowercased)', sortValue: (r) => r.top },
    { key: 'avgLength', label: 'Avg length', num: true, align: 'right', sortValue: (r) => r.avgLength },
  ];

  const renderCell: Record<string, (r: OverviewRow) => React.ReactNode> = {
    name: (r) => (
      <span className="inline-flex items-center gap-2">
        <button
          type="button"
          data-row-primary
          data-testid={`dataset-profile-column-${r.name}`}
          aria-pressed={r === selected}
          onClick={() => setPicked(r.key)}
          className={`rounded px-1.5 py-0.5 font-mono font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
            r === selected ? 'bg-primary/10 text-primary' : 'text-foreground hover:text-primary'
          }`}
        >
          {r.name}
        </button>
        {r.keyCandidate && (
          <span
            data-testid={`dataset-profile-key-${r.name}`}
            title="Every value is different and none is missing, measured exactly: worth trying as a join key."
            className="rounded border border-success/30 px-1.5 py-0.5 text-[9px] uppercase tracking-wider text-success"
          >
            key candidate
          </span>
        )}
      </span>
    ),
    type: (r) => <span className="text-muted-foreground">{r.type}</span>,
    distinct: (r) => (r.estimated ? formatEstimate(r.distinct) : formatCount(r.distinct)),
    uniqueness: (r) => <ShareCell value={r.uniqueness} />,
    nulls: (r) => <ShareCell value={r.nulls} tone={r.mostlyEmpty ? 'warn' : undefined} />,
    top: (r) => (r.top === null ? '—' : (
      <span className="inline-block max-w-[16rem] truncate align-bottom select-text" title={r.top === '' ? undefined : r.top}>
        {r.top === '' ? <span className="italic">[blank]</span> : r.top}
      </span>
    )),
    avgLength: (r) => (r.avgLength === null ? '—' : formatDecimal(r.avgLength, 1)),
  };

  return (
    <div className="flex-1 flex flex-col gap-3 min-h-0 overflow-auto">
      {/* Which generation, whether it is key evidence, and the one action. */}
      <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Profiled</span>
        {/* Toggle buttons, as the column grid below: each is a Tab stop answering to
            Enter/Space. role="radio" would promise arrow-key movement it did not have. */}
        <div role="group" aria-label="Which stored profile to show" className="flex flex-wrap gap-1">
          {groups.map((g, i) => (
            <button
              key={`${g.subject}:${g.classIri ?? ''}`}
              type="button"
              aria-pressed={g === group}
              data-testid={`dataset-profile-group-${g.subject}`}
              onClick={() => { setGroupIdx(i); setPicked(null); setFilter(''); }}
              className={`px-2.5 py-1 rounded border transition-colors ${g === group
                ? 'border-primary/50 bg-primary/10 text-primary'
                : 'border-border text-muted-foreground hover:text-foreground'}`}
            >
              {subjectLabel(g)}
              {!g.keyEvidence && <span className="text-[9px] text-muted-foreground"> · not key evidence</span>}
            </button>
          ))}
        </div>
        <span
          className={`text-[9px] uppercase tracking-wider px-1.5 py-0.5 rounded border ${group.keyEvidence
            ? 'border-success/30 text-success'
            : 'border-warning/40 text-warning'}`}
          title={note ?? 'Freyja measured these columns exactly; the planner may take a unique column here as a key.'}
        >
          {group.keyEvidence ? 'key evidence' : 'not key evidence'}
        </span>
        <div className="flex-1" />
        {hasSnapshot && (
          <button
            type="button"
            data-testid="dataset-refresh-profile"
            disabled={running}
            onClick={onRunProfiling}
            title="Profile the dataset's snapshot again. Replaces the stored snapshot profile; the other generations are untouched."
            {...readOnlyProps(readOnlyReason, DATASET_READ_ONLY_NOTE)}
            className="flex items-center gap-1.5 rounded border border-border px-2.5 py-1 text-[11px] text-foreground hover:bg-muted/20 disabled:opacity-50"
          >
            <RefreshCw size={11} className={running ? 'animate-spin' : ''} aria-hidden="true" />
            {running ? 'Profiling…' : 'Refresh profile'}
          </button>
        )}
      </div>
      {group.run && (
        <div data-testid="dataset-profile-run" className="font-mono text-[11px] text-muted-foreground">
          {runSummaryLine(group.run)}
        </div>
      )}
      {note && <div className="text-[11px] font-mono text-muted-foreground">{note}</div>}

      {(left.failed.length > 0 || left.excluded.length > 0) && (
        <div className="space-y-2" data-testid="dataset-profile-left-out">
          {left.failed.length > 0 && (
            // An alert only for a failure a run just reported: the same list on every later open of
            // the tab is a standing fact, not news.
            <div
              role={freshFailures ? 'alert' : undefined}
              className="border border-warning/40 bg-warning/10 rounded px-3 py-2 text-[11px] font-mono text-foreground space-y-1"
              data-testid="dataset-profile-run-errors"
            >
              <div className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle size={12} className="text-warning" aria-hidden="true" />
                {left.failed.length} column{left.failed.length === 1 ? '' : 's'} could not be profiled; nothing is stored for {left.failed.length === 1 ? 'it' : 'them'}.
              </div>
              <ul className="pl-5 list-disc">
                {left.failed.map((n) => <li key={n.column}><span className="font-semibold">{n.column}</span> — {n.reason}</li>)}
              </ul>
            </div>
          )}
          {left.excluded.length > 0 && (
            <div
              className="border border-border bg-muted/10 rounded px-3 py-2 text-[11px] font-mono text-foreground space-y-1"
              data-testid="dataset-profile-excluded"
            >
              <div className="flex items-center gap-1.5 font-semibold">
                <Info size={12} className="text-muted-foreground" aria-hidden="true" />
                {left.excluded.length} column{left.excluded.length === 1 ? ' has' : 's have'} no profile: nothing to measure.
              </div>
              <ul className="pl-5 list-disc">
                {left.excluded.map((n) => <li key={n.column}><span className="font-semibold">{n.column}</span> — {n.reason}</li>)}
              </ul>
            </div>
          )}
        </div>
      )}

      {rows.length === 0 ? (
        <div data-testid="dataset-profile-empty-generation"
          className="border border-dashed border-border rounded px-4 py-6 text-center text-xs font-mono text-muted-foreground">
          {emptyNote ?? 'This generation stored no columns.'}
        </div>
      ) : (
        <div className="flex flex-col gap-4 min-h-0" data-testid="dataset-profile-metrics">
          <section aria-label="Column overview" data-testid="dataset-profile-overview" className="border border-border bg-card rounded">
            <div className="flex items-center gap-2 border-b border-border bg-muted/20 px-3 py-2">
              <span className="text-[9px] uppercase tracking-wider text-muted-foreground font-semibold flex items-center gap-1.5">
                Columns ({filter.trim() ? `${shown.length} of ${rows.length}` : rows.length})
                <InfoTip text={CONCEPTS.profiling} label="column profiling" />
              </span>
              <div className="flex-1" />
              <label htmlFor="dataset-profile-filter" className="sr-only">Filter columns by name</label>
              <input
                id="dataset-profile-filter"
                type="search"
                data-testid="dataset-profile-filter"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filter columns…"
                className="w-44 rounded border border-border bg-background px-2 py-1 font-mono text-[11px] text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
              />
            </div>
            {shown.length === 0 ? (
              <p role="status" className="px-3 py-4 text-center font-mono text-[11px] text-muted-foreground">
                No column is named like “{filter.trim()}”.
              </p>
            ) : (
              // One scroll box, the table's own: the headings stick to it, so the height bound has
              // to be on it too (Table's "Sticky header").
              <Table<OverviewRow>
                caption="Every profiled column, with its distinct values, uniqueness, share of NULLs (a blank string is a value, not a NULL), an example value and average length. Press a column name to see all its metrics below."
                columns={columns}
                rows={shown}
                rowKey={(r) => r.key}
                renderCell={renderCell}
                onRowClick={(r) => setPicked(r.key)}
                getRowTestId={(r) => `dataset-profile-row-${r.name}`}
                className="font-mono"
                stickyHeader
                scrollBoxClassName="max-h-72"
              />
            )}
          </section>

          {selected && (
            <section aria-label={`Metrics of ${selected.name}`} data-testid="dataset-profile-detail" className="flex flex-col gap-4">
              <div className="border border-border/80 bg-muted/15 rounded px-4 py-2.5 flex items-center justify-between font-mono shrink-0">
                <div className="text-xs font-bold text-foreground">
                  Column: <span className="text-success font-bold bg-success/10 px-2 py-0.5 rounded border border-success/20 select-text">{selected.name}</span>
                </div>
                <div className="text-[10px] text-muted-foreground uppercase flex items-center gap-2">
                  Physical type: <OChip label={selected.type} type="datatype" />
                </div>
              </div>
              <ColumnMetrics group={group} col={selected.col} />
            </section>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The Profile tab: the column profiles already stored for the dataset (J3-F1), one generation at
 * a time, and a way to refresh the snapshot's.
 *
 * It used to render only the result of a run it had started, and otherwise said "This dataset does
 * not have a cached column profile" — false for every bootstrapped dataset — then invited a run
 * that narrowed the stored evidence (J3-F2). Exemplars: Dataiku and Snowsight show a dataset's
 * stored statistics on open and offer "recompute" beside them, never a blank page in their place.
 */
const DatasetProfileTabBody: React.FC<Omit<DatasetProfileTabProps, 'activity'>> = ({
  datasetId,
  load,
  running,
  runErrors,
  hasSnapshot,
  readsLive = false,
  onRunProfiling,
  onRetry,
  profilingSkipped,
  readOnlyReason = null,
}) => {
  const own = load && load.datasetId === datasetId ? load : null;
  const failedColumns = Object.entries(runErrors ?? {});

  const runErrorsBanner = failedColumns.length > 0 && (
    <div role="alert" className="border border-warning/40 bg-warning/10 rounded px-3 py-2 text-[11px] font-mono text-foreground space-y-1" data-testid="dataset-profile-run-errors">
      <div className="flex items-center gap-1.5 font-semibold">
        <AlertTriangle size={12} className="text-warning" aria-hidden="true" />
        The last run could not profile {failedColumns.length} column{failedColumns.length === 1 ? '' : 's'}; nothing is stored for {failedColumns.length === 1 ? 'it' : 'them'}.
      </div>
      <ul className="pl-5 list-disc">
        {failedColumns.map(([col, reason]) => <li key={col}><span className="font-semibold">{col}</span> — {reason}</li>)}
      </ul>
    </div>
  );

  const skippedBanner = profilingSkipped && !running && (
    <div role="status" className="border border-warning/40 bg-warning/10 rounded px-3 py-2 text-[11px] font-mono text-foreground flex items-center gap-1.5" data-testid="dataset-profile-skipped">
      <AlertTriangle size={12} className="text-warning shrink-0" aria-hidden="true" />
      <span className="select-text break-words">{profilingSkipped}</span>
    </div>
  );

  if (!own || own.status === 'loading') {
    return (
      <div className="flex-1 flex items-center justify-center py-20 gap-2 text-muted-foreground text-xs font-mono" data-testid="dataset-profile-loading">
        <Loader2 size={16} className="animate-spin text-primary" aria-hidden="true" />
        Loading the stored profile…
      </div>
    );
  }

  if (own.status === 'error') {
    return (
      <div role="alert" className="flex-1 flex flex-col items-center justify-center p-12 gap-3 border border-dashed border-border rounded text-center text-xs font-mono text-foreground">
        <AlertTriangle size={20} className="text-warning" aria-hidden="true" />
        <div>Could not load the stored profile: {own.message}</div>
        <button type="button" onClick={onRetry}
          className="rounded border border-border px-3 py-1 text-[11px] uppercase tracking-wider hover:bg-muted/20">
          Retry
        </button>
      </div>
    );
  }

  const groups = own.groups;
  if (groups.length === 0) {
    return (
      <div className="flex-1 flex flex-col gap-3 min-h-0 overflow-auto">
        {skippedBanner}
        {runErrorsBanner}
        <div className="flex flex-col items-center justify-center p-12 border border-dashed border-border rounded flex-grow text-center text-xs text-muted-foreground space-y-4 font-mono">
          {running ? (
            <>
              <Loader2 size={24} className="animate-spin text-primary" aria-hidden="true" />
              <div role="status">Profiling the snapshot… this reads every column once.</div>
            </>
          ) : (
            <>
              <Sparkles size={32} className="text-muted-foreground opacity-55" aria-hidden="true" />
              <div className="max-w-md">
                No stored profile for this dataset yet. Bootstrap profiles each dataset just after
                it turns ready, so profiling may still be running — check again in a moment. If it
                stays empty, the profiling service was unreachable at the time.
              </div>
              <button
                type="button"
                data-testid="dataset-profile-recheck"
                onClick={onRetry}
                className="rounded border border-border px-3 py-1 text-[11px] uppercase tracking-wider text-foreground hover:bg-muted/20"
              >
                Check again
              </button>
              {hasSnapshot ? (
                <button
                  type="button"
                  data-testid="dataset-run-profiling"
                  onClick={onRunProfiling}
                  {...readOnlyProps(readOnlyReason, DATASET_READ_ONLY_NOTE)}
                  className="px-4 py-2 bg-primary hover:bg-primary/90 text-primary-foreground font-semibold rounded text-xs uppercase tracking-wider flex items-center gap-1.5 transition-colors disabled:opacity-50"
                >
                  <Sparkles size={12} aria-hidden="true" />
                  Run profiling
                </button>
              ) : readsLive ? (
                <div className="max-w-md text-[11px]" data-testid="dataset-profile-live">
                  This dataset is read live from its source. There is no stored copy to profile.
                </div>
              ) : (
                <div className="text-error italic text-[11px] bg-error/5 px-3 py-1.5 rounded border border-error/10 flex items-center gap-1.5" data-testid="dataset-profile-no-copy">
                  <ShieldAlert size={12} aria-hidden="true" />
                  This dataset has no stored copy yet, so there is nothing to profile.
                </div>
              )}
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <>
      {skippedBanner && <div className="mb-3 shrink-0">{skippedBanner}</div>}
      <ProfileOverview groups={groups} running={running} runErrors={runErrors} hasSnapshot={hasSnapshot} onRunProfiling={onRunProfiling} readOnlyReason={readOnlyReason} />
    </>
  );
};


/** The tab: the profiling job's card (UA4, J3-F7) above the stored evidence (UA3, J3-F1). */
export const DatasetProfileTab: React.FC<DatasetProfileTabProps> = ({ activity, ...rest }) => (
  <div className="flex-1 flex flex-col min-h-0 overflow-auto">
    {activity && <div className="mb-4 shrink-0" data-testid="dataset-profile-job">{activity}</div>}
    <DatasetProfileTabBody {...rest} />
  </div>
);
