import React from 'react'
import { Check, Copy } from 'lucide-react'
import { useCopyOutcome } from '@/hooks/useCopyOutcome'

/**
 * A copy button for a value shown beside it — an integrated class's OQL name, a source IRI, an id
 * (UI audit J4-F27: a user could neither select `IPaper` nor copy it into a query). It says what
 * really happened (`useCopyOutcome`): "Copied" only when the clipboard took it, otherwise to select
 * the text by hand, which the caller leaves selectable. The status region is mounted from the
 * start so a screen reader hears the outcome, and the button keeps focus.
 *
 * For a line that IS the thing to copy, use `CopyLine`.
 */
export const CopyButton: React.FC<{
  text: string
  /** What is copied, as the button is named: "the OQL name Author". */
  label: string
  testId?: string
  /** A short visible word beside the icon ("IRI", "name"), where two copy buttons sit side by side. */
  caption?: string
  className?: string
}> = ({ text, label, testId, caption, className = '' }) => {
  const { outcome, copy } = useCopyOutcome(text)
  return (
    <span className={`inline-flex items-center gap-1.5 shrink-0 ${className}`}>
      <button
        type="button"
        data-testid={testId}
        onClick={() => void copy()}
        aria-label={`Copy ${label}`}
        title={`Copy ${label}`}
        className="h-5 min-w-5 px-1 inline-flex items-center justify-center gap-1 rounded border border-border font-mono text-[11px] text-muted-foreground hover:text-foreground hover:border-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
      >
        {outcome === 'copied' ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
        {caption && <span aria-hidden="true">{caption}</span>}
      </button>
      <span role="status" className={outcome ? 'text-[11px] text-muted-foreground' : 'sr-only'}>
        {outcome === 'copied' ? 'Copied' : outcome === 'failed' ? 'Could not copy — select it' : ''}
      </span>
    </span>
  )
}
