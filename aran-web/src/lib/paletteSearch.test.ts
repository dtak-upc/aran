import { beforeEach, describe, expect, it } from 'vitest'
import { cachedPaletteIndex, clearPaletteCache, loadPaletteIndex, matchObjects, paletteTestIds, refreshPaletteIndex, type PaletteObject, type PaletteSources } from './paletteSearch'
import type { DataProduct, Dataset, DataRepository, Project, QueryCatalog, WorksheetSummary } from '@/services/types'

/**
 * What the palette searches by name (UI audit J8-F17: "IPaper" and "acm" answered "no matches"),
 * where each object opens, and that a source it could not read is named rather than read as empty.
 */

const projects = [
  { id: 'p1', name: 'Research' },
  { id: 'p2', name: 'Finance' },
] as Project[]

function sources(over: Partial<PaletteSources> = {}): PaletteSources {
  return {
    projects: async () => projects,
    repositories: async () => [{ id: 'r1', projectId: 'p1', name: 'uploads', type: 'FILE_SYSTEM' } as DataRepository],
    datasets: async () => [{ id: 'd1', repositoryId: 'r1', name: 'acm_papers.csv' } as Dataset],
    listProducts: async (pid) => (pid === 'p2' ? [{ id: 'x1', projectId: 'p2', name: 'Top venues' } as DataProduct] : []),
    listWorksheets: async (pid) => (pid === 'p1' ? [{ id: 'w1', projectId: 'p1', title: 'Monthly papers' } as WorksheetSummary] : []),
    catalog: async () => ({
      empty: false, schemaVersionId: 's', versionNumber: 3, joinProperties: [], objectProperties: [],
      classes: [{ iri: 'urn:IPaper', name: 'IPaper', intView: 'int_IPaper', rowCount: 0, enforcedConstraintCount: 0, sources: [] }],
    }) as QueryCatalog,
    ...over,
  }
}

const find = (objects: PaletteObject[], kind: string) => objects.filter((o) => o.kind === kind)

describe('loadPaletteIndex', () => {
  it('finds the six kinds, each opening where it lives', async () => {
    const { objects, unsearched } = await loadPaletteIndex(sources())
    expect(unsearched).toEqual([])
    expect(find(objects, 'dataset')).toEqual([expect.objectContaining({ name: 'acm_papers.csv', to: '/datasets/d1', detail: 'uploads · Research' })])
    expect(find(objects, 'repository')).toEqual([expect.objectContaining({ name: 'uploads', to: '/repositories?repo=r1', detail: 'FILE SYSTEM · Research' })])
    expect(find(objects, 'project').map((o) => o.to)).toEqual(['/projects?project=p1', '/projects?project=p2'])
    // A product opens on its own page (C1), in its project, which it makes active first.
    expect(find(objects, 'product')).toEqual([expect.objectContaining({ name: 'Top venues', to: '/products/x1', activateProject: 'p2' })])
    expect(find(objects, 'worksheet')[0].to).toBe('/oql?worksheet=w1&project=p1')
    // A class opens its own page like every other object (review 3 of C1); "Query in workbench"
    // is that page's header action.
    expect(find(objects, 'class')).toEqual([expect.objectContaining({ name: 'IPaper', to: '/classes/IPaper', detail: 'class · v3' })])
  })

  it('a labelled dataset is found by its label and by its identifier, and shows the label with the identifier beside it (UI-OD8, C3 review)', async () => {
    const { objects } = await loadPaletteIndex(sources({
      datasets: async () => [{ id: 'd1', repositoryId: 'r1', name: 'acm', displayLabel: 'ACM papers (quarterly export)' } as Dataset],
    }))
    const [dataset] = find(objects, 'dataset')
    expect(dataset).toEqual(expect.objectContaining({
      name: 'ACM papers (quarterly export)', identifier: 'acm', detail: 'acm · uploads · Research',
    }))
    expect(matchObjects(objects, 'quarterly').flatMap((g) => g.items.map((o) => o.id))).toEqual(['d1'])
    expect(matchObjects(objects, 'acm').flatMap((g) => g.items.map((o) => o.id))).toEqual(['d1'])
  })

  it('names what it could not read', async () => {
    const { objects, unsearched } = await loadPaletteIndex(sources({
      listProducts: async (pid) => { if (pid === 'p2') throw new Error('down'); return [] },
      catalog: async () => { throw new Error('no engine') },
    }))
    expect(unsearched).toEqual(['the data products of Finance', 'the integrated classes'])
    expect(find(objects, 'dataset')).toHaveLength(1)
  })

  it('two projects of one name are told apart by their handles', async () => {
    const twins = [
      { id: 'p1', name: 'Research', handle: 'research' },
      { id: 'p2', name: 'Research', handle: 'research_2' },
      { id: 'p3', name: 'Finance', handle: 'finance' },
    ] as Project[]
    const { objects } = await loadPaletteIndex(sources({ projects: async () => twins }))
    expect(find(objects, 'project').map((o) => [o.name, o.detail])).toEqual([
      ['Research', 'project · research'], ['Research', 'project · research_2'], ['Finance', 'project'],
    ])
    // What a project holds names it the same way: two repositories called "uploads" in two
    // projects called "Research" are otherwise one line twice.
    expect(find(objects, 'repository')[0].detail).toBe('FILE SYSTEM · Research · research')
    expect(find(objects, 'dataset')[0].detail).toBe('uploads · Research · research')
    expect(find(objects, 'product')[0].detail).toBe('data product · Research · research_2')
    expect(find(objects, 'worksheet')[0].detail).toBe('worksheet · Research · research')
  })

  it('with no project chosen, the classes are named as unsearched and why', async () => {
    const { objects, unsearched } = await loadPaletteIndex(sources({ catalog: async () => null }))
    expect(unsearched).toEqual(['the integrated classes (choose a project: each project has a schema of its own)'])
    expect(find(objects, 'class')).toEqual([])
  })

  it('a person with no project has no class to search, and nothing is named as unsearched', async () => {
    const { objects, unsearched } = await loadPaletteIndex(sources({ projects: async () => [], catalog: async () => null }))
    expect(unsearched).toEqual([])
    expect(objects).toEqual([])
  })

  it('a project list that cannot be read leaves only the classes searchable, and names every kind it took with it', async () => {
    const { objects, unsearched } = await loadPaletteIndex(sources({
      projects: async () => { throw new Error('x') },
    }))
    // Products and worksheets are read per project: none were searched, so "no matches" about a
    // product's name must not read as if they had been (C4 review).
    expect(unsearched).toEqual(['projects', 'repositories and datasets', 'data products', 'saved worksheets'])
    expect(objects.map((o) => o.kind)).toEqual(['class'])
  })

  it('a workspace read that failed is named for what went unsearched; the projects and their products still are', async () => {
    // Repositories and datasets are one workspace-wide read each since C7 (J8-F2): a failure
    // leaves the whole kind unsearched, never one project's share of it.
    const noRepositories = await loadPaletteIndex(sources({ repositories: async () => { throw new Error('down') } }))
    expect(noRepositories.unsearched).toEqual(['repositories and datasets'])
    expect(find(noRepositories.objects, 'repository')).toHaveLength(0)
    expect(find(noRepositories.objects, 'dataset')).toHaveLength(0)
    // The projects themselves were read, and so were their products and worksheets (C5).
    expect(find(noRepositories.objects, 'project')).toHaveLength(2)
    expect(find(noRepositories.objects, 'product')).toHaveLength(1)

    // Repositories are searchable without their datasets; the datasets are what went unsearched (C5).
    const noDatasets = await loadPaletteIndex(sources({ datasets: async () => { throw new Error('down') } }))
    expect(noDatasets.unsearched).toEqual(['datasets'])
    expect(find(noDatasets.objects, 'repository')).toHaveLength(1)
    expect(find(noDatasets.objects, 'dataset')).toHaveLength(0)
  })

  it('reads no workspace list for a caller with no project (nothing could be in it)', async () => {
    let asked = 0
    const { unsearched } = await loadPaletteIndex(sources({
      projects: async () => [],
      repositories: async () => { asked++; return [] },
      datasets: async () => { asked++; return [] },
    }))
    expect(asked).toBe(0)
    expect(unsearched).toEqual([])
  })
})

describe('matchObjects', () => {
  const o = (kind: PaletteObject['kind'], name: string): PaletteObject => ({ kind, id: name, name, detail: '', to: '/' })

  it('matches names case-insensitively, prefix first then shorter, at most five per kind, in kind order', () => {
    const objects = [
      o('project', 'acme'), o('dataset', 'old_acm'), o('dataset', 'acm_papers.csv'), o('dataset', 'acm'),
      ...['1', '2', '3', '4', '5', '6'].map((i) => o('class', `Acm${i}`)),
    ]
    const groups = matchObjects(objects, 'ACM')
    expect(groups.map((g) => g.heading)).toEqual(['Datasets', 'Integrated classes', 'Projects'])
    expect(groups[0].items.map((x) => x.name)).toEqual(['acm', 'acm_papers.csv', 'old_acm'])
    expect(groups[1].items).toHaveLength(5)
    // A capped group says how many matched, so five rows never read as all there is (review 2 of C4).
    expect(groups.map((g) => g.total)).toEqual([3, 6, 1])
  })

  it('option testids stay unique when two objects of one kind share a name (review 2 of C4)', () => {
    const papers = (id: string): PaletteObject => ({ kind: 'dataset', id, name: 'papers', detail: '', to: '/' })
    const labelled: PaletteObject = { kind: 'dataset', id: 'd9', name: 'ACM papers', identifier: 'acm', detail: '', to: '/' }
    const ids = paletteTestIds([papers('d1'), papers('d2'), o('repository', 'papers'), labelled])
    // The first keeps the readable id the specs use; a later namesake gets its id appended.
    expect(ids.get('dataset:d1')).toBe('palette-dataset-papers')
    expect(ids.get('dataset:d2')).toBe('palette-dataset-papers-d2')
    expect(ids.get('repository:papers')).toBe('palette-repository-papers')
    // Keyed on the identifier behind a display label, as the lists' testids are.
    expect(ids.get('dataset:d9')).toBe('palette-dataset-acm')
  })

  it('an empty query matches no object (the palette shows pages and actions then)', () => {
    expect(matchObjects([o('dataset', 'acm')], '  ')).toEqual([])
  })
})

describe('the index cache', () => {
  beforeEach(() => clearPaletteCache())

  it('keeps the last index for a minute, fresh for five seconds', async () => {
    expect(cachedPaletteIndex()).toBeNull()
    await refreshPaletteIndex(sources())
    const hit = cachedPaletteIndex()
    expect(hit?.fresh).toBe(true)
    expect(hit?.index.objects.length).toBeGreaterThan(0)
  })
})
