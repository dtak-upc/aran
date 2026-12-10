import type { ProfileColumnNote, ProfileGroup, ProfileRunSummary, StoredColumnProfile } from '@/services/types';
import { formatAsOf, formatCount, formatDuration } from '@/lib/format';
import { localName } from '@/lib/iri';

/**
 * The Profile tab's model: what a run asks for, and how stored evidence reads back.
 *
 * Kept apart from the view so the rules are unit-tested without rendering.
 */

/** The `profile` operation a Profile-tab run submits. */
export function profilingRequest(dataset: { id: string; snapshotId?: string | null }) {
  return {
    operation: 'profile',
    parameters: {
      datasetId: dataset.id,
      snapshotId: dataset.snapshotId ?? '',
      // Bootstrap profiles with 'false' (DatasetService.runBootstrapPipeline). A run supersedes the
      // stored SNAPSHOT generation, so anything narrower silently deletes evidence (J3-F2).
      varcharOnly: 'false',
      maxConcurrentColumnQueries: '4',
    },
  };
}

/**
 * The stored profile as loaded for the open dataset. Carries the dataset it is FOR (J3-F8): a
 * response — or a run's completion — for a dataset the user has left must never render against
 * the one now open, and "loading" must never read as "no profile".
 */
export type ProfileLoad =
  | { datasetId: string; status: 'loading' }
  | { datasetId: string; status: 'error'; message: string }
  | { datasetId: string; status: 'ready'; groups: ProfileGroup[] };

/** What a generation measured, in the user's words. */
export function subjectLabel(group: Pick<ProfileGroup, 'subject' | 'classIri'>): string {
  const cls = group.classIri ? ` · ${localName(group.classIri)}` : '';
  switch (group.subject) {
    case 'SNAPSHOT': return 'Snapshot';
    case 'WRAPPER_OUTPUT': return `Wrapper output${cls}`;
    case 'FEDERATED_LIVE': return `Live source${cls}`;
    case 'HARVESTED': return 'Catalog statistics';
    default: return `${group.subject}${cls}`;
  }
}

/** Why a generation is not key evidence — the planner's rule, said where the numbers are read. */
export function keyEvidenceNote(group: Pick<ProfileGroup, 'subject' | 'keyEvidence'>): string | null {
  if (group.keyEvidence) return null;
  if (group.subject === 'HARVESTED') {
    return 'Estimates from the source database\'s own statistics (pg_stats). The planner uses them for row counts, never as proof that a column is unique.';
  }
  if (group.subject === 'FEDERATED_LIVE') {
    return 'Measured over the live source when the schema was compiled. Exact then, but the source keeps changing, so the planner never takes it as proof that a column is unique.';
  }
  return 'The planner never takes this generation as proof that a column is unique.';
}

/**
 * The per-column failures a run reported (`errors` in freyja's profile payload). A run can succeed
 * while some columns failed; those columns are not persisted, so without this they would silently
 * vanish from the tab (J3-F9).
 */
export function runErrorsOf(profileJson: string | undefined): Record<string, string> {
  if (!profileJson) return {};
  try {
    const parsed = JSON.parse(profileJson) as { errors?: Record<string, unknown> };
    const out: Record<string, string> = {};
    for (const [col, reason] of Object.entries(parsed.errors ?? {})) out[col] = String(reason);
    return out;
  } catch {
    return {};
  }
}

// ── The overview grid (UI Tier D4, J3-F10) ───────────────────────────────────────────────────
//
// Finding the column that could be a join key among thirty used to be thirty clicks through
// sixteen metrics each. One line per column answers it by reading: how many distinct values, how
// unique, how empty, an example, how long. Exemplars: Dataiku's Explore tab, Databricks' Data
// Profile and Snowsight's column statistics all show every column at once and put the detail
// behind a click.

/** A column's line in the overview grid. `col` is the full stored profile the detail panel shows. */
export interface OverviewRow {
  key: string;
  name: string;
  index: number;
  type: string;
  distinct: number | null;
  /** 0–1: distinct values over rows. */
  uniqueness: number | null;
  /** 0–1: the share of rows with no value. */
  nulls: number | null;
  /** The most frequent value — an example of what the column holds. */
  top: string | null;
  avgLength: number | null;
  /** Every value distinct and none missing, measured exactly: worth trying as a join key. */
  keyCandidate: boolean;
  /** At least half the rows have no value. */
  mostlyEmpty: boolean;
  /** The numbers are the source database's own estimates, not a measurement of the data. */
  estimated: boolean;
  col: StoredColumnProfile;
}

export const columnKey = (c: Pick<StoredColumnProfile, 'columnIndex' | 'columnName'>): string =>
  `${c.columnIndex}:${c.columnName}`;

const finite = (v: number | null | undefined): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

/**
 * One row per stored column. A metric the profile does not carry is null — never a made-up zero
 * (J3-F9) — and a catalog-statistics generation (`HARVESTED`) shows only what the catalog said: its
 * example values and lengths are structural zeros, not observations.
 */
export function overviewRows(group: ProfileGroup): OverviewRow[] {
  const estimated = group.subject === 'HARVESTED';
  return group.columns.map((col) => {
    const uniqueness = finite(col.uniqueness);
    const nulls = finite(col.incompleteness);
    const top = !estimated && col.commonValues?.length > 0 ? col.commonValues[0] : null;
    return {
      key: columnKey(col),
      name: col.columnName,
      index: col.columnIndex,
      type: col.sourceType,
      distinct: finite(col.cardinality),
      uniqueness,
      nulls,
      top,
      avgLength: estimated ? null : finite(col.lenAvgWord),
      // The planner's own rule for key testimony: exact uniqueness, from a generation that may give it.
      keyCandidate: group.keyEvidence && uniqueness !== null && uniqueness >= 1 && nulls === 0,
      mostlyEmpty: nulls !== null && nulls >= 0.5,
      estimated,
      col,
    };
  });
}

/** The grid's search box: column names, case-insensitively; blank keeps every row. */
export function filterOverview(rows: OverviewRow[], text: string): OverviewRow[] {
  const needle = text.trim().toLowerCase();
  return needle === '' ? rows : rows.filter((r) => r.name.toLowerCase().includes(needle));
}

/**
 * How long a run took, in the unit a person would say it in: the measured-figure form of the one
 * duration formatter (`formatDuration`'s `fine`), except that a run under a millisecond reads
 * `< 1 ms` rather than a "0 ms" that looks like nothing was timed.
 */
export function elapsedLabel(ms: number): string {
  return ms < 1 ? '< 1 ms' : formatDuration(ms, { fine: true });
}

/** "1,250,000 rows · profiled 10:05 UTC · took 1.3 s" — what the numbers below are numbers OF. */
export function runSummaryLine(run: ProfileRunSummary, now: number = Date.now()): string {
  const rows = `${formatCount(run.rowCount)} row${run.rowCount === 1 ? '' : 's'}`;
  const at = Date.parse(run.profiledAt);
  const when = Number.isFinite(at) ? ` · profiled ${formatAsOf(at, { now })}` : '';
  return `${rows}${when} · took ${elapsedLabel(run.elapsedMs)}`;
}

/**
 * The columns the profile does not have. A column with every value NULL has nothing to measure; one
 * whose measurement failed is something a person may want to retry — two different sentences, so
 * they are two lists. `transientErrors` are the failures a run this tab just finished reported,
 * which the stored summary may not have caught up with; they win over a stored reason for the same
 * column, and a column is named once.
 */
export function leftOut(
  run: ProfileRunSummary | null | undefined,
  transientErrors: Record<string, string> | null | undefined,
): { excluded: ProfileColumnNote[]; failed: ProfileColumnNote[] } {
  const failed = new Map<string, string>();
  for (const e of run?.errors ?? []) failed.set(e.column, e.reason);
  for (const [column, reason] of Object.entries(transientErrors ?? {})) failed.set(column, reason);
  return {
    excluded: [...(run?.excluded ?? [])],
    failed: [...failed].map(([column, reason]) => ({ column, reason })),
  };
}

/**
 * What had no rows, in the words of what the generation measured: the lake copy, a wrapper's
 * output (a wrapper may filter every row away from a full snapshot), the live relation at compile
 * time, or the source database's own statistics, which estimate.
 */
function emptySubjectSentence(group: Pick<ProfileGroup, 'subject'>): string {
  switch (group.subject) {
    case 'SNAPSHOT': return 'The snapshot has 0 rows, so there is nothing to profile.';
    case 'WRAPPER_OUTPUT': return 'The wrapper\'s output has 0 rows, so there is nothing to profile.';
    case 'FEDERATED_LIVE': return 'The live source had 0 rows when it was profiled, so there was nothing to profile.';
    case 'HARVESTED': return 'The source database\'s statistics estimate 0 rows, so there is nothing to profile.';
    default: return 'It had 0 rows, so there was nothing to profile.';
  }
}

/**
 * What to say of a generation that stored no columns although a run produced it: an empty subject
 * has no rows to profile — said of what was measured, never "the snapshot" for a wrapper's output
 * or a live source — and one whose every column was left out says that. Null when there is nothing
 * to explain (it has columns, or no run was recorded for it).
 */
export function emptyGenerationNote(group: ProfileGroup): string | null {
  const run = group.run;
  if (!run || group.columns.length > 0) return null;
  if (run.rowCount === 0) return emptySubjectSentence(group);
  const left = run.excluded.length + run.errors.length;
  return left > 0
    ? `None of its ${left} column${left === 1 ? '' : 's'} has a profile — see below for why.`
    : 'No column has a profile.';
}
