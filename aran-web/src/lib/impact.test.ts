import { describe, expect, it } from 'vitest'
import { datasetsImpact, datasetUsage, repositoryImpact } from './impact'
import { sourceIriPrefix } from './iri'
import type { IntegrationModelBundle, ModelMapping, QueryCatalog } from '@/services/types'

/**
 * What a delete reaches, as the confirmation names it (UI audit J8-F14 impact lists, J2-F15).
 * Mirrors `IntegrationModelService.detachDataset`: every non-rejected mapping with an endpoint
 * under the dataset's source namespace is rejected, tenant-wide.
 */

const D1 = '11111111-1111-1111-1111-111111111111'
const D2 = '22222222-2222-2222-2222-222222222222'
const INT = 'http://www.essi.upc.edu/DTIM/NextiaDI/integration/'

function mapping(over: Partial<ModelMapping>): ModelMapping {
  return {
    id: 'm', kind: 'class', sourceIri: '', targetIri: '', label: null, status: 'ACCEPTED',
    evidence: null, author: null, comment: null, createdAt: '2026-09-01T00:00:00Z', ...over,
  } as ModelMapping
}

function bundle(over: Partial<IntegrationModelBundle>): IntegrationModelBundle {
  return { model: {} as IntegrationModelBundle['model'], sources: [], mappings: [], constraints: [], integratedDatasetIds: [], ...over }
}

function catalog(classes: Array<{ name: string; datasets: string[] }>): QueryCatalog {
  return {
    empty: false, schemaVersionId: 'v', versionNumber: 3, joinProperties: [], objectProperties: [],
    classes: classes.map((c) => ({
      iri: INT + c.name, name: c.name, intView: `int_${c.name}`, rowCount: 0, enforcedConstraintCount: 0,
      sources: c.datasets.map((d) => ({ datasetId: d, wrapperSql: '', intView: '', columns: [], rowCount: 0 })),
    })),
  }
}

const groupItems = (r: Awaited<ReturnType<typeof datasetsImpact>>, heading: RegExp) =>
  r.groups.find((g) => heading.test(g.heading))?.items ?? []

describe('datasetsImpact', () => {
  const projects = [{ id: 'p1', name: 'Research' }, { id: 'p2', name: 'Finance' }]

  it('names the alignments either endpoint of which is under the dataset, skipping rejected ones and other datasets', async () => {
    const models: Record<string, IntegrationModelBundle> = {
      p1: bundle({
        sources: [{ id: 's', datasetId: D1, classIri: sourceIriPrefix(D1) + 'acm', wrapperSql: null }],
        mappings: [
          mapping({ sourceIri: sourceIriPrefix(D1) + 'acm/paper', targetIri: INT + 'IPaper' }),
          mapping({ sourceIri: INT + 'IPaper', targetIri: sourceIriPrefix(D1) + 'acm/title', label: 'title', status: 'SUGGESTED' }),
          mapping({ sourceIri: sourceIriPrefix(D1) + 'acm/year', targetIri: INT + 'year', status: 'REJECTED' }),
          mapping({ sourceIri: sourceIriPrefix(D2) + 'other/x', targetIri: INT + 'x' }),
        ],
      }),
      p2: bundle({}),
    }
    const r = await datasetsImpact([D1], {
      projects, getModel: async (id) => models[id], catalog: async () => catalog([]),
    })
    expect(groupItems(r, /^Alignments rejected/)).toEqual([
      'Research: paper ↔ IPaper',
      'Research: title (IPaper ↔ title) — suggested',
    ])
    expect(groupItems(r, /enrolled in/)).toEqual(['Research'])
    expect(r.unchecked).toEqual([])
  })

  // A join's label is stored packed (name|relationship|direction); people read the relationship.
  it('names a join by its relationship, never by its packed label', async () => {
    const r = await datasetsImpact([D1], {
      projects,
      getModel: async (id) => id === 'p1'
        ? bundle({ mappings: [mapping({
            kind: 'join', sourceIri: sourceIriPrefix(D1) + 'acm/author_ref', targetIri: sourceIriPrefix(D2) + 'researchers/rid',
            label: 'authorKey|hasAuthor|forward',
          })] })
        : bundle({}),
      catalog: async () => catalog([]),
    })
    expect(groupItems(r, /^Alignments rejected/)).toEqual(['Research: join hasAuthor, labelled authorKey (author_ref ↔ rid)'])
  })

  it('splits the active classes into those left with no source and those that only lose one', async () => {
    const r = await datasetsImpact([D1], {
      projects: [], getModel: async () => bundle({}),
      catalog: async () => catalog([
        { name: 'IPaper', datasets: [D1, D2] },
        { name: 'Int_acm_venue', datasets: [D1] },
        { name: 'Researchers', datasets: [D2] },
      ]),
    })
    expect(groupItems(r, /left with no source/)).toEqual(['Int_acm_venue'])
    expect(groupItems(r, /lose one of their sources/)).toEqual(['IPaper'])
  })

  it('names what it could not read instead of reporting it as unaffected', async () => {
    const r = await datasetsImpact([D1], {
      projects,
      getModel: async (id) => { if (id === 'p2') throw new Error('timeout'); return bundle({}) },
      catalog: async () => { throw new Error('no engine') },
    })
    expect(r.unchecked).toEqual(['the model of Finance', 'the active schema'])
  })
})

describe('repositoryImpact', () => {
  it('lists the datasets deleted with it, then what they reach', async () => {
    const r = await repositoryImpact(async () => [{ id: D1, name: 'acm' }, { id: D2, name: 'semantic' }], {
      projects: [], getModel: async () => bundle({}), catalog: async () => catalog([{ name: 'IPaper', datasets: [D1, D2] }]),
    })
    expect(r.groups[0]).toEqual({ heading: 'Datasets deleted with it', items: ['acm', 'semantic'] })
    expect(groupItems(r, /left with no source/)).toEqual(['IPaper'])
  })

  it('a repository whose datasets cannot be listed is unchecked, not empty', async () => {
    const r = await repositoryImpact(async () => { throw new Error('down') }, {
      projects: [], getModel: async () => bundle({}), catalog: async () => catalog([]),
    })
    expect(r).toEqual({ groups: [], unchecked: ['the datasets registered in it'] })
  })
})

/**
 * UI Tier C1 (J2-F14): what uses a dataset, read once — the page's "Used by" lists it with links,
 * and the delete's confirmation names the products it reaches from the same reading.
 */
describe('datasetUsage', () => {
  const projects = [{ id: 'p1', name: 'Research' }]
  const ref = (name: string, datasetIds: string[]) => ({
    productId: name, projectId: 'p1', name, accessMode: 'MATERIALIZED' as const, status: 'READY' as const,
    resolves: true, message: null, classIris: [], datasetIds,
  })

  it('names the classes it feeds (its only source or one of several), the products that read it and the models it is in', async () => {
    const usage = await datasetUsage([D1], {
      projects,
      getModel: async () => bundle({ sources: [{ id: 's', datasetId: D1, classIri: sourceIriPrefix(D1) + 'acm', wrapperSql: null }] }),
      catalog: async () => catalog([{ name: 'IPaper', datasets: [D1, D2] }, { name: 'IAcm', datasets: [D1] }, { name: 'Other', datasets: [D2] }]),
      productReferences: async () => [ref('papers', [D1, D2]), ref('others', [D2])],
    })
    expect(usage.classes).toEqual([
      { iri: INT + 'IPaper', name: 'IPaper', sole: false, sources: 2, hits: 1 },
      { iri: INT + 'IAcm', name: 'IAcm', sole: true, sources: 1, hits: 1 },
    ])
    expect(usage.products.map((p) => p.name)).toEqual(['papers'])
    expect(usage.enrolledIn).toEqual([{ projectId: 'p1', projectName: 'Research' }])
    expect(usage.unchecked).toEqual([])
  })

  it('read for a repository\'s datasets together, a class all of whose sources are among them is fed by them alone', async () => {
    const usage = await datasetUsage([D1, D2], {
      projects, getModel: async () => bundle({}),
      catalog: async () => catalog([{ name: 'IPaper', datasets: [D1, D2] }, { name: 'Other', datasets: [D2, 'd9'] }]),
      productReferences: async () => [ref('papers', [D1]), ref('others', [D2]), ref('elsewhere', ['d9'])],
    })
    expect(usage.classes).toEqual([
      { iri: INT + 'IPaper', name: 'IPaper', sole: true, sources: 2, hits: 2 },
      { iri: INT + 'Other', name: 'Other', sole: false, sources: 2, hits: 1 },
    ])
    expect(usage.products.map((p) => p.name)).toEqual(['papers', 'others'])
  })

  it('a products read that fails is named as unchecked, never as "no product reads it"', async () => {
    const usage = await datasetUsage([D1], {
      projects, getModel: async () => bundle({}), catalog: async () => catalog([]),
      productReferences: async () => { throw new Error('down') },
    })
    expect(usage.products).toEqual([])
    expect(usage.unchecked).toEqual(['the data products'])
  })

  it('the delete names the products it reaches when it was given them, and says nothing of products otherwise', async () => {
    const withProducts = await datasetsImpact([D1], {
      projects, getModel: async () => bundle({}), catalog: async () => catalog([]),
      productReferences: async () => [ref('papers', [D1]), { ...ref('live papers', [D1]), accessMode: 'VIRTUAL' as const }],
    })
    // A name alone did not say what happens to the product; each says it by its mode. A virtual
    // product whose class loses its only source fails its promote-time check, so the sentence
    // may not promise that it only loses rows.
    expect(groupItems(withProducts, /^Data products that read it/)).toEqual([
      'papers (materialized: keeps its last build; building it again fails or drops these rows)',
      'live papers (virtual: from the next promoted rebuild, or at once if it reads the dataset live, it stops answering or loses these rows)',
    ])
    const without = await datasetsImpact([D1], { projects, getModel: async () => bundle({}), catalog: async () => catalog([]) })
    expect(without.groups.some((g) => /Data products/.test(g.heading))).toBe(false)
  })
})
