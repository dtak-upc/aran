import type { IntegrationModelBundle, ProductReference, QueryCatalog } from '@/services/types';
import type { ImpactGroup, ImpactReport } from './confirm';
import { localName, sourceIriPrefix } from './iri';
import { joinRelationshipOf } from './joinDiscovery';

/**
 * What a dataset delete reaches, named (UI audit J8-F14's impact lists, J2-F15): the alignments
 * that will be rejected and the models they belong to, and the integrated classes that lose their
 * only source. Computed from what the client can read — each visible project's model and the
 * ACTIVE catalog — at the moment the confirmation opens.
 *
 * The facts this mirrors, so the list can be checked against code rather than memory:
 * `IntegrationModelService.detachDataset` rejects every non-rejected mapping with an endpoint under
 * `SOURCE_NS + datasetId + "/"`, tenant-wide, and removes the dataset's enrolment from each model;
 * a class every one of whose catalog sources is a deleted dataset has nothing left to read after
 * the next promoted rebuild (or at once, for a live one).
 *
 * Membership-scoped (UI-OD3): a project the user cannot see is not read, and the server rejects
 * its alignments too — the consequence list says "in every project", and this list is headed with
 * what it covers.
 */

/** Whether an IRI belongs to one of the datasets. */
export function underDatasets(iri: string, datasetIds: readonly string[]): boolean {
  return datasetIds.some((id) => iri.startsWith(sourceIriPrefix(id)));
}

export interface DatasetImpactSources {
  projects: ReadonlyArray<{ id: string; name: string }>;
  getModel: (projectId: string) => Promise<IntegrationModelBundle>;
  catalog: () => Promise<QueryCatalog>;
  /**
   * What every visible product's OQL reads (UI Tier C1). Optional: without it the report says
   * nothing about products — never that none read the datasets.
   */
  productReferences?: () => Promise<readonly ProductReference[]>;
}

/**
 * What uses these datasets, read once and shaped twice (UI Tier C1): a dataset page's "Used by"
 * lists it with links, and a delete's confirmation names it as what the delete reaches — one
 * reading, so the page and the dialog cannot disagree about what depends on a dataset (J2-F14).
 */
export interface DatasetUsage {
  /**
   * Active classes they feed: `hits` of the class's `sources` are among the datasets, and `sole`
   * when every one is (a repository page reads several datasets at once).
   */
  classes: Array<{ iri: string; name: string; sole: boolean; sources: number; hits: number }>;
  /** Products whose OQL reads a class these datasets feed (their names resolve against ACTIVE). */
  products: ProductReference[];
  /** Projects whose integration model enrols one of them. */
  enrolledIn: Array<{ projectId: string; projectName: string }>;
  /** Live alignments over them, in words: "Research: IPaper (paper ↔ papers)". */
  alignments: string[];
  /** What could not be read, in words — never left to read as "nothing uses it". */
  unchecked: string[];
}

/** Everything that uses these datasets, from what the client can read. Never throws. */
export async function datasetUsage(datasetIds: readonly string[], from: DatasetImpactSources): Promise<DatasetUsage> {
  const [models, catalog, references] = await Promise.all([
    Promise.allSettled(from.projects.map((p) => from.getModel(p.id))),
    from.catalog().then((c) => ({ ok: true as const, c }), () => ({ ok: false as const })),
    from.productReferences
      ? from.productReferences().then((r) => ({ ok: true as const, r }), () => ({ ok: false as const }))
      : Promise.resolve(null),
  ]);

  const usage: DatasetUsage = { classes: [], products: [], enrolledIn: [], alignments: [], unchecked: [] };
  models.forEach((result, i) => {
    const project = from.projects[i];
    if (result.status === 'rejected') {
      usage.unchecked.push(`the model of ${project.name}`);
      return;
    }
    const bundle = result.value;
    if (bundle.sources.some((s) => datasetIds.includes(s.datasetId))) {
      usage.enrolledIn.push({ projectId: project.id, projectName: project.name });
    }
    for (const m of bundle.mappings) {
      if (m.status === 'REJECTED') continue;
      if (!underDatasets(m.sourceIri, datasetIds) && !underDatasets(m.targetIri, datasetIds)) continue;
      const pair = `${localName(m.sourceIri)} ↔ ${localName(m.targetIri)}`;
      usage.alignments.push(`${project.name}: ${alignmentWords(m.kind, m.label, pair)}${m.status === 'ACCEPTED' ? '' : ' — suggested'}`);
    }
  });

  if (!catalog.ok) {
    usage.unchecked.push('the active schema');
  } else {
    for (const cls of catalog.c.classes) {
      const hit = cls.sources.filter((s) => datasetIds.includes(s.datasetId)).length;
      if (hit === 0) continue;
      usage.classes.push({ iri: cls.iri, name: cls.name, sole: hit === cls.sources.length, sources: cls.sources.length, hits: hit });
    }
  }

  if (references !== null) {
    if (!references.ok) usage.unchecked.push('the data products');
    else usage.products = references.r.filter((p) => p.datasetIds.some((id) => datasetIds.includes(id)));
  }
  return usage;
}

/** What a delete does to a product that reads the dataset, by how the product is served. */
const PRODUCT_AFTER_DELETE: Record<ProductReference['accessMode'], string> = {
  MATERIALIZED: 'materialized: keeps its last build; building it again fails or drops these rows',
  VIRTUAL: 'virtual: from the next promoted rebuild, or at once if it reads the dataset live, it stops answering or loses these rows',
};

/** An alignment in words: a join's label is stored packed (name|relationship|direction), so it is unpacked. */
function alignmentWords(kind: string, label: string | null, pair: string): string {
  if (!label) return pair;
  if (kind !== 'join') return `${label} (${pair})`;
  const join = joinRelationshipOf(label);
  const named = join.name && join.name !== join.relationship ? `, labelled ${join.name}` : '';
  return `join ${join.relationship}${named} (${pair})`;
}

/** The impact of deleting these datasets, as the confirmation shows it. Never throws. */
export async function datasetsImpact(datasetIds: readonly string[], from: DatasetImpactSources): Promise<ImpactReport> {
  const usage = await datasetUsage(datasetIds, from);
  const groups: ImpactGroup[] = [
    { heading: 'Alignments rejected, in the projects you can see', items: usage.alignments },
    { heading: 'Integration models it is enrolled in', items: usage.enrolledIn.map((m) => m.projectName) },
    { heading: 'Active classes left with no source', items: usage.classes.filter((c) => c.sole).map((c) => c.name) },
    { heading: 'Active classes that lose one of their sources', items: usage.classes.filter((c) => !c.sole).map((c) => c.name) },
  ];
  if (from.productReferences) {
    // C1: the products that read it — a delete breaks them at once if read live, or at the next
    // promoted rebuild for an upload.
    groups.push({ heading: 'Data products that read it', items: usage.products.map((p) => `${p.name} (${PRODUCT_AFTER_DELETE[p.accessMode]})`) });
  }
  return { groups, unchecked: usage.unchecked };
}

/**
 * What a repository delete reaches: its datasets by name (the V7 cascade deletes them), then
 * whatever deleting all of them reaches. A repository whose datasets cannot be listed is reported
 * as unchecked, never as empty.
 */
export async function repositoryImpact(
  listDatasets: () => Promise<ReadonlyArray<{ id: string; name: string }>>,
  from: DatasetImpactSources,
): Promise<ImpactReport> {
  let datasets: ReadonlyArray<{ id: string; name: string }>;
  try {
    datasets = await listDatasets();
  } catch {
    return { groups: [], unchecked: ['the datasets registered in it'] };
  }
  const reached = datasets.length > 0 ? await datasetsImpact(datasets.map((d) => d.id), from) : { groups: [], unchecked: [] };
  return {
    groups: [{ heading: 'Datasets deleted with it', items: datasets.map((d) => d.name) }, ...reached.groups],
    unchecked: reached.unchecked,
  };
}
