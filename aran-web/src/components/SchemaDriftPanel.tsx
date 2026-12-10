import React from 'react'
import { AlertTriangle, ArrowRight, CheckCircle, Info, Loader2, ShieldAlert } from 'lucide-react'
import type { DriftImpact, DriftReport, DriftSeverity, PendingVersionSummary } from '@/services/types'
import {
  bySeverity, countOf, decide, isBaseline, isUnchanged, kindLabel,
  repairableRenames, verdict, type RepairableRename,
} from '@/lib/driftModel'

import { formatDateTime } from '@/lib/format'
import { Chip, type ChipTone } from '@/components/ui/Chip'
import { ReadOnlyNote } from '@/components/ReadOnlyNote'
import { readOnlyProps } from '@/lib/projectAccess'

/** The note a read-only reviewer's disabled decisions name. */
const DRIFT_READ_ONLY_NOTE = 'drift-read-only'
/**
 * What re-bootstrapping this source would change, and what it would break.
 *
 * <p>Shown before a re-bootstrap that the drift gate withheld, so the decision is made against
 * the actual impact rather than a yes/no dialog. The panel is deliberately not a diff viewer:
 * a list of moved columns is not the question — "three accepted mappings and a join key depend
 * on this" is.
 */
interface SchemaDriftPanelProps {
  report: DriftReport
  /** Renames the user has ticked for repair, by `fromIri`. */
  selectedRenames: string[]
  onToggleRename: (fromIri: string) => void
  onApplyAnyway: () => void
  onRepairAndApply: () => void
  onCancel: () => void
  busy?: boolean
  /**
   * The change under review is a new version of an upload, held because applying it would break
   * an alignment (J2-F23). Applying then applies THAT version, Cancel leaves it held for later,
   * and it can be discarded — the dataset keeps the version it serves.
   */
  pendingVersion?: PendingVersionSummary | null
  onDiscardVersion?: () => void
  /**
   * Why the caller may read this report and not act on it (a viewer, an owner outside the
   * project). Reading the report is a dry run anyone who reads the project may make; applying,
   * repairing or discarding changes the project, and without this the server's 403 is the first
   * the reader hears of it.
   */
  readOnlyReason?: string | null
}

/** Which held version this review is about, in one line. */
function heldVersionLine(pending: PendingVersionSummary): string {
  return `New version${pending.filename ? ` ${pending.filename}` : ''}, uploaded ${formatDateTime(pending.uploadedAt)}, ` +
    'is held: queries keep reading the current copy. An applied version is read after the next rebuild and promote.'
}

const SEVERITY_STYLE: Record<DriftSeverity, { chip: string; tone: ChipTone; icon: React.ReactNode }> = {
  BREAKING: {
    chip: 'bg-error/10 text-error border-error/25',
    tone: 'error',
    icon: <ShieldAlert size={12} className="text-error shrink-0" />,
  },
  WARNING: {
    chip: 'bg-warning/10 text-warning border-warning/25',
    tone: 'warning',
    icon: <AlertTriangle size={12} className="text-warning shrink-0" />,
  },
  INFO: {
    chip: 'bg-info/10 text-info border-info/25',
    tone: 'info',
    icon: <Info size={12} className="text-info shrink-0" />,
  },
}

export const SchemaDriftPanel: React.FC<SchemaDriftPanelProps> = ({
  report, selectedRenames, onToggleRename, onApplyAnyway, onRepairAndApply, onCancel, busy,
  pendingVersion = null, onDiscardVersion, readOnlyReason = null,
}) => {
  const decisionReadOnly = readOnlyProps(readOnlyReason, DRIFT_READ_ONLY_NOTE)
  const note = <ReadOnlyNote id={DRIFT_READ_ONLY_NOTE} reason={readOnlyReason} />
  const discard = pendingVersion && onDiscardVersion && (
    <button
      type="button"
      data-testid="drift-discard-version"
      onClick={onDiscardVersion}
      disabled={busy}
      {...decisionReadOnly}
      className="px-3 py-1.5 rounded font-mono text-[10px] uppercase tracking-wider border border-border text-muted-foreground hover:text-foreground transition-colors disabled:opacity-40"
    >
      Discard new version
    </button>
  )
  const worst = verdict(report)
  const decision = decide(report)
  const renames = repairableRenames(report)
  const impacts = bySeverity(report.impacts)

  if (isBaseline(report) || isUnchanged(report)) {
    return (
      <div className="flex flex-col gap-3">
        <div
          data-testid="drift-panel-clean"
          className="flex items-center gap-2 px-4 py-3 rounded border border-success/25 bg-success/5"
        >
          <CheckCircle size={14} className="text-success shrink-0" />
          <span className="font-mono text-[11px] text-muted-foreground">{decision.reason}</span>
        </div>
        {note}
        {pendingVersion && (
          // Held earlier, clean now (the alignments it broke have changed since): still a decision.
          <div className="flex items-center justify-end gap-2">
            <p className="font-mono text-[10px] text-muted-foreground mr-auto" data-testid="drift-pending-version">
              {heldVersionLine(pendingVersion)}
            </p>
            {discard}
            <button type="button" data-testid="drift-force" onClick={onApplyAnyway} disabled={busy} {...decisionReadOnly}
              className="px-3 py-1.5 rounded font-mono text-[10px] uppercase tracking-wider border border-success/30 bg-success/10 text-success hover:bg-success/20 transition-colors disabled:opacity-40">
              Apply new version
            </button>
          </div>
        )}
      </div>
    )
  }

  return (
    <div data-testid="drift-panel" className="flex flex-col gap-3 min-h-0">
      {/* Verdict */}
      <div className={`flex items-start gap-2 px-4 py-3 rounded border ${SEVERITY_STYLE[worst].chip}`}>
        {SEVERITY_STYLE[worst].icon}
        <div className="min-w-0">
          <div className="font-mono text-[11px] font-bold uppercase tracking-wider">
            schema drift — {worst}
          </div>
          <p data-testid="drift-verdict-reason" className="font-mono text-[10px] text-muted-foreground mt-1">
            {decision.reason}
          </p>
          <p className="font-mono text-[10px] text-muted-foreground mt-1">
            {countOf(report, 'BREAKING')} breaking · {countOf(report, 'WARNING')} warning ·{' '}
            {countOf(report, 'INFO')} info
          </p>
        </div>
      </div>

      {pendingVersion && (
        <p data-testid="drift-pending-version" className="font-mono text-[10.5px] text-foreground leading-relaxed">
          {heldVersionLine(pendingVersion)}
        </p>
      )}

      {/* Changes, worst first */}
      <div className="flex-1 min-h-0 overflow-y-auto space-y-2 pr-1">
        {impacts.map((impact, index) => (
          <ImpactRow key={`${impact.change.kind}-${impact.change.propertyIri ?? impact.change.classIri}-${index}`} impact={impact} />
        ))}
      </div>

      {/* Repairable renames */}
      {renames.length > 0 && (
        <div className="border-t border-border pt-3 space-y-2">
          <div className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
            repair — repoint alignments at the new column
          </div>
          {renames.map(rename => (
            <RenameRow
              key={rename.fromIri}
              rename={rename}
              checked={selectedRenames.includes(rename.fromIri)}
              onToggle={() => onToggleRename(rename.fromIri)}
            />
          ))}
          <p className="font-mono text-[9px] text-muted-foreground leading-relaxed">
            A rename is a proposal, not a finding — check the columns above before repairing.
            Repointing an alignment at the wrong column is worse than the broken reference it replaces.
          </p>
        </div>
      )}

      {note}
      {/* Actions. The rightmost slot is where a confirm lands, so it holds the RECOMMENDED
          action (repair) — never "apply anyway", which leaves mappings dangling. */}
      <div className="flex items-center justify-end gap-2 border-t border-border pt-3">
        <button
          type="button"
          data-testid="drift-cancel"
          onClick={onCancel}
          disabled={busy}
          className="px-3 py-1.5 rounded font-mono text-[10px] uppercase tracking-wider border border-border text-muted-foreground hover:text-foreground transition-colors disabled:opacity-40"
        >
          {pendingVersion ? 'Decide later' : 'Keep current schema'}
        </button>
        {discard}
        <button
          type="button"
          data-testid="drift-force"
          onClick={onApplyAnyway}
          disabled={busy}
          {...decisionReadOnly}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded font-mono text-[10px] uppercase tracking-wider border border-error/30 bg-error/10 text-error hover:bg-error/20 transition-colors disabled:opacity-40"
        >
          {busy ? <Loader2 size={11} className="animate-spin" /> : null}
          {pendingVersion ? 'Apply new version anyway' : 'Apply anyway'}
        </button>
        {renames.length > 0 && (
          <button
            type="button"
            data-testid="drift-repair"
            onClick={onRepairAndApply}
            disabled={busy || selectedRenames.length === 0}
            {...decisionReadOnly}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded font-mono text-[10px] uppercase tracking-wider border border-success/30 bg-success/10 text-success hover:bg-success/20 transition-colors disabled:opacity-40"
          >
            {busy ? <Loader2 size={11} className="animate-spin" /> : null}
            Repair {selectedRenames.length} &amp; apply{pendingVersion ? ' new version' : ''}
          </button>
        )}
      </div>
    </div>
  )
}

const ImpactRow: React.FC<{ impact: DriftImpact }> = ({ impact }) => {
  const style = SEVERITY_STYLE[impact.severity]
  return (
    <div
      data-testid={`drift-impact-${impact.change.kind}`}
      className="flex items-start gap-2 px-3 py-2 rounded border border-border/50 bg-muted/10"
    >
      {style.icon}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 flex-wrap">
          <Chip tone={style.tone}>
            {kindLabel(impact.change)}
          </Chip>
        </div>
        <p className="font-mono text-[11px] text-foreground/90 mt-1 break-words">{impact.change.detail}</p>
        <p className="font-mono text-[10px] text-muted-foreground mt-1 break-words">{impact.reason}</p>
      </div>
    </div>
  )
}

const RenameRow: React.FC<{ rename: RepairableRename; checked: boolean; onToggle: () => void }> = ({
  rename, checked, onToggle,
}) => (
  <label className="flex items-center gap-2 px-3 py-2 rounded border border-border/50 bg-muted/10 cursor-pointer">
    <input
      type="checkbox"
      data-testid={`drift-rename-${rename.fromLabel}`}
      checked={checked}
      onChange={onToggle}
      className="accent-success"
    />
    <span className="font-mono text-[11px] text-foreground/90 flex items-center gap-1.5 min-w-0">
      <span className="truncate">{rename.fromLabel}</span>
      <ArrowRight size={10} className="text-muted-foreground shrink-0" />
      <span className="truncate">{rename.toLabel}</span>
    </span>
    <span className="font-mono text-[9px] text-muted-foreground ml-auto shrink-0">
      {rename.mappingCount} alignment{rename.mappingCount === 1 ? '' : 's'}
    </span>
  </label>
)
