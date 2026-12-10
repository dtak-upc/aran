import { useCallback, useEffect, useRef, useState } from 'react'
import { copyText } from '@/lib/clipboard'

export type CopyOutcome = 'copied' | 'failed' | null

/**
 * Copy `text` and report how it really ended (UI audit J5-F17): "copied" only when the clipboard
 * took it, "failed" on a plain-http page or a refused write, and back to nothing after a few
 * seconds (`resetMs` after a copy, `failResetMs` after a failure; a `null` `resetMs` keeps
 * "copied" until the next copy). `copy()` also resolves to whether it copied, for a caller that
 * says a failure elsewhere. The implementation behind `CopyLine`, `CopyButton`, the product page's
 * copyable values, the error reference and the API-token and agent-config dialogs, so every copy
 * control a new screen adds is honest the same way.
 */
export function useCopyOutcome(
  text: string,
  { resetMs = 3000, failResetMs = 3000 }: { resetMs?: number | null; failResetMs?: number } = {},
): { outcome: CopyOutcome; copy: () => Promise<boolean> } {
  const [outcome, setOutcome] = useState<CopyOutcome>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])

  const copy = useCallback(async () => {
    const ok = await copyText(text)
    setOutcome(ok ? 'copied' : 'failed')
    if (timer.current) clearTimeout(timer.current)
    const after = ok ? resetMs : failResetMs
    timer.current = after === null ? null : setTimeout(() => setOutcome(null), after)
    return ok
  }, [text, resetMs, failResetMs])

  return { outcome, copy }
}
