import { useState } from 'react'
import { dismissOutcome } from '@/lib/discardChanges'

export interface DismissGuard {
  /** Whether the dialog is asking "discard your changes?" — render `DiscardChangesBar` while it is. */
  asking: boolean
  /** Escape, a backdrop click, Cancel, or a link inside the dialog leaving for `to`. */
  requestClose: (to?: string | null) => void
  /** The bar's "Keep editing": the question goes, and so does the page it interrupted. */
  keep: () => void
  /** The bar's Discard: closes, then leaves for the page the question interrupted, if any. */
  discard: () => void
}

/**
 * A form dialog's dismissal (J2-F26), over `dismissOutcome`: a clean form closes, an edited one
 * asks first, a second gesture while asking keeps editing, and only Discard throws the work away.
 * A dismissal while `busy` (a save, a test, an upload in flight) does nothing. `onDismiss` closes
 * the dialog and then follows `to`, the page a link inside it was leaving for (null for a plain
 * close).
 */
export function useDismissGuard({ dirty, busy, onDismiss }: {
  dirty: boolean
  busy: boolean
  onDismiss: (to: string | null) => void
}): DismissGuard {
  const [asking, setAsking] = useState(false)
  const [leaveTo, setLeaveTo] = useState<string | null>(null)

  const requestClose = (to: string | null = null) => {
    if (busy) return
    const outcome = dismissOutcome({ dirty, asking })
    if (outcome === 'close') {
      onDismiss(to)
      return
    }
    setAsking(outcome === 'ask')
    setLeaveTo(outcome === 'ask' ? to : null)
  }
  const keep = () => {
    setAsking(false)
    setLeaveTo(null)
  }
  const discard = () => {
    setAsking(false)
    setLeaveTo(null)
    onDismiss(leaveTo)
  }
  return { asking, requestClose, keep, discard }
}
