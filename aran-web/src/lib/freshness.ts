import type { Dataset, PendingVersionSummary } from '@/services/types';

import { formatDateTime, plural } from './format'
/**
 * How fresh a dataset's data is, in words — shared by the dataset page's Freshness block and the
 * list's Freshness column (audit J2-F17), so the two never phrase one fact two ways.
 */

/** The intervals offered. Anything shorter than the floor the backend enforces is not offered. */
export const INTERVALS: { label: string; seconds: number }[] = [
  { label: 'every 15 minutes', seconds: 900 },
  { label: 'every hour', seconds: 3_600 },
  { label: 'every 6 hours', seconds: 21_600 },
  { label: 'daily', seconds: 86_400 },
  { label: 'weekly', seconds: 604_800 },
];

/** "3 days", "4 hours", "12 minutes" — coarse on purpose; nobody needs seconds of staleness. */
export function humanizeSeconds(seconds: number): string {
  const units: [number, string][] = [
    [86_400, 'day'],
    [3_600, 'hour'],
    [60, 'minute'],
  ];
  for (const [size, name] of units) {
    if (seconds >= size) {
      const n = Math.floor(seconds / size);
      return plural(n, name);
    }
  }
  return 'less than a minute';
}

/** A schedule in words: "every hour", or the interval itself when it is not one offered here. */
export function intervalLabel(seconds: number): string {
  return INTERVALS.find((i) => i.seconds === seconds)?.label ?? `every ${humanizeSeconds(seconds)}`;
}

/**
 * What an interval refresh does to a live dataset with a lake copy, said under its schedule
 * (J2-F17): declaring one is what lets the planner serve the copy, and a refresh that stops
 * succeeding sends queries back to the source — neither is visible anywhere else. Phrased without
 * the grace factor's number, which is server configuration (`aran.query.placement.*`).
 */
export const PLACEMENT_NOTE =
  'Queries read the source live. With an interval refresh, the planner may serve this lake copy ' +
  'instead while the copy is fresh enough; if refreshes stop succeeding, queries go back to reading ' +
  'live. "On request only" keeps every query live.';

/** A held new version, in one sentence (J2-F23). */
export function pendingVersionNote(pending: PendingVersionSummary): string {
  const file = pending.filename ? ` (${pending.filename})` : '';
  return `A new version${file} uploaded ${formatDateTime(pending.uploadedAt)} is held for ` +
    'review: applying it would break an alignment. Queries keep reading the current version — ' +
    'Review changes to apply or discard it.';
}

type Row = Pick<Dataset, 'accessMode' | 'refresh' | 'pendingVersion' | 'name'>;

/** One line about a dataset's freshness, as the list cell says it, and whether it warns. */
export function freshnessSummary(row: Row): { text: string; warn: boolean; title: string } {
  if (row.pendingVersion) {
    return {
      text: 'new version held',
      warn: true,
      title: 'A new version is held for review: applying it would break an alignment. Queries keep reading the current version.',
    };
  }
  const refresh = row.refresh ?? null;
  if (refresh?.lastError) {
    return {
      text: 'last refresh failed',
      warn: true,
      title: `The last refresh failed: ${refresh.lastError}. The copy being served is the one from the last refresh that succeeded.`,
    };
  }
  if (row.accessMode === 'LIVE') {
    return { text: 'live', warn: false, title: 'Every query reads the source directly — there is no copy to go stale.' };
  }
  if (refresh) {
    const age = refresh.stalenessSeconds === null ? 'never refreshed' : `copy ${humanizeSeconds(refresh.stalenessSeconds)} old`;
    const schedule = refresh.policy === 'EVERY' && refresh.intervalSeconds !== null
      ? intervalLabel(refresh.intervalSeconds)
      : 'on request';
    const live = row.accessMode === 'LIVE_WITH_COPY';
    return {
      text: `${live ? 'live · ' : ''}${age} · ${schedule}`,
      warn: false,
      title: live
        ? 'Queries read the source live; the lake copy may serve instead only while an interval refresh keeps it fresh.'
        : `Copied from ${refresh.sourceTable}; queries read the copy.`,
    };
  }
  if (row.accessMode === 'SNAPSHOT') {
    return { text: 'by new upload', warn: false, title: 'The file it was created from is its source; a new version replaces it.' };
  }
  return { text: '—', warn: false, title: 'The server has not reported how this dataset is read.' };
}
