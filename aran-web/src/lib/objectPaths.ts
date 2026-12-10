import type { CatalogClass, QueryCatalog } from '@/services/types';

// An object's address is built here, its id encoded, rather than spelled at each link: a hand-spelled
// route is one that can skip the encoding or drift from the route table.

/**
 * An integrated class's page lives at `/classes/:name` (UI Tier C1, audit J4-F19), named by the
 * class's local name — the name OQL writes, unique in the active schema because a colliding mint
 * is refused (integrated IRIs are minted from labels). Never by IRI: an address a
 * person reads and shares should say the class.
 */
export function classPath(name: string): string {
  return `/classes/${encodeURIComponent(name)}`;
}

/** The class an address names in the active catalog, or null. */
export function classByName(catalog: QueryCatalog | undefined, name: string): CatalogClass | null {
  return catalog?.classes.find((c) => c.name === name) ?? null;
}

/** A dataset's page, opened on `tab` when one is given. */
export function datasetPath(id: string, tab?: string): string {
  return `/datasets/${encodeURIComponent(id)}${tab ? `?tab=${encodeURIComponent(tab)}` : ''}`;
}

export function productPath(id: string): string {
  return `/products/${encodeURIComponent(id)}`;
}

/** A repository's own page; {@link repositorySheetPath} is the list's quick look at it. */
export function repositoryPath(id: string): string {
  return `/repositories/${encodeURIComponent(id)}`;
}

export function repositorySheetPath(id: string): string {
  return `/repositories?repo=${encodeURIComponent(id)}`;
}

/** A project's panel on the projects list — projects have no page of their own. */
export function projectPath(id: string): string {
  return `/projects?project=${encodeURIComponent(id)}`;
}
