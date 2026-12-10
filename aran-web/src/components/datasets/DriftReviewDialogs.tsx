import React from 'react';
import { Network, ShieldAlert, X } from 'lucide-react';
import type { DriftReport, Job } from '@/services/types';
import { datasetShownName } from '@/lib/datasetName';
import { Dialog } from '@/components/ui/Dialog';
import { JobCard } from '@/components/JobCard';
import { SchemaDriftPanel } from '@/components/SchemaDriftPanel';
import type { AggregatedDataset } from './types';

/**
 * The datasets page's two dialogs over a source-schema rewrite: the overlay that follows a
 * bootstrap job to its end, and the drift review that decides whether one runs. Rendered after the
 * Local Graph and before the page's confirmation, so document order stacks them as before.
 */
export const DriftReviewDialogs: React.FC<{
  /** The running bootstrap's dataset and, once submitted, its job; null when none runs. */
  overlay: { target: AggregatedDataset; jobId: string | undefined } | null;
  onBootstrapDone: (target: AggregatedDataset, job: Job) => void;
  review: { dataset: AggregatedDataset; report: DriftReport } | null;
  isDark: boolean;
  selectedRenames: string[];
  onToggleRename: (fromIri: string) => void;
  onApplyAnyway: () => void;
  onRepairAndApply: () => void;
  onDiscardVersion: () => void;
  /** Close the review, keeping the current schema. */
  onClose: () => void;
  busy: boolean;
  /** Why the reviewed dataset's project can be read and not changed by the caller; null otherwise. */
  readOnlyReason?: string | null;
}> = ({
  overlay, onBootstrapDone, review, isDark, selectedRenames, onToggleRename, onApplyAnyway, onRepairAndApply,
  onDiscardVersion, onClose, busy, readOnlyReason = null,
}) => (
  <>
      {/* ─── Bootstrapping Overlay — the job's own stages, nothing invented ───── */}
      {/* On the one Dialog (J8-F20) — named and announced, with focus inside. It closes itself when
          the job settles; D7 has no cancel, and Escape is not offered as one. After the graph in
          the DOM: every dialog shares one layer, so document order is what puts it on top of the
          graph a re-bootstrap starts from (the old z-[60] over z-[55]). */}
      {overlay && (
        <Dialog
          open
          onClose={() => {}}
          label={`Bootstrapping ${datasetShownName(overlay.target)}`}
          maxWidth="max-w-sm"
          testId="dataset-bootstrap-overlay"
          className="border-primary/30"
        >
          <div className="p-6 space-y-5 text-foreground" aria-busy="true">
            <div className="flex justify-center">
              <Network size={36} className="text-primary animate-pulse" aria-hidden="true" />
            </div>
            {overlay.jobId ? (
              <JobCard
                jobId={overlay.jobId}
                title={`aran bootstrap ${overlay.target.name}`}
                onDone={(job) => onBootstrapDone(overlay.target, job)}
              />
            ) : (
              <p className="font-mono text-xs text-muted-foreground text-center">
                Submitting the bootstrap job…
              </p>
            )}
          </div>
        </Dialog>
      )}

      {/* ─── Schema Drift Review ────────────────────────────────────────────
          Sits above the graph modal: the re-bootstrap that triggered it started there, and
          closing this must return to it rather than to the list. */}
      {review && (
        // On the one Dialog (J8-F20): Escape and the close button both keep the current schema,
        // exactly as "drift-close" always did.
        <Dialog
          open
          onClose={onClose}
          label={`Schema drift — ${datasetShownName(review.dataset)}`}
          maxWidth="max-w-3xl"
          testId="drift-review"
          className={`max-h-[85vh] flex flex-col ${isDark ? 'border-warning/30' : ''}`}
        >
            <div className={`flex items-center justify-between border-b px-5 py-3 shrink-0 ${
              isDark ? 'border-warning/20 bg-warning/5' : 'border-border bg-muted/25'
            }`}>
              <h2 className="font-mono text-xs uppercase tracking-widest font-semibold flex items-center gap-2">
                <ShieldAlert size={14} className="text-warning" />
                schema drift — {datasetShownName(review.dataset)}
              </h2>
              <button
                type="button"
                data-testid="drift-close"
                aria-label="Close — keep the current schema"
                onClick={onClose}
                className="text-muted-foreground hover:text-foreground transition-colors"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto min-h-0">
              <SchemaDriftPanel
                report={review.report}
                selectedRenames={selectedRenames}
                onToggleRename={onToggleRename}
                onApplyAnyway={onApplyAnyway}
                onRepairAndApply={onRepairAndApply}
                onCancel={onClose}
                busy={busy}
                pendingVersion={review.dataset.pendingVersion ?? null}
                onDiscardVersion={onDiscardVersion}
                readOnlyReason={readOnlyReason}
              />
            </div>
        </Dialog>
      )}
  </>
);
