import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { useInfiniteQuery, useQueries, useQuery, type QueryClient } from '@tanstack/react-query'
import { queries } from '@/services/queries'
import useProjectsStore from '@/stores/projectsStore'
import {
  datasetCountsByRepository, datasetListFrom, placedRepositories, projectDatasetsFrom, type DatasetListLoad,
  type ProjectDatasetLoad,
} from '@/lib/listLoads'
import type { ActivityFilter } from '@/lib/activity'
import type { DataProduct, DataRepository, Project } from '@/services/types'

/**
 * Per-resource hooks over the query cache (UI Tier C7, D8): what the list views used to fetch in
 * a mount effect into `useState`. Each one paints from the cache when it has an answer and re-reads
 * underneath (stale-while-revalidate, J8-F18), and is invalidated by the table in
 * `lib/cacheInvalidation.ts` — never by the view that happened to make the change.
 */

export const useRepositories = () => useQuery(queries.repositories())
export const useDatasets = () => useQuery(queries.datasets())
/** One project's versions; nothing is read until there is a project. */
export const useSchemaVersions = (projectId: string | null | undefined) =>
  useQuery({ ...queries.schemaVersions(projectId ?? ''), enabled: !!projectId })
export const useDashboardSummary = (options: { enabled?: boolean } = {}) =>
  useQuery({ ...queries.dashboard(), enabled: options.enabled ?? true })
/** One project's catalog; nothing is read until there is a project. */
export const useQueryCatalog = (projectId: string | null | undefined) =>
  useQuery({ ...queries.queryCatalog(projectId ?? ''), enabled: !!projectId })

/** The dashboard's recent audit lines — the same read, scoping and names as the Activity page (C5). */
export const useRecentActivity = () => useQuery(queries.recentActivity())

/** The Activity page's log under one filter; `fetchNextPage` is "Load older". */
export const useActivityPages = (filter: ActivityFilter) => useInfiniteQuery(queries.activityPages(filter))

export const useTenantMembers = (options: { enabled?: boolean } = {}) =>
  useQuery({ ...queries.members(), enabled: options.enabled ?? true })

/** The server's published constants, asked only once a form that needs them is open. */
export const useRelationalEngines = (options: { enabled?: boolean } = {}) =>
  useQuery({ ...queries.relationalEngines(), enabled: options.enabled ?? true })
export const useSingerTaps = (options: { enabled?: boolean } = {}) =>
  useQuery({ ...queries.singerTaps(), enabled: options.enabled ?? true })
export const useRepositoryTypes = (options: { enabled?: boolean } = {}) =>
  useQuery({ ...queries.repositoryTypes(), enabled: options.enabled ?? true })

/** The licence of one organization; nothing is asked until its id is known. */
export function useLicense(tenantId: string | null | undefined) {
  return useQuery({ ...queries.license(tenantId ?? ''), enabled: !!tenantId })
}

/** One project's data products; nothing is asked until a project is chosen. */
export function useProjectProducts(projectId: string | null | undefined) {
  return useQuery({ ...queries.projectProducts(projectId ?? ''), enabled: !!projectId })
}

/** What every visible product reads — "Used by" on dataset and class pages (UI Tier C1). */
export const useProductReferences = (options: { enabled?: boolean } = {}) =>
  useQuery({ ...queries.productReferences(), enabled: options.enabled ?? true })

/** A product's sources, once its project is known. */
export function useProductSources(projectId: string | null, productId: string, enabled = true) {
  return useQuery({ ...queries.productSources(projectId ?? '', productId), enabled: enabled && !!projectId })
}

/** A product's readers and builds, once its project is known. */
export function useProductUsage(projectId: string | null, productId: string, enabled = true) {
  return useQuery({ ...queries.productUsage(projectId ?? '', productId), enabled: enabled && !!projectId })
}

export interface ProductLookup {
  product: DataProduct | null
  /** Every visible project's products answered and none is this one. */
  notFound: boolean
  /**
   * The project list itself could not be read, so no product list could be asked: the lookup has
   * failed, not stalled (review of C1 — it used to say "Looking for this data product…" forever).
   */
  projectsFailed: boolean
  /** The projects whose lists could not be read, while the product has not been found. */
  failedProjects: string[]
  loading: boolean
  retry: () => void
}

const NO_PROJECT_IDS: string[] = []

/**
 * A product by id, for its page (`/products/:productId`, UI Tier C1). Products are listed per
 * project, so the page reads a project's list through the same cache the list view uses and finds
 * the product in it.
 *
 * The active project's list is read first — it is the one the page was almost always opened from,
 * and already cached then — and the other projects' lists only when the product is not in it
 * (review of C1: C7's rule is not one request per project for one object). "Not found" is said only
 * when every list answered (the J8-F2 rule): a project whose list failed may hold it. A project list
 * that failed to load is a failure with a Retry, never "looking…" forever.
 */
export function useProductById(productId: string): ProductLookup {
  const { projects, status, load } = useProjectsLoaded(undefined)
  const activeProjectId = useProjectsStore((s) => s.activeProjectId)
  const projectIds = status === 'ready' ? projects.map((p) => p.id) : NO_PROJECT_IDS
  // The active project first; the rest wait until its answer is in and does not hold the product.
  const first = projectIds.includes(activeProjectId ?? '') ? activeProjectId : null
  const ordered = first ? [first, ...projectIds.filter((id) => id !== first)] : projectIds
  const firstList = useQuery({ ...queries.projectProducts(first ?? ''), enabled: !!first })
  const foundFirst = firstList.data?.find((p) => p.id === productId) ?? null
  const askOthers = !first || (firstList.data !== undefined && !foundFirst) || firstList.error != null
  const others = useQueries({
    queries: ordered.filter((id) => id !== first).map((id) => ({ ...queries.projectProducts(id), enabled: askOthers })),
  })
  const lists = first ? [firstList, ...others] : others
  let product: DataProduct | null = foundFirst
  if (!product) {
    for (const list of others) {
      product = list.data?.find((p) => p.id === productId) ?? null
      if (product) break
    }
  }
  const failedProjects = product ? [] : ordered.filter((_, i) => lists[i].error != null && !lists[i].isFetching)
  const allAnswered = status === 'ready' && lists.every((l) => l.data !== undefined)
  const projectsFailed = !product && status === 'error'
  return {
    product,
    notFound: !product && allAnswered && failedProjects.length === 0,
    projectsFailed,
    failedProjects: failedProjects.map((id) => projects.find((p) => p.id === id)?.name ?? id),
    // A list not yet asked (the others, while the active project's answer is out) is pending too.
    loading: !product && !projectsFailed && (status !== 'ready' || lists.some((l) => l.isPending)),
    retry: () => {
      if (useProjectsStore.getState().status === 'error') void load()
      for (const l of lists) if (l.error) void l.refetch()
    },
  }
}

/** Stable empties: a view's memos and effects keyed on a list must not re-run every render. */
const NO_REPOSITORIES: DataRepository[] = []
const NO_ROWS: DatasetListLoad['datasets'] = []
const NO_COUNTS: Record<string, number> = {}

/**
 * A read's failure while nothing is re-reading it. During a Retry (or any re-read) the failure
 * steps aside, so the list shows its loading state — or the rows it still has — and the retry is
 * seen to happen; the old fan-out cleared its error the same way when it started again.
 */
function settledError(query: { error: unknown; isFetching: boolean }): unknown {
  return query.isFetching ? null : query.error
}

/**
 * An unreadable project list as a list's error — every list joins it — or null unless the project
 * list failed to load.
 */
function projectsLoadError(status: string, loadError: unknown): unknown {
  return status === 'error' ? (loadError ?? new Error('Failed to load projects')) : null
}

/**
 * The project list, loaded once per page unless the store already has it. The list itself still
 * lives in `stores/projectsStore` (its other consumers read it there); the lists below join it for
 * names and colours, and an unreadable project list is their error too — a row with the wrong
 * project, or a wizard with none to offer, is not a list worth showing.
 */
function useProjectsLoaded(repositories: readonly DataRepository[] | undefined) {
  const projects = useProjectsStore((s) => s.projects)
  const status = useProjectsStore((s) => s.status)
  const loadError = useProjectsStore((s) => s.loadError)
  const load = useProjectsStore((s) => s.load)
  // A re-read of a list already held (the cover's below, or any page's): the rows of a project it
  // is about to return are not placed yet, so "not found" waits for it (review 2 of C7).
  const reloading = useProjectsStore((s) => s.loading)
  useEffect(() => {
    // Read live, not off the render: another view may have loaded it in the meantime. A list
    // that failed on another page is asked again here, as the fan-out this replaces did.
    const now = useProjectsStore.getState().status
    if (now === 'idle' || now === 'error') void load()
  }, [load])
  useProjectsCover(repositories, projects, status, load)
  return { projects, status, loadError, load, reloading }
}

/**
 * Re-read the project list when a workspace read names a project it does not hold (review of C7).
 * Nothing announces a project created, or a membership granted, in another tab or by another
 * member, and the store loads once per page; the workspace reads, re-read on every mount, see
 * that project's repositories first. Their rows wait out of the list (`placedRepositories`) until
 * the project is known — never shown under "Unknown". Each unknown project is asked for once per
 * mount: one the re-read still does not return (a membership revoked between the two reads) stays
 * out rather than re-asking on every render.
 */
function useProjectsCover(
  repositories: readonly DataRepository[] | undefined,
  projects: readonly Project[],
  status: string,
  load: () => Promise<unknown>,
) {
  const asked = useRef<Set<string>>(new Set())
  // Before paint: the re-read marks the store as loading at once, so a list that cannot place a
  // row yet never paints "not found" for it first (review 2 of C7).
  useLayoutEffect(() => {
    if (status !== 'ready' || !repositories) return
    const known = new Set(projects.map((p) => p.id))
    const unknown = repositories.map((r) => r.projectId).filter((id) => !known.has(id) && !asked.current.has(id))
    if (unknown.length === 0) return
    for (const id of unknown) asked.current.add(id)
    void load()
  }, [repositories, projects, status, load])
}

export interface DatasetListState extends DatasetListLoad {
  /** Nothing to show yet: the project list or either workspace read has not answered. */
  loading: boolean
  /**
   * The rows on screen are the last answer and a re-read is out. A claim about what the list does
   * NOT hold ("not found") waits for it: the row may be in the answer still on its way.
   */
  refreshing: boolean
  /** Re-read whatever failed, from the server. */
  retry: () => void
}

/**
 * The Datasets view's list: every visible dataset with its project and repository, from two
 * workspace-wide reads (J8-F2) instead of one request per project and per repository.
 */
export function useDatasetList(): DatasetListState {
  const repositories = useRepositories()
  const datasets = useDatasets()
  const { projects, status, loadError, load, reloading } = useProjectsLoaded(repositories.data)
  const projectsReady = status === 'ready'
  const loaded = useMemo(
    () => datasetListFrom(projects, repositories.data ?? [], datasets.data ?? []),
    [projects, repositories.data, datasets.data],
  )
  const error = projectsLoadError(status, loadError) ?? settledError(repositories) ?? settledError(datasets) ?? null
  const loading = error == null && (!projectsReady || repositories.data === undefined || datasets.data === undefined)
  return {
    ...loaded,
    // Nothing a failed read left behind is shown as the list (J2-F22).
    repositories: error == null ? loaded.repositories : NO_REPOSITORIES,
    datasets: error == null ? loaded.datasets : NO_ROWS,
    error,
    loading,
    refreshing: !loading && (repositories.isFetching || datasets.isFetching || reloading),
    retry: () => {
      if (status === 'error') void load()
      void repositories.refetch()
      void datasets.refetch()
    },
  }
}

export interface RepositoryListState {
  repositories: DataRepository[]
  loading: boolean
  error: unknown
  /**
   * Each repository's dataset count, or no entry while the dataset list is unread — the delete
   * confirmation then says "every dataset" rather than a number it does not have (J2-F22). A
   * cached answer being re-read, or one a re-read failed to confirm, is unread too: the typed-name
   * confirmation of the widest delete in the product must not understate it from a list another
   * tab or member has since grown (review of C7).
   */
  datasetCounts: Record<string, number>
  /**
   * Each repository's dataset count as last read, for display — never for the delete above. A
   * re-read keeps it on screen beside `datasetCountsState` rather than hiding it (review 2 of C7).
   */
  knownDatasetCounts: Record<string, number>
  /** `updating`: a re-read is out; `failed`: the last read failed (counts, if any, are older). */
  datasetCountsState: 'settled' | 'updating' | 'failed'
  /** When the counts shown were read (ms), for "as of" beside a failure. */
  datasetCountsReadAt: number
  retry: () => void
}

/**
 * The Repositories view's list, with each repository's dataset count from the workspace-wide
 * dataset read. The list does not wait on the counts (review of UA2): Register goes live as soon
 * as the repositories are known.
 */
export function useRepositoryList(): RepositoryListState {
  const repositories = useRepositories()
  const datasets = useDatasets()
  const { projects, status, loadError, load } = useProjectsLoaded(repositories.data)
  const placed = useMemo(
    () => (repositories.data ? placedRepositories(projects, repositories.data) : NO_REPOSITORIES),
    [projects, repositories.data],
  )
  const countsSettled = datasets.data !== undefined && !datasets.isFetching && datasets.error == null
  const knownDatasetCounts = useMemo(
    () => (repositories.data && datasets.data ? datasetCountsByRepository(repositories.data, datasets.data) : NO_COUNTS),
    [repositories.data, datasets.data],
  )
  const datasetCounts = countsSettled ? knownDatasetCounts : NO_COUNTS
  const error = projectsLoadError(status, loadError) ?? settledError(repositories) ?? null
  return {
    repositories: error == null ? placed : NO_REPOSITORIES,
    loading: error == null && (status !== 'ready' || repositories.data === undefined),
    error,
    datasetCounts,
    knownDatasetCounts,
    datasetCountsState: datasets.isFetching ? 'updating' : datasets.error != null ? 'failed' : 'settled',
    datasetCountsReadAt: datasets.dataUpdatedAt,
    retry: () => {
      if (status === 'error') void load()
      void repositories.refetch()
      if (datasets.error) void datasets.refetch()
    },
  }
}

/**
 * One project's datasets for Alignments' imperative project switch (J4-F24), read through the
 * cache: the two workspace-wide reads (J8-F2) instead of a request per repository, shared with
 * the Datasets and Repositories views. Always asks the server (a switch re-reads, as it did);
 * concurrent asks share one request. Never throws — a failure is the result's `error`.
 */
export async function readProjectDatasets(client: QueryClient, projectId: string): Promise<ProjectDatasetLoad> {
  try {
    const [repositories, datasets] = await Promise.all([
      client.fetchQuery({ ...queries.repositories(), staleTime: 0 }),
      client.fetchQuery({ ...queries.datasets(), staleTime: 0 }),
    ])
    return projectDatasetsFrom(projectId, repositories, datasets)
  } catch (error: unknown) {
    return { datasets: [], error }
  }
}
