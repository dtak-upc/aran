import { describe, expect, it } from 'vitest'
import { crumbsFor, documentTitle, pageHeading, routeMeta } from './routes'

/**
 * The route table the title, crumbs and heading read (UI audit J8-F10: every route was titled
 * "Aran"; J8-F16: crumbs were slugs and raw ids, not links, and named the project everywhere).
 */
const project = { id: 'p-1', name: 'Research' }

describe('crumbsFor', () => {
  it('names a page, never its slug', () => {
    expect(crumbsFor('/oql', {})).toEqual([{ label: 'Query workbench' }])
    expect(crumbsFor('/versions', {})).toEqual([{ label: 'Schema versions' }])
  })

  it('names the project on the schema pages: each project has a schema of its own', () => {
    expect(crumbsFor('/versions', { project })).toEqual([
      { label: 'Research', to: '/projects?project=p-1' },
      { label: 'Schema versions' },
    ])
    expect(crumbsFor('/classes', { project })[0]).toEqual({ label: 'Research', to: '/projects?project=p-1' })
  })

  it('leads with the project, as a link to it, only on the pages the project scopes', () => {
    expect(crumbsFor('/alignments', { project })).toEqual([
      { label: 'Research', to: '/projects?project=p-1' },
      { label: 'Alignments' },
    ])
    // The datasets list aggregates every project: a project crumb there would misstate it.
    expect(crumbsFor('/datasets', { project })).toEqual([{ label: 'Datasets' }])
  })

  it('an object page links back to its list and names the object, never its id', () => {
    const id = '0b6f3c7e-1111-2222-3333-444455556666'
    expect(crumbsFor(`/datasets/${id}`, { objectName: 'acm_papers.csv' })).toEqual([
      { label: 'Datasets', to: '/datasets' },
      { label: 'acm_papers.csv' },
    ])
    // Not known yet: an ellipsis, not the UUID.
    expect(crumbsFor(`/datasets/${id}`, {})).toEqual([{ label: 'Datasets', to: '/datasets' }, { label: '…' }])
  })

  it('an unknown path falls back to a link home', () => {
    expect(crumbsFor('/nowhere', {})).toEqual([{ label: 'Home', to: '/dashboard' }])
  })
})

describe('documentTitle and pageHeading', () => {
  it('titles every route, an object page by the object', () => {
    expect(documentTitle('/dashboard')).toBe('Home · Aran')
    expect(documentTitle('/products')).toBe('Data products · Aran')
    expect(documentTitle('/datasets/x', 'acm_papers.csv')).toBe('acm_papers.csv · Datasets · Aran')
    expect(documentTitle('/datasets/x')).toBe('Datasets · Aran')
    expect(pageHeading('/datasets/x', 'acm_papers.csv')).toBe('Dataset acm_papers.csv')
    expect(pageHeading('/repositories')).toBe('Repositories')
  })

  it('knows which page draws its own heading', () => {
    expect(routeMeta('/oql')?.ownHeading).toBe(true)
    expect(routeMeta('/datasets')?.ownHeading).toBeUndefined()
  })
})
