import React from 'react';
import { CheckCircle2, Loader2, XCircle } from 'lucide-react';

/** One item of a batch, as the list shows it. */
export interface BatchOutcomeRow {
  name: string;
  /** Written to `data-status`, which tests and page objects read. */
  status: string;
  tone: 'done' | 'failed' | 'busy' | 'waiting';
  /** What happened to it, said after its name. */
  text: string;
}

/**
 * A batch run one item at a time, with one line per item and a summary that is a live region, so
 * a failure stays on screen beside the ones that worked — never a success over a failure.
 */
export const BatchOutcomes: React.FC<{
  testId: string;
  rowTestIdPrefix: string;
  summary: React.ReactNode;
  rows: readonly BatchOutcomeRow[];
}> = ({ testId, rowTestIdPrefix, summary, rows }) => (
  <div className="rounded border border-border" data-testid={testId}>
    <p role="status" className="border-b border-border bg-muted/20 px-3 py-1.5 font-mono text-[11px] text-foreground">
      {summary}
    </p>
    <ul>
      {rows.map((o) => (
        <li key={o.name} data-testid={`${rowTestIdPrefix}${o.name}`} data-status={o.status}
          className="flex items-start gap-2 border-b border-border/40 last:border-b-0 px-3 py-1.5 font-mono text-[11px]">
          {o.tone === 'done' ? <CheckCircle2 size={12} className="text-success mt-0.5 shrink-0" aria-hidden="true" />
            : o.tone === 'failed' ? <XCircle size={12} className="text-error mt-0.5 shrink-0" aria-hidden="true" />
              : <Loader2 size={12} className={`text-muted-foreground mt-0.5 shrink-0 ${o.tone === 'busy' ? 'animate-spin' : ''}`} aria-hidden="true" />}
          <span className="font-semibold">{o.name}</span>
          <span className="text-muted-foreground">{o.text}</span>
        </li>
      ))}
    </ul>
  </div>
);
