import React, { useState } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { MIN_REFRESH_INTERVAL_SECONDS } from '@/services/types';
import type { DatasetAccessMode, DatasetRefreshPolicy, PendingVersionSummary } from '@/services/types';
import { humanizeSeconds, INTERVALS, PLACEMENT_NOTE, pendingVersionNote } from '@/lib/freshness';

import { formatDateTime } from '@/lib/format';
interface DatasetFreshnessProps {
  /** The dataset's policy, or null when it has no upstream to refresh from. */
  policy: DatasetRefreshPolicy | null;
  /**
   * How the dataset is read (J2-F3). A null policy means "no copy to refresh", which is an upload
   * for a SNAPSHOT dataset and a live read for a LIVE one — two different facts.
   */
  accessMode?: DatasetAccessMode;
  onRefreshNow: () => Promise<void>;
  onSetPolicy: (policy: 'MANUAL' | 'EVERY', intervalSeconds?: number) => Promise<void>;
  disabled?: boolean;
  /** The note that says why `disabled` is set, named by both controls as their description. */
  disabledNoteId?: string;
  /**
   * What the dataset's live job is doing ("Refreshing…"), or null when none runs. While set,
   * "Refresh now" is disabled and says so: a second click used to start a second concurrent
   * refresh of the same dataset (J2-F11).
   */
  busyLabel?: string | null;
  /**
   * The control that uploads a new version of an uploaded dataset (J2-F23), shown where an upload
   * explains it has no upstream — the one way its data changes.
   */
  uploadVersion?: React.ReactNode;
  /** A new version held for review (J2-F23), said where its freshness is; null when none waits. */
  pendingVersion?: PendingVersionSummary | null;
}

/**
 * How fresh a dataset's copy is, and how often it is remade.
 *
 * Rendered for every dataset, including those with no upstream — because "this cannot be
 * refreshed, and here is why" is the answer a user needs when looking for a refresh button that
 * is not there. Absence of a policy is the signal, not an error.
 */
export const DatasetFreshness: React.FC<DatasetFreshnessProps> = ({
  policy,
  accessMode,
  onRefreshNow,
  onSetPolicy,
  disabled = false,
  disabledNoteId,
  busyLabel = null,
  uploadVersion = null,
  pendingVersion = null,
}) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (policy === null && accessMode === 'LIVE') {
    return (
      <div className="space-y-1.5" data-testid="dataset-freshness">
        <div className="text-[10px] text-muted-foreground uppercase">Freshness</div>
        <div
          className="text-[10px] text-muted-foreground font-mono leading-relaxed"
          data-testid="dataset-freshness-live"
        >
          Read live — every query reads the source directly, so there is no copy to refresh or to
          go stale.
        </div>
      </div>
    );
  }

  if (policy === null) {
    return (
      <div className="space-y-1.5" data-testid="dataset-freshness">
        <div className="text-[10px] text-muted-foreground uppercase">Freshness</div>
        <div
          className="text-[10px] text-muted-foreground font-mono leading-relaxed"
          data-testid="dataset-freshness-no-upstream"
        >
          No upstream — this dataset&apos;s data was uploaded, so the file it was created from is
          the source. Upload a new version of the file to replace it.
        </div>
        {pendingVersion && (
          <div role="status" data-testid="dataset-pending-version"
            className="flex items-start gap-1.5 text-[10px] text-warning font-mono leading-relaxed">
            <AlertTriangle size={11} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>{pendingVersionNote(pendingVersion)}</span>
          </div>
        )}
        {uploadVersion && <div className="pt-1">{uploadVersion}</div>}
      </div>
    );
  }

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const selectValue = policy.policy === 'EVERY' ? String(policy.intervalSeconds ?? '') : 'MANUAL';

  return (
    <div className="space-y-1.5" data-testid="dataset-freshness">
      <div className="text-[10px] text-muted-foreground uppercase">Freshness</div>

      <div className="text-xs text-foreground font-mono" data-testid="dataset-freshness-source">
        from <span className="font-semibold">{policy.sourceTable}</span>
      </div>

      {/* Never refreshed reads differently from refreshed-just-now, so it is said differently.
          stalenessSeconds is null in the first case and 0 in the second. */}
      <div className="text-[10px] text-muted-foreground font-mono" data-testid="dataset-freshness-age">
        {policy.stalenessSeconds === null
          ? 'never refreshed'
          : `copy is ${humanizeSeconds(policy.stalenessSeconds)} old`}
      </div>

      <div className="flex items-center gap-2 pt-1">
        <select
          value={selectValue}
          disabled={disabled || busy}
          aria-describedby={disabled ? disabledNoteId : undefined}
          data-testid="dataset-refresh-policy-select"
          onChange={(e) =>
            run(() =>
              e.target.value === 'MANUAL'
                ? onSetPolicy('MANUAL')
                : onSetPolicy('EVERY', Number(e.target.value)),
            )
          }
          className="flex-1 rounded border border-border bg-background px-2 py-1 font-mono text-[10px] text-foreground focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-50"
        >
          <option value="MANUAL">on request only</option>
          {INTERVALS.filter((i) => i.seconds >= MIN_REFRESH_INTERVAL_SECONDS).map((i) => (
            <option key={i.seconds} value={i.seconds}>
              {i.label}
            </option>
          ))}
        </select>

        <button
          type="button"
          disabled={disabled || busy || !!busyLabel}
          aria-describedby={disabled ? disabledNoteId : undefined}
          data-testid="dataset-refresh-now"
          onClick={() => run(onRefreshNow)}
          title={busyLabel ? 'This dataset’s job is still running — its card above says how far it got.' : undefined}
          className="flex items-center gap-1 rounded border border-border px-2 py-1 font-mono text-[10px] text-foreground hover:bg-muted/20 disabled:opacity-50"
        >
          <RefreshCw size={11} className={busy || busyLabel ? 'animate-spin' : ''} />
          {busyLabel ?? 'Refresh now'}
        </button>
      </div>

      {accessMode === 'LIVE_WITH_COPY' && (
        <div className="text-[10px] text-muted-foreground font-mono leading-relaxed" data-testid="dataset-placement-note">
          {PLACEMENT_NOTE}
        </div>
      )}

      {policy.nextRunAt && (
        <div className="text-[10px] text-muted-foreground font-mono" data-testid="dataset-refresh-next">
          next run {formatDateTime(policy.nextRunAt)}
        </div>
      )}

      {/* The last failure, not the last job. A schedule that has been failing for a week is the
          thing a user most needs to see, and it is not visible anywhere else. */}
      {policy.lastError && (
        <div
          className="flex items-start gap-1.5 text-[10px] text-warning font-mono leading-relaxed"
          data-testid="dataset-refresh-error"
        >
          <AlertTriangle size={11} className="mt-0.5 shrink-0" />
          <span>last refresh failed: {policy.lastError}</span>
        </div>
      )}

      {error && (
        <div className="text-[10px] text-error font-mono" data-testid="dataset-refresh-action-error">
          {error}
        </div>
      )}
    </div>
  );
};
