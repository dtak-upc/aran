import React from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, CheckCircle2, Info } from 'lucide-react'
import type { AttentionRow, AttentionTone } from '@/lib/attention'
import useProjectsStore from '@/stores/projectsStore'

/**
 * The home page's "Needs attention" (UI audit J1-F11, J1-P9): what is waiting on a person — failed
 * datasets and products, sources that changed shape, products behind the active schema, a compiled
 * schema nobody has promoted, failed jobs — each a row that says what is wrong, in which project,
 * and links to the page that fixes it. Fivetran's connector dashboard and Databricks' home lead with
 * the same list; a returning user's first question is "did anything break?".
 *
 * Never an empty list that means "unknown": the all-clear line is only said of a workspace whose
 * counts and whose jobs were both read (`calm`), a jobs list that failed to load is named, and a
 * list the server cut says how many it left out.
 */

const TONE: Record<AttentionTone, { icon: React.ReactNode; label: string }> = {
  error: { icon: <AlertTriangle size={14} aria-hidden="true" className="text-error" />, label: 'Problem' },
  warning: { icon: <AlertTriangle size={14} aria-hidden="true" className="text-warning" />, label: 'Warning' },
  info: { icon: <Info size={14} aria-hidden="true" className="text-primary" />, label: 'Waiting' },
}

interface NeedsAttentionProps {
  rows: AttentionRow[]
  /** How many items the server found beyond the ones it sent (its list is capped). */
  moreOnServer: number
  /** Where the jobs list stands: failures can only be ruled out once it has loaded. */
  jobsState: 'idle' | 'loading' | 'ready' | 'error'
  jobsError: string | null
  /** The workspace has something to be attentive about; an empty install has nothing to report. */
  calm: boolean
}

export const NeedsAttention: React.FC<NeedsAttentionProps> = ({ rows, moreOnServer, jobsState, jobsError, calm }) => {
  const setActiveProject = useProjectsStore((s) => s.setActiveProject)

  // Each status region is mounted empty and filled when there is news — the jobs poll failing after
  // Home rendered, say. A region inserted already holding its sentence is often not announced
  // (WCAG 4.1.3; the Activity status took the same shape in 35d54ba9; review of C5).
  if (rows.length === 0) {
    const jobsFailed = jobsState === 'error'
    return (
      <>
        <p role="status" data-testid="needs-attention-jobs-error" className={jobsFailed ? 'text-[12px] text-muted-foreground' : 'sr-only'}>
          {jobsFailed ? `Couldn't check for failed jobs${jobsError ? ` (${jobsError})` : ''} — nothing else needs attention.` : null}
        </p>
        {calm && jobsState === 'ready' && (
          <p
            data-testid="needs-attention-clear"
            className="flex items-center gap-2 text-[12px] text-muted-foreground"
          >
            <CheckCircle2 size={14} aria-hidden="true" className="text-success shrink-0" />
            Nothing needs attention: no failed jobs, changed sources, stale products or schema waiting to be promoted.
          </p>
        )}
      </>
    )
  }
  const noted = moreOnServer > 0 || jobsState === 'error'

  return (
    <section
      aria-labelledby="needs-attention-title"
      data-testid="needs-attention"
      className="bg-card border border-border rounded-lg overflow-hidden shrink-0"
    >
      <div className="h-9 flex items-center justify-between px-4 border-b border-border bg-muted/30">
        <h2 id="needs-attention-title" className="text-[13px] font-semibold text-foreground select-none">
          Needs attention
        </h2>
        <span className="text-[12px] text-muted-foreground" data-testid="needs-attention-count">
          {rows.length + moreOnServer} item{rows.length + moreOnServer === 1 ? '' : 's'}
        </span>
      </div>
      <ul className="divide-y divide-border/60">
        {rows.map((row) => {
          const tone = TONE[row.tone]
          return (
            <li key={row.key} data-testid="needs-attention-row" data-tone={row.tone} className="flex flex-wrap items-start gap-x-3 gap-y-1 px-4 py-2.5">
              <span className="mt-0.5 shrink-0" title={tone.label}>
                {tone.icon}
                <span className="sr-only">{tone.label}: </span>
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-semibold text-foreground">
                  {row.title}
                  {row.project && (
                    <span className="ml-2 align-middle rounded border border-border bg-muted/30 px-1.5 py-px font-mono text-[10px] font-medium text-muted-foreground">
                      {row.project}
                    </span>
                  )}
                </p>
                {row.detail && <p className="text-xs text-muted-foreground leading-relaxed break-words">{row.detail}</p>}
              </div>
              {row.to ? (
                <Link
                  to={row.to}
                  onClick={() => { if (row.projectId) setActiveProject(row.projectId) }}
                  className="shrink-0 text-[12px] font-medium text-primary underline underline-offset-2 rounded-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {row.linkLabel}
                </Link>
              ) : (
                <span className="shrink-0 text-[11px] text-muted-foreground">See Jobs in the top bar</span>
              )}
            </li>
          )
        })}
      </ul>
      <p role="status" className={noted ? 'border-t border-border/60 px-4 py-2 text-[11px] text-muted-foreground' : 'sr-only'}
        data-testid="needs-attention-note">
        {moreOnServer > 0 && `${moreOnServer} more not shown — open Datasets and Data products to see them. `}
        {jobsState === 'error' && `Failed jobs could not be checked${jobsError ? ` (${jobsError})` : ''}.`}
      </p>
    </section>
  )
}
