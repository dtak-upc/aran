import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query'
import { api } from './api'
import { queryKeys } from './queryKeys'
import { filterKey, queryOf, type ActivityFilter } from '@/lib/activity'

/**
 * One query definition per server resource a view lists (UI Tier C7, D8): the key, and the
 * `api.ts` call that answers it. Hooks (`hooks/queries.ts`) and imperative reads
 * (`queryClient.fetchQuery`) both start here, so a resource is read one way wherever it is read.
 */

/**
 * How long the workbench's catalog counts as fresh: its existing focus throttle (J5-F20). It walks
 * the whole ACTIVE schema, so it is not re-read on every mount the way a list is; a promote
 * reaches it through invalidation instead (J8-F18), in this tab or another.
 */
export const CATALOG_STALE_MS = 15_000

/**
 * How long after its last answer a return to the tab may re-read a workspace-wide list (review of
 * C7). `GET /api/datasets` loads every dataset's column profiles server-side (eager, register
 * live claim 4) for a response that carries none, and with `staleTime: 0` every alt-tab back to
 * Datasets or Repositories paid it again. A mount still re-reads (a return visit is never served
 * the cache alone), and writes and jobs invalidate these lists whatever their age; only another
 * member's change waits up to this long to appear on a return to the tab.
 */
export const WORKSPACE_FOCUS_REREAD_MS = 30_000

/**
 * How long a product's planned sources count as fresh. Planning it is the optimizer's whole pass,
 * and every change that moves the answer in this browser invalidates it; only another member's
 * change waits this long, as for the workspace lists.
 */
export const PRODUCT_PLAN_STALE_MS = 60_000

/**
 * What the server publishes about itself — its relational engines, its Singer taps, its repository
 * kinds — is fixed for the life of the deployment, so it is read once and kept: no re-read on a
 * mount, a return to the tab or a reconnect. A failed read has no answer to keep, so the next
 * open of a form that needs it, or its Retry, asks again.
 */
const SERVER_CONSTANT = {
  staleTime: Infinity,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
} as const

/** `refetchOnWindowFocus` for the workspace-wide lists: only once the last answer is that old. */
function afterWorkspaceQuietPeriod(query: { state: { dataUpdatedAt: number; errorUpdatedAt: number } }): boolean {
  const lastAnswer = Math.max(query.state.dataUpdatedAt, query.state.errorUpdatedAt)
  return Date.now() - lastAnswer >= WORKSPACE_FOCUS_REREAD_MS
}

/** Lines the Activity page asks for at a time; each "Load older" asks for this many more. */
export const ACTIVITY_PAGE_SIZE = 50

/** Lines the dashboard's recent-activity card shows. */
export const RECENT_ACTIVITY_LINES = 15

export const queries = {
  projects: () =>
    queryOptions({ queryKey: queryKeys.projects, queryFn: () => api.listProjects() }),

  repositories: () =>
    queryOptions({
      queryKey: queryKeys.repositories,
      queryFn: () => api.listVisibleRepositories(),
      refetchOnWindowFocus: afterWorkspaceQuietPeriod,
    }),

  datasets: () =>
    queryOptions({
      queryKey: queryKeys.datasets,
      queryFn: () => api.listVisibleDatasets(),
      refetchOnWindowFocus: afterWorkspaceQuietPeriod,
    }),

  projectProducts: (projectId: string) =>
    queryOptions({ queryKey: queryKeys.projectProducts(projectId), queryFn: () => api.listProducts(projectId) }),

  schemaVersions: (projectId: string) =>
    queryOptions({
      queryKey: queryKeys.projectSchemaVersions(projectId),
      queryFn: () => api.listSchemaVersions(projectId),
    }),

  dashboard: () =>
    queryOptions({ queryKey: queryKeys.dashboard, queryFn: () => api.getDashboardSummary() }),

  queryCatalog: (projectId: string) =>
    queryOptions({
      queryKey: queryKeys.projectQueryCatalog(projectId),
      queryFn: () => api.queryEngineCatalog(projectId),
      staleTime: CATALOG_STALE_MS,
    }),

  /**
   * What every visible product reads (UI Tier C1). It lowers each product's OQL against the ACTIVE
   * catalog server-side, so it is throttled like the catalog it is read against, and a promote or
   * product write reaches it through invalidation instead.
   */
  productReferences: () =>
    queryOptions({
      queryKey: queryKeys.productReferences,
      queryFn: () => api.listProductReferences(),
      staleTime: CATALOG_STALE_MS,
    }),

  /**
   * What one product reads. Answered by `rewrite-oql` — a full Volcano pass, P1's cost — so it is
   * not re-planned on every return to the Overview tab (review of C1): what moves it (a promote, a
   * dataset written or refreshed, a product write) invalidates `productFacts` whatever its age.
   */
  productSources: (projectId: string, productId: string) =>
    queryOptions({
      queryKey: queryKeys.productSources(productId),
      queryFn: () => api.getProductSources(projectId, productId),
      staleTime: PRODUCT_PLAN_STALE_MS,
    }),

  productUsage: (projectId: string, productId: string) =>
    queryOptions({
      queryKey: queryKeys.productUsage(productId),
      queryFn: () => api.getProductUsage(projectId, productId),
    }),

  /** The newest few audit lines the caller may see — the dashboard's card. */
  recentActivity: () =>
    queryOptions({
      queryKey: [...queryKeys.activity, 'recent'],
      queryFn: () => api.listActivity({ limit: RECENT_ACTIVITY_LINES }),
    }),

  /**
   * The Activity page's log under one filter, paged backwards by cursor: each page is read with
   * the previous one's `next`, and a re-read re-asks every loaded page in order, so what is on
   * screen stays one consistent list.
   */
  activityPages: (filter: ActivityFilter) =>
    infiniteQueryOptions({
      queryKey: [...queryKeys.activity, 'pages', ...filterKey(filter)],
      queryFn: ({ pageParam }) => api.listActivity({ ...queryOf(filter), before: pageParam, limit: ACTIVITY_PAGE_SIZE }),
      initialPageParam: null as string | null,
      getNextPageParam: (last) => (last.hasMore ? last.next : undefined),
    }),

  members: () =>
    queryOptions({ queryKey: queryKeys.members, queryFn: () => api.listTenantMembers() }),

  license: (tenantId: string) =>
    queryOptions({ queryKey: queryKeys.license(tenantId), queryFn: () => api.getLicense(tenantId) }),

  relationalEngines: () =>
    queryOptions({ queryKey: queryKeys.relationalEngines, queryFn: () => api.listRelationalEngines(), ...SERVER_CONSTANT }),

  singerTaps: () =>
    queryOptions({ queryKey: queryKeys.singerTaps, queryFn: () => api.listSingerTaps(), ...SERVER_CONSTANT }),

  repositoryTypes: () =>
    queryOptions({ queryKey: queryKeys.repositoryTypes, queryFn: () => api.listRepositoryTypes(), ...SERVER_CONSTANT }),
}
