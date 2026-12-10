import type { DataProduct, Dataset, DataRepository, Project, QueryCatalog, WorksheetSummary } from '@/services/types';
import { datasetShownName } from '@/lib/datasetName';
import { classPath, datasetPath, productPath, projectPath, repositorySheetPath } from './objectPaths';
import { fanOut } from './fanOut';
import { datasetListFrom } from './listLoads';
import { projectShownName, projectShownNames } from './projectAccess';
import { REPOSITORY_KIND_SHORT } from './repositoryKinds';
import { worksheetPath } from './workbenchStorage';

/**
 * What the ⌘K / Ctrl+K palette searches besides pages (UI audit J8-F17: "IPaper" and "acm"
 * answered "no matches" under a pill saying "Search or jump to…"). Snowsight's universal search
 * and Databricks' workspace search find objects by name; this finds the six kinds a member works
 * with, from the lists the app already reads — no search endpoint.
 *
 * Each object knows where it opens: a dataset, a data product and an integrated class their own
 * pages (C1 — a class's carries "Query in workbench"), a repository or project its panel
 * (`?repo=`, `?project=`), a saved worksheet its tab.
 *
 * A source that cannot be read is named in `unsearched`, so "no matches" is never said about
 * something that was not searched (UI audit §1).
 */

export type PaletteObjectKind = 'project' | 'dataset' | 'repository' | 'product' | 'class' | 'worksheet';

export interface PaletteObject {
  kind: PaletteObjectKind;
  id: string;
  /** What a person calls it — for a dataset its display label when it has one (UI-OD8). */
  name: string;
  /**
   * The immutable identifier behind a display label (a dataset's, UI-OD8), when it differs from
   * the name: searched as well as the name, and what the palette's testid keys on, as the list's
   * testids do. Absent when the name is the identifier.
   */
  identifier?: string;
  /** Where it lives or what it is, shown beside the name. */
  detail: string;
  /** Where choosing it goes. */
  to: string;
  /** The project to make active first (a product opens in its project's list). */
  activateProject?: string;
}

export interface PaletteIndex {
  objects: PaletteObject[];
  /** What could not be searched, in words ("the products of Finance"). */
  unsearched: string[];
}

/**
 * What the palette reads. Repositories and datasets are the two workspace-wide reads the lists use
 * (UI Tier C7, J8-F2) — one request each through the query cache, never one per project; products
 * and worksheets are still read per project, so a failure there is named per project.
 */
export interface PaletteSources {
  /** The member's projects; rejects when the list cannot be read. */
  projects: () => Promise<Project[]>;
  repositories: () => Promise<DataRepository[]>;
  datasets: () => Promise<Dataset[]>;
  listProducts: (projectId: string) => Promise<DataProduct[]>;
  listWorksheets: (projectId: string) => Promise<WorksheetSummary[]>;
  /**
   * The active project's catalog: integrated classes are a project's. Null when no project is
   * chosen; a person with no project has no class to search, which is not a failure to name.
   */
  catalog: () => Promise<QueryCatalog | null>;
}

const ORDER: PaletteObjectKind[] = ['dataset', 'class', 'product', 'repository', 'project', 'worksheet'];

export const KIND_HEADINGS: Record<PaletteObjectKind, string> = {
  dataset: 'Datasets',
  class: 'Integrated classes',
  product: 'Data products',
  repository: 'Repositories',
  project: 'Projects',
  worksheet: 'Saved worksheets',
};

function settled<T>(p: Promise<T>): Promise<T | null> {
  return p.then((v) => v, () => null);
}

/** Reads every source the palette searches; never throws — a failed source is named instead. */
export async function loadPaletteIndex(src: PaletteSources): Promise<PaletteIndex> {
  const unsearched: string[] = [];
  const objects: PaletteObject[] = [];

  // `undefined` is a catalog read that failed; `null` is no project chosen.
  const [catalog, projectList] = await Promise.all([
    src.catalog().then((v) => v, () => undefined),
    settled(src.projects()),
  ]);
  // The project list itself could not be read: every kind placed by project went unsearched with it.
  const projects: Project[] = projectList ?? [];
  // A caller with no project can see no repository or dataset, so neither workspace list is read
  // (C1); otherwise both, through the query cache the lists share (C7).
  const [repositories, datasets] = projects.length === 0
    ? [[] as DataRepository[], [] as Dataset[]]
    : await Promise.all([settled(src.repositories()), settled(src.datasets())]);

  for (const p of projects) {
    // Two projects may share a name; the handle in the detail is what tells them apart.
    const shared = projectShownName(p, projects) !== p.name;
    objects.push({ kind: 'project', id: p.id, name: p.name, detail: shared ? `project · ${p.handle}` : 'project', to: projectPath(p.id) });
  }
  if (projectList === null) {
    unsearched.push('projects', 'repositories and datasets', 'data products', 'saved worksheets');
  } else if (repositories === null) {
    unsearched.push('repositories and datasets');
  } else {
    const load = datasetListFrom(projects, repositories, datasets ?? []);
    const shownNames = projectShownNames(projects);
    for (const r of load.repositories) {
      const project = shownNames[r.projectId] ?? 'project';
      objects.push({
        kind: 'repository', id: r.id, name: r.name, detail: `${REPOSITORY_KIND_SHORT[r.type] ?? r.type} · ${project}`,
        to: repositorySheetPath(r.id),
      });
    }
    if (datasets === null) unsearched.push('datasets');
    for (const d of load.datasets) {
      // Found by the label people read in the list and by the identifier queries use; the
      // identifier rides in the detail, as the dataset's own page shows it (C3 review).
      const shown = datasetShownName(d);
      const labelled = shown !== d.name;
      objects.push({
        kind: 'dataset', id: d.id, name: shown, ...(labelled ? { identifier: d.name } : {}),
        detail: `${labelled ? `${d.name} · ` : ''}${d.repoName} · ${d.projectName}`,
        to: datasetPath(d.id),
      });
    }
  }

  // One list per project, read by the one per-source helper (lib/fanOut, restored by C5): what
  // loaded, and which project's list could not be read, named as the user knows it.
  const [products, worksheets] = await Promise.all([
    fanOut(projects, (p) => `the data products of ${projectShownName(p, projects)}`, async (p) => (await src.listProducts(p.id)).map((x) => ({ x, p }))),
    fanOut(projects, (p) => `the saved worksheets of ${projectShownName(p, projects)}`, async (p) => (await src.listWorksheets(p.id)).map((x) => ({ x, p }))),
  ]);
  for (const { x, p } of products.items) {
    objects.push({
      kind: 'product', id: x.id, name: x.name, detail: `data product · ${projectShownName(p, projects)}`,
      to: productPath(x.id), activateProject: p.id,
    });
  }
  for (const { x, p } of worksheets.items) {
    objects.push({ kind: 'worksheet', id: x.id, name: x.title, detail: `worksheet · ${projectShownName(p, projects)}`, to: worksheetPath(p.id, x.id) });
  }
  unsearched.push(...products.failures.map((f) => f.name), ...worksheets.failures.map((f) => f.name));

  if (projectList !== null && projectList.length === 0) {
    // No project, so no schema and no class: nothing went unsearched.
  } else if (catalog === undefined) {
    unsearched.push('the integrated classes');
  } else if (catalog === null) {
    unsearched.push('the integrated classes (choose a project: each project has a schema of its own)');
  } else {
    for (const c of catalog.classes) {
      objects.push({
        kind: 'class', id: c.iri, name: c.name,
        detail: `class · v${catalog.versionNumber ?? '?'}`,
        to: classPath(c.name),
      });
    }
  }
  return { objects, unsearched };
}

/**
 * The last index read, so a second ⌘K within the same minute answers at once; the palette then
 * refreshes it in the background (stale-while-revalidate), and a deleted object found in a stale
 * index opens to its page's honest "not found". C7's query cache is where this belongs next.
 */
let cache: { at: number; index: PaletteIndex } | null = null;

export function cachedPaletteIndex(maxAgeMs = 60_000): { index: PaletteIndex; fresh: boolean } | null {
  if (!cache || Date.now() - cache.at > maxAgeMs) return null;
  return { index: cache.index, fresh: Date.now() - cache.at < 5_000 };
}

export async function refreshPaletteIndex(src: PaletteSources): Promise<PaletteIndex> {
  const index = await loadPaletteIndex(src);
  cache = { at: Date.now(), index };
  return index;
}

export function clearPaletteCache(): void {
  cache = null;
}

/**
 * Each object's option testid, keyed `kind:id`: `palette-<kind>-<name>` (the identifier behind a
 * display label, as the lists' testids key on), with `-<id>` appended to every later object of the
 * same kind and name — datasets in two repositories may share one — so a locator never matches two
 * options (review 2 of C4). Computed over the whole index, so an option's testid does not move
 * with the query.
 */
export function paletteTestIds(objects: readonly PaletteObject[]): Map<string, string> {
  const ids = new Map<string, string>();
  const taken = new Set<string>();
  for (const o of objects) {
    const plain = `palette-${o.kind}-${o.identifier ?? o.name}`;
    ids.set(`${o.kind}:${o.id}`, taken.has(plain) ? `${plain}-${o.id}` : plain);
    taken.add(plain);
  }
  return ids;
}

export interface PaletteGroup {
  kind: PaletteObjectKind;
  heading: string;
  items: PaletteObject[];
  /** How many of the kind matched; more than `items` when the group was capped (review 2 of C4). */
  total: number;
}

/**
 * The objects whose name (or identifier, behind a label) contains the query, case-insensitively —
 * those that start with it first, then shorter names — at most `perKind` of each kind, in a fixed
 * kind order, each with how many matched in all. An empty query matches nothing: the palette shows
 * pages and actions then.
 */
export function matchObjects(objects: readonly PaletteObject[], query: string, perKind = 5): PaletteGroup[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const searched = (o: PaletteObject) => (o.identifier ? [o.name, o.identifier] : [o.name]).map((n) => n.toLowerCase());
  const groups: PaletteGroup[] = [];
  for (const kind of ORDER) {
    const matched = objects
      .filter((o) => o.kind === kind && searched(o).some((n) => n.includes(q)))
      .map((o) => ({ o, starts: searched(o).some((n) => n.startsWith(q)) }))
      .sort((a, b) => Number(b.starts) - Number(a.starts) || a.o.name.length - b.o.name.length || a.o.name.localeCompare(b.o.name));
    const hits = matched.slice(0, perKind).map((h) => h.o);
    if (hits.length > 0) groups.push({ kind, heading: KIND_HEADINGS[kind], items: hits, total: matched.length });
  }
  return groups;
}
