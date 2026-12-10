import { useEffect, useState } from 'react'

/**
 * The wall clock, re-read every `intervalMs` while `active` — for a live elapsed time. Null until
 * its first read, which is a 0 ms timer rather than a read during render: a render must not depend
 * on when it ran. Stops ticking (and keeps its last reading) while inactive.
 */
export function useNow(active: boolean, intervalMs = 1000): number | null {
  const [now, setNow] = useState<number | null>(null)
  useEffect(() => {
    if (!active) return
    const read = () => setNow(Date.now())
    const first = setTimeout(read, 0)
    const tick = setInterval(read, intervalMs)
    return () => {
      clearTimeout(first)
      clearInterval(tick)
    }
  }, [active, intervalMs])
  return now
}
