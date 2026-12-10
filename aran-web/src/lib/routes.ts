import { matchPath } from 'react-router-dom';
import { projectPath } from './objectPaths';

/**
 * What each workspace route is called — the one table the page title, the top bar's crumbs and the
 * screen-reader heading read, and that names the rail's links and the command palette's pages
 * through `lib/navigation` (UI audit J8-F10: every route was titled "Aran"; J8-F16: crumbs were
 * URL slugs and raw ids, and the active project was shown on pages it does not scope).
 *
 * `projectScoped` marks the pages whose content is the active project's: Alignments (its model),
 * Data products (its products) and the workbench (its worksheets and the project a product is
 * saved into), and the schema pages — each project has a schema of its own, so its versions and
 * integrated classes are the active project's. The rest are tenant-wide — the Datasets and
 * Repositories lists aggregate every project — so a project crumb there would misstate what is
 * shown.
 *
 * `ownHeading` marks a page that renders its own `<h1>` (the workbench's "Query workbench"); the
 * shell renders a visually hidden one for the rest, so every page has exactly one.
 */
export interface RouteMeta {
  pattern: string;
  title: string;
  /** The list page an object route sits under, as its parent crumb. */
  parent?: string;
  projectScoped?: boolean;
  ownHeading?: boolean;
}

export const ROUTES: readonly RouteMeta[] = [
  { pattern: '/dashboard', title: 'Home' },
  { pattern: '/projects', title: 'Projects' },
  { pattern: '/activity', title: 'Activity' },
  { pattern: '/repositories', title: 'Repositories' },
  { pattern: '/repositories/:repositoryId', title: 'Repository', parent: '/repositories' },
  { pattern: '/datasets', title: 'Datasets' },
  { pattern: '/datasets/:datasetId', title: 'Dataset', parent: '/datasets' },
  { pattern: '/alignments', title: 'Alignments', projectScoped: true },
  { pattern: '/versions', title: 'Schema versions', projectScoped: true },
  { pattern: '/classes', title: 'Integrated classes', projectScoped: true },
  { pattern: '/classes/:name', title: 'Integrated class', parent: '/classes', projectScoped: true },
  { pattern: '/products', title: 'Data products', projectScoped: true },
  { pattern: '/products/:productId', title: 'Data product', parent: '/products', projectScoped: true },
  { pattern: '/oql', title: 'Query workbench', projectScoped: true, ownHeading: true },
  { pattern: '/tenants', title: 'Organization' },
];

export function routeMeta(pathname: string): RouteMeta | null {
  return ROUTES.find((r) => matchPath({ path: r.pattern, end: true }, pathname)) ?? null;
}

export interface Crumb {
  label: string;
  /** Where the crumb goes; absent for the current page. */
  to?: string;
}

/**
 * The trail for a page: the active project on a project page, then the page — or, on an object
 * page, its list and then the object by name. Never a slug or an id: an object whose name is not
 * known yet reads "…" rather than its UUID.
 */
export function crumbsFor(
  pathname: string,
  ctx: { project?: { id: string; name: string } | null; objectName?: string | null },
): Crumb[] {
  const meta = routeMeta(pathname);
  if (!meta) return [{ label: 'Home', to: '/dashboard' }];
  const out: Crumb[] = [];
  if (meta.projectScoped && ctx.project) {
    out.push({ label: ctx.project.name, to: projectPath(ctx.project.id) });
  }
  if (meta.parent) {
    const parent = routeMeta(meta.parent);
    out.push({ label: parent?.title ?? meta.parent, to: meta.parent });
    out.push({ label: ctx.objectName || '…' });
  } else {
    out.push({ label: meta.title });
  }
  return out;
}

/** The browser tab's title: the object or page, then the product — "acm_papers.csv · Datasets · Aran". */
export function documentTitle(pathname: string, objectName?: string | null): string {
  const meta = routeMeta(pathname);
  if (!meta) return 'Aran';
  if (meta.parent) {
    const parent = routeMeta(meta.parent);
    return `${objectName ? `${objectName} · ` : ''}${parent?.title ?? meta.title} · Aran`;
  }
  return `${meta.title} · Aran`;
}

/** The page's heading, for the shell's visually hidden `<h1>`. */
export function pageHeading(pathname: string, objectName?: string | null): string {
  const meta = routeMeta(pathname);
  if (!meta) return 'Aran';
  if (meta.parent) return objectName ? `${meta.title} ${objectName}` : meta.title;
  return meta.title;
}
