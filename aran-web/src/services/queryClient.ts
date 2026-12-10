import { QueryClient, type QueryKey } from '@tanstack/react-query'
import { distinctKeys, jobsSettledBetween, keysForChange, keysForSettledJob } from '@/lib/cacheInvalidation'
import type { CacheKey } from './queryKeys'
import { onServerChange } from './serverChanges'
import { useJobsStore, wasStartedHere } from '@/stores/jobsStore'

/**
 * The frontend's server-state cache (UI Tier C7 — D8's data layer, TanStack Query).
 *
 * What it is for (UI audit J8-F18): a list a person returns to is painted from what was last read
 * and re-read underneath (stale-while-revalidate), instead of re-paying every round trip behind a
 * spinner; and a write anywhere re-reads every view that lists what it touched (the table in
 * `lib/cacheInvalidation.ts`). Defaults, each chosen against an alternative:
 *
 * - `staleTime: 0` — a list is re-read on every mount and on returning to the tab. Jobs and other
 *   members change these lists behind the page, so a cached answer is for the first paint, never
 *   a reason to skip the read. Queries that are expensive to answer set their own (the catalog).
 * - `retry: false` — `http.ts` already decides what a failure is (timeout, refusal, outage) and
 *   every list renders it with its own Retry (J8-F2). Three silent retries would hold a 15 s read
 *   deadline for a minute before the page admitted anything was wrong.
 * - `refetchOnWindowFocus` — TanStack's own definition (the page becoming visible again).
 *   Another tab of this browser does not wait for that: its writes arrive over the channel below.
 * - `networkMode: 'always'` — TanStack's default (`online`) PAUSES every query and mutation while
 *   the browser reports itself offline, and a browser that has once fired `offline` (Wi-Fi
 *   dropped, a laptop woke from sleep) left every list on its spinner with no error and no Retry,
 *   `projectsStore.load` never resolving (review of C7, MAJOR). `http.ts` is the one authority on
 *   whether the server can be reached: it runs, and says so, as every list did before C7.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 0,
        retry: false,
        refetchOnWindowFocus: true,
        networkMode: 'always',
      },
      mutations: {
        retry: false,
        networkMode: 'always',
      },
    },
  })
}

/** The app's one client. Tests make their own with {@link createQueryClient}. */
export const queryClient = createQueryClient()

/** The cross-tab channel's name — one per origin, so per deployment. */
export const CHANGES_CHANNEL = 'aran:cache-invalidation'

/** What `wireCacheInvalidation` needs of a BroadcastChannel — injectable, since jsdom has none. */
export interface ChannelLike {
  postMessage(message: unknown): void
  onmessage: ((event: MessageEvent) => void) | null
  close(): void
}

function openChannel(): ChannelLike | null {
  try {
    return typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANGES_CHANNEL)
  } catch {
    return null
  }
}

/** A message from another tab, read as data: an array of string arrays, or nothing. */
function keysFromMessage(data: unknown): CacheKey[] {
  const keys = (data as { keys?: unknown } | null)?.keys
  if (!Array.isArray(keys)) return []
  return keys.filter((k): k is string[] => Array.isArray(k) && k.length > 0 && k.every((p) => typeof p === 'string'))
}

/**
 * Make `client` hear every change: a write this tab made (announced by `http.ts`), a job that
 * ended (the jobs store's single merge point), and either of those in another tab of this
 * browser — the case J8-F18 names: a promote in one tab left the workbench in another offering
 * the previous version's classes. Returns the unsubscribe.
 */
export function wireCacheInvalidation(
  client: QueryClient,
  options: { channel?: ChannelLike | null } = {},
): () => void {
  const channel = options.channel === undefined ? openChannel() : options.channel
  const invalidate = (keys: readonly CacheKey[]) => {
    for (const key of keys) void client.invalidateQueries({ queryKey: key as QueryKey })
  }
  const share = (keys: readonly CacheKey[]) => {
    if (keys.length === 0) return
    try {
      channel?.postMessage({ keys })
    } catch {
      // A closed channel (the tab is going away) — this tab's own cache is already invalidated.
    }
  }

  const offChanges = onServerChange((change) => {
    const keys = keysForChange(change)
    invalidate(keys)
    share(keys)
  })

  const offJobs = useJobsStore.subscribe((state, previous) => {
    if (state.jobs === previous.jobs) return
    const settled = jobsSettledBetween(previous.jobs, state.jobs, wasStartedHere)
    if (settled.length === 0) return
    const keys = distinctKeys(settled.map(keysForSettledJob))
    invalidate(keys)
    share(keys)
  })

  if (channel) channel.onmessage = (event) => invalidate(keysFromMessage(event.data))

  return () => {
    offChanges()
    offJobs()
    if (channel) {
      channel.onmessage = null
      channel.close()
    }
  }
}
