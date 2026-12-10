import { useJobsStore } from '@/stores/jobsStore'

/**
 * What an object page's History tab knows of the workspace's jobs read (`GET /api/jobs`): read
 * at least once, or failed before it ever answered — which the tab must say, with Retry, instead
 * of "Reading…" until some later poll happens to succeed (review 2 of C1). A re-read that fails
 * after a good one leaves the last answer standing; that is the jobs drawer's to report.
 */
export interface JobsRead {
  loaded: boolean
  /** Why the read failed, while nothing has been read yet; null otherwise. */
  error: string | null
  retry: () => void
}

export function useJobsRead(): JobsRead {
  const loaded = useJobsStore((s) => s.loadedAt !== null)
  const error = useJobsStore((s) =>
    s.loadedAt === null && s.loadState === 'error' ? (s.loadError ?? 'the request failed') : null)
  const refresh = useJobsStore((s) => s.refresh)
  return { loaded, error, retry: () => void refresh() }
}
