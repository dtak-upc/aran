import { ROUTES } from './routes';

/** A workspace page's icon, by name — `components/navIcons` maps it to the drawn icon. */
export type NavIconKey =
  'home' | 'folder' | 'database' | 'file' | 'layers' | 'history' | 'boxes' | 'package' | 'terminal' | 'shield' | 'scroll';

export interface WorkspaceDestination {
  to: string;
  /** The page's route title, so the rail, the palette and the page's own heading say one name. */
  label: string;
  /** The connect → integrate → consume step the rail groups it under; null for the pages above them. */
  group: 'Connect' | 'Integrate' | 'Consume' | null;
  icon: NavIconKey;
  /** What the palette says beside it. */
  hint: string;
  /** Words people type for it that are not its name (J7-F20: "users" and "tokens" found nothing). */
  keywords?: string;
}

function page(to: string, rest: Omit<WorkspaceDestination, 'to' | 'label'>): WorkspaceDestination {
  const meta = ROUTES.find((r) => r.pattern === to);
  if (!meta) throw new Error(`${to} has no entry in ROUTES`);
  return { to, label: meta.title, ...rest };
}

/**
 * The workspace's destinations, in order: the rail's links (grouped by `group`) and the command
 * palette's pages are both this list, so a page added here is offered by both. Administration is
 * not here: owners reach it from the account panel, and the palette appends it for them.
 */
export const WORKSPACE_NAV: readonly WorkspaceDestination[] = [
  page('/dashboard', { group: null, icon: 'home', hint: 'dashboard' }),
  page('/projects', { group: null, icon: 'folder', hint: 'workspaces' }),
  page('/activity', { group: null, icon: 'scroll', hint: 'what happened · who did it', keywords: 'audit log history events changes who' }),
  page('/repositories', { group: 'Connect', icon: 'database', hint: 'connect · sources', keywords: 'connections databases taps iceberg' }),
  page('/datasets', { group: 'Connect', icon: 'file', hint: 'connect · tables and files', keywords: 'tables files uploads' }),
  page('/alignments', { group: 'Integrate', icon: 'layers', hint: 'integrate · build the model', keywords: 'mappings join discovery compile rebuild' }),
  page('/versions', { group: 'Integrate', icon: 'history', hint: 'integrate · history · compare · roll back', keywords: 'history diff promote rollback' }),
  page('/classes', { group: 'Integrate', icon: 'boxes', hint: 'integrate · the active schema', keywords: 'lineage properties used by' }),
  page('/products', { group: 'Consume', icon: 'package', hint: 'consume · published views', keywords: 'jdbc agents mcp iceberg cubes' }),
  page('/oql', { group: 'Consume', icon: 'terminal', hint: 'consume · OQL & SQL', keywords: 'query run explain' }),
];
