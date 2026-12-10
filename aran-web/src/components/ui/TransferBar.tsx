import React, { useEffect, useState } from 'react';
import { formatCount, formatDuration } from '@/lib/format';
import { bytesLabel, transferLabel, transferPercent, type TransferProgress } from '@/lib/transfer';

/**
 * How far an upload or a download has got, and a way to stop waiting for it (UI Tier D5, J8-F21).
 *
 * One component for every transfer, so a person learns one thing: a bar with the bytes beside it,
 * and one button. Exemplars: Snowsight and BigQuery Studio show a result download's size as it
 * arrives; Dataiku's and Airbyte's file uploads show bytes sent and let go of the transfer.
 *
 * - The bar is a `progressbar` with its numbers as `aria-valuetext`. With no known total it carries
 *   no `aria-valuenow` (ARIA: indeterminate) and pulses instead — never a guessed percentage.
 * - The words beside it are the information; the bar only helps the eye. A screen reader is told
 *   at coarse steps (every tenth of the way, or when the phase changes), not on every chunk.
 * - The button says what it does. Callers choose between "Cancel upload" (before the last byte,
 *   so nothing changes on the server) and "Stop waiting" (after it, when the server's work goes on
 *   regardless — D7: Aran never cancels running work, a person only stops waiting for it).
 */

interface TransferBarProps {
  progress: TransferProgress;
  /** What is moving, as a phrase: "Exporting every row as CSV", "Uploading acm.csv". */
  label: string;
  /** What the server is doing while no byte moves (the `preparing` phase, an export's query). */
  preparingNote?: string;
  /** Present: a button that ends the wait. */
  onStop?: () => void;
  stopLabel?: string;
  /** What the button does, said before it is pressed. */
  stopTitle?: string;
  testId: string;
  className?: string;
}

/** Whole seconds since mount, once a second: proof the wait is alive. Not announced. */
function Elapsed() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const id = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(id);
  }, []);
  return <span aria-hidden="true" className="tabular-nums">{formatDuration(seconds * 1000)}</span>;
}

/** What a screen reader hears: coarse on purpose, so a fast transfer is not a stream of announcements. */
function milestone(label: string, p: TransferProgress): string {
  if (p.phase === 'preparing') return `${label}: waiting for the server.`;
  if (p.phase === 'processing') return `${label}: all sent, the server is storing it.`;
  const pct = transferPercent(p);
  if (pct !== null) return `${label}: ${Math.floor(pct / 10) * 10}%.`;
  const step = 10 * 1024 * 1024;
  return `${label}: ${bytesLabel(Math.floor(p.loaded / step) * step)} so far.`;
}

export const TransferBar: React.FC<TransferBarProps> = ({
  progress, label, preparingNote, onStop, stopLabel = 'Stop waiting', stopTitle, testId, className = '',
}) => {
  const pct = transferPercent(progress);
  const words = transferLabel(progress);
  const indeterminate = progress.phase === 'preparing' || progress.phase === 'processing' || pct === null;
  return (
    <div data-testid={testId} data-phase={progress.phase} className={`font-mono text-[11px] space-y-1.5 ${className}`}>
      <div className="flex items-center gap-3">
        <div
          role="progressbar"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={indeterminate ? undefined : pct ?? undefined}
          aria-valuetext={words}
          className="h-1.5 flex-1 rounded bg-border/40 overflow-hidden"
        >
          <div
            className={`h-full rounded bg-primary ${indeterminate ? 'w-1/3 motion-safe:animate-pulse' : ''}`}
            style={indeterminate ? undefined : { width: `${pct}%` }}
          />
        </div>
        {onStop && (
          <button
            type="button"
            data-testid={`${testId}-stop`}
            title={stopTitle}
            onClick={onStop}
            className="shrink-0 rounded border border-border px-2.5 py-1 text-[11px] text-foreground hover:bg-muted/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {stopLabel}
          </button>
        )}
      </div>
      <div className="text-muted-foreground" data-testid={`${testId}-text`}>
        <span className="text-foreground">{label}</span>
        {' — '}
        {words}
        {progress.phase === 'preparing' && <> · <Elapsed /></>}
        {progress.rows != null && progress.phase === 'receiving' && <> · {formatCount(progress.rows)} row{progress.rows === 1 ? '' : 's'}</>}
        {progress.phase === 'preparing' && preparingNote && <span className="block mt-0.5">{preparingNote}</span>}
      </div>
      <span role="status" className="sr-only">{milestone(label, progress)}</span>
    </div>
  );
};
