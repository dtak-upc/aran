/**
 * Each routed view's code chunk, by path — one table, so `App.tsx` can split on it and the rail can
 * fetch a page's chunk while the pointer is still on its link (UI audit J8-F16: a rail click on a
 * slow link showed nothing for a second). The bundler caches a module, so fetching it early and
 * again on navigation downloads it once.
 */
export const ROUTE_CHUNKS = {
  '/tenants': () => import('@/views/TenantSelectView'),
  '/dashboard': () => import('@/views/DashboardView'),
  '/projects': () => import('@/views/ProjectListView'),
  '/repositories': () => import('@/views/RepositoriesListView'),
  '/datasets': () => import('@/views/DatasetsListView'),
  '/oql': () => import('@/views/OqlPlanView'),
  '/alignments': () => import('@/views/AlignmentsView'),
  '/versions': () => import('@/views/VersionsView'),
  '/products': () => import('@/views/ProductsView'),
  '/classes': () => import('@/views/ClassesView'),
  '/activity': () => import('@/views/ActivityView'),
  '/admin': () => import('@/views/AdminView'),
} as const;

export type ChunkPath = keyof typeof ROUTE_CHUNKS;

/** Start downloading a page's code ahead of the click; a failure is the navigation's to report. */
export function prefetchRoute(path: string): void {
  const load = (ROUTE_CHUNKS as Record<string, (() => Promise<unknown>) | undefined>)[path];
  if (load) load().catch(() => {});
}
