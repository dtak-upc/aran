/**
 * The query cache's keys, one per server resource a view lists (UI Tier C7, D8).
 *
 * Kept apart from the query functions so the invalidation table (`lib/cacheInvalidation.ts`)
 * can name what a change touches without importing the API client. A key is an array so that
 * invalidating a prefix (`['products']`) reaches every project's entry under it.
 */
export const queryKeys = {
  /** The projects the caller can see. Mirrored into `stores/projectsStore`, which its views read. */
  projects: ['projects'] as const,
  /** Every repository of every project the caller can see (`GET /api/repositories`). */
  repositories: ['repositories'] as const,
  /** Every dataset of every repository the caller can see (`GET /api/datasets`). */
  datasets: ['datasets'] as const,
  /** All products' entries — the prefix an invalidation uses. */
  products: ['products'] as const,
  /** One project's data products. */
  projectProducts: (projectId: string) => ['products', projectId] as const,
  /** All projects' schema versions — the prefix an invalidation uses. */
  schemaVersions: ['schema-versions'] as const,
  /** One project's schema versions, newest first: each project has a live schema of its own. */
  projectSchemaVersions: (projectId: string) => ['schema-versions', projectId] as const,
  /** The dashboard's counts and what needs attention (also the workbench's no-schema guide). */
  dashboard: ['dashboard-summary'] as const,
  /** Every cached read of the audit log — the dashboard's recent lines and each Activity filter's pages. */
  activity: ['activity'] as const,
  /** The organization's members (names for the Activity page's actor filter). */
  members: ['members'] as const,
  /** The organization's licence — what an owner's Export is allowed to do. */
  license: (tenantId: string) => ['license', tenantId] as const,
  /** Every project's query-engine catalog — the prefix an invalidation uses. */
  queryCatalog: ['query-catalog'] as const,
  /** The query engine's catalog of one project's live schema — the workbench's schema. */
  projectQueryCatalog: (projectId: string) => ['query-catalog', projectId] as const,
  /**
   * What every visible product's OQL names (UI Tier C1) — "Used by" on dataset and class pages.
   * Its own prefix, not under `products`: the per-project lists are invalidated by product writes
   * alone, this also by a promote (a class can leave the schema).
   */
  productReferences: ['product-references'] as const,
  /** One product's object-page facts: its sources (leaves and copy ages) and its readers. */
  productFacts: ['product-facts'] as const,
  productSources: (productId: string) => ['product-facts', productId, 'sources'] as const,
  productUsage: (productId: string) => ['product-facts', productId, 'usage'] as const,
  /** What uses a dataset — the prefix an invalidation uses, then one dataset's entry. */
  datasetUsages: ['dataset-usage'] as const,
  datasetUsage: (datasetId: string) => ['dataset-usage', datasetId] as const,
  /** What uses a repository's datasets together — under the same prefix, so it moves with them. */
  repositoryUsage: (repositoryId: string, datasetIds: readonly string[]) =>
    ['dataset-usage', 'repository', repositoryId, datasetIds.join(',')] as const,
  /** What each relational engine can do (`GET /api/relational-engines`) — a constant of the build. */
  relationalEngines: ['relational-engines'] as const,
  /** The Singer taps this deployment offers (`GET /api/singer-taps`); empty is "the feature is off". */
  singerTaps: ['singer-taps'] as const,
  /** The published repository-kind schema (`GET /api/repository-types`) the connector gallery draws. */
  repositoryTypes: ['repository-types'] as const,
}

export type CacheKey = readonly string[]
