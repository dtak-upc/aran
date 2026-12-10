import { useEffect, useRef, type RefObject } from 'react'

/**
 * A stopped transfer hands focus to the next control. The Stop button sits in the transfer bar,
 * and the bar goes when the transfer ends: the focused button unmounts, focus falls to <body>, and
 * a dialog's Escape and Tab trap (its own keydown) stop answering (WCAG 2.4.3). So once a
 * transfer the person stopped is no longer `running`, `fallback` takes focus — unless focus has
 * already gone somewhere that is still on the page.
 *
 * Returns `markStopped`, for the bar's onStop to call before it aborts: an abort can settle at
 * once, and the flag must already be set when it does.
 */
export function useStopReturnsFocus(running: boolean, fallback: RefObject<HTMLElement | null>): () => void {
  const stoppedByPerson = useRef(false)
  useEffect(() => {
    if (running || !stoppedByPerson.current) return
    stoppedByPerson.current = false
    const active = document.activeElement
    if (!active || active === document.body || !active.isConnected) fallback.current?.focus()
  }, [running, fallback])
  return () => {
    stoppedByPerson.current = true
  }
}
