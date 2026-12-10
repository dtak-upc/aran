import { useCallback, useEffect, useState } from 'react'
import { toastLifetimeMs, type ToastMessage } from '@/lib/toast'

/**
 * A page's toast (`components/ui/Toast`), timed by `lib/toast`'s policy: a success hides itself,
 * an error stays until dismissed or replaced. Every message is a new object, so each one restarts
 * the clock, and the timer goes with the page.
 *
 * `show`, `set` and `dismiss` keep their identity for the page's lifetime: the dataset page's
 * model session holds the first `show` it is given.
 */
export function useToast(initial: ToastMessage | null | (() => ToastMessage | null) = null) {
  const [toast, set] = useState<ToastMessage | null>(initial)
  useEffect(() => {
    const life = toast ? toastLifetimeMs(toast.type) : null
    if (life === null) return
    const t = setTimeout(() => set(null), life)
    return () => clearTimeout(t)
  }, [toast])
  const show = useCallback(
    (message: string, type: ToastMessage['type'] = 'success') => set({ message, type }),
    [],
  )
  const dismiss = useCallback(() => set(null), [])
  return { toast, show, set, dismiss }
}
