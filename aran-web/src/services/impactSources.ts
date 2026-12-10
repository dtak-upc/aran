import type { QueryClient } from '@tanstack/react-query'
import type { DatasetImpactSources } from '@/lib/impact'
import { api } from './api'
import { queries } from './queries'

/**
 * Where a dataset or repository page's "Used by" reads from: each project's integration model from
 * the server, and the catalog and product references through the cache, which the workbench and
 * the class pages share and which a write or promote that moves either re-reads
 * (lib/cacheInvalidation.ts). The two delete confirmations build their own sources.
 *
 * The catalog is the live schema of `projectId`, the project the datasets belong to: no other
 * project's schema can read them.
 */
export function cachedImpactSources(
  projects: DatasetImpactSources['projects'],
  client: QueryClient,
  projectId: string,
): DatasetImpactSources {
  return {
    projects,
    getModel: (id: string) => api.getModel(id),
    catalog: () => client.fetchQuery(queries.queryCatalog(projectId)),
    productReferences: () => client.fetchQuery(queries.productReferences()),
  }
}
