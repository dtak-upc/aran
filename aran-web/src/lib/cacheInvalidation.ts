/**
 * What each server change makes stale in the query cache — the one table (UI Tier C7: J8-F18's
 * "invalidate the catalog on promote", and the job half of D8's invalidation).
 *
 * Pure: no client, no store. `services/queryClient.ts` applies it to the app's one client, from
 * three directions — a write this tab made (`services/serverChanges.ts`, announced by `http.ts`),
 * a job ending (`stores/jobsStore.ts`), and a write another tab of this browser made (a
 * BroadcastChannel) — so whichever view made a change, every view that lists what it touched
 * re-reads it.
 */
import { isTerminal } from '@/lib/jobs'
import { queryKeys, type CacheKey } from '@/services/queryKeys'
import type { ServerChange } from '@/services/serverChanges'
import type { Job } from '@/services/types'

/**
 * A promote or rollback moves the ACTIVE version: the workbench's catalog names its classes
 * (J8-F18, J5-F20), the versions list its status, the dashboard its number and its "needs attention"
 * (a draft is promoted, products turn STALE), the audit log a `schema.promoted` line, and every
 * READY MATERIALIZED product not built on it turns STALE (`DataProductService.markStaleForVersionChange`).
 */
const SCHEMA: CacheKey[] = [
  queryKeys.queryCatalog, queryKeys.schemaVersions, queryKeys.dashboard, queryKeys.products, queryKeys.activity,
  // What products read is lowered against the ACTIVE schema, and a promote re-checks every VIRTUAL
  // product (UI Tier C1, J6-F12): both the "used by" lists and a product's own sources move.
  queryKeys.productReferences, queryKeys.productFacts, queryKeys.datasetUsages,
  // Each dataset row says whether queries read it and which copy: a promote or rollback moves both.
  queryKeys.datasets,
]

export function keysForChange(change: ServerChange): CacheKey[] {
  switch (change) {
    case 'schema':
      return SCHEMA
    case 'sources':
      // A dataset deleted, renamed or re-read changes the leaves a product's page lists.
      return [queryKeys.repositories, queryKeys.datasets, queryKeys.dashboard, queryKeys.productFacts, queryKeys.datasetUsages]
    case 'products':
      // The dashboard lists a failed or stale product among what needs attention (C5); what
      // products read, and each product's page, move with the product (C1).
      return [queryKeys.products, queryKeys.dashboard, queryKeys.productReferences, queryKeys.productFacts, queryKeys.datasetUsages]
    case 'members':
      // The project list carries the caller's own role in each project, and Activity a line for
      // every add, role change and removal.
      return [queryKeys.projects, queryKeys.activity]
    case 'role':
      // Only the project list carries the caller's role; the projects store re-reads it too.
      return [queryKeys.projects]
  }
}

/**
 * What a job's end makes stale, by its type (the `jobType` strings `lib/jobs.ts` names).
 * Job types that write nothing a list caches — profiling, join discovery, constraint discovery —
 * invalidate nothing: their own panels re-read what they wrote.
 */
export function keysForSettledJob(job: Pick<Job, 'jobType' | 'status'>): CacheKey[] {
  switch (job.jobType) {
    case 'dataset:bootstrap':
    case 'operator:bootstrapping:bootstrap':
    case 'dataset:import':
      // A row's status (PENDING → READY/FAILED) and the dashboard's bootstrapped count.
      return [queryKeys.datasets, queryKeys.dashboard]
    case 'dataset:refresh':
    case 'dataset:version':
    case 'dataset:version-apply':
      // A new copy: the row, the catalog's per-source `copyRefreshedAt` (W-B4), and the copy age
      // a product page lists for each dataset it reads (C1, J6-F2). A new version held for review
      // changes no copy, but its row now reads DRIFTED with a version waiting (J2-F23) — the same
      // keys either way.
      return [queryKeys.datasets, queryKeys.dashboard, queryKeys.queryCatalog, queryKeys.productFacts]
    case 'product:materialize':
      // The row; the dashboard's "needs attention", which a product leaves or enters as its build
      // ends (C5); and the product page's builds (C1, J6-F9).
      return [queryKeys.products, queryKeys.dashboard, queryKeys.productFacts]
    case 'model:compile':
    case 'model:incremental-integrate':
      // A new DRAFT version: the versions list, the dashboard's "draft waiting" line and the
      // dataset rows, which name the draft that holds them.
      return [queryKeys.schemaVersions, queryKeys.dashboard, queryKeys.datasets]
    default:
      return []
  }
}

/**
 * The jobs that ended between two states of the jobs store: terminal now, and either seen live
 * before or started by this tab (`wasStartedHere`) — a retry fast enough to finish before its
 * stream opened still counts. A job first seen already finished, in a history load, is not news:
 * whatever it changed was on the server before this tab read its lists.
 */
export function jobsSettledBetween(
  before: Readonly<Record<string, Job>>,
  after: Readonly<Record<string, Job>>,
  wasStartedHere: (jobId: string) => boolean,
): Job[] {
  const settled: Job[] = []
  for (const [id, job] of Object.entries(after)) {
    if (!isTerminal(job)) continue
    const previous = before[id]
    if (previous ? !isTerminal(previous) : wasStartedHere(id)) settled.push(job)
  }
  return settled
}

/** The distinct keys among several lists, so one change is not invalidated twice. */
export function distinctKeys(lists: readonly CacheKey[][]): CacheKey[] {
  const seen = new Map<string, CacheKey>()
  for (const keys of lists) for (const key of keys) seen.set(JSON.stringify(key), key)
  return [...seen.values()]
}
