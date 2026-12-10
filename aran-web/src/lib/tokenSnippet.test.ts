import { describe, expect, it } from 'vitest'
import { exampleOqlFrom, pythonTokenSnippet } from './tokenSnippet'
import type { QueryCatalog } from '@/services/types'

function catalog(over: Partial<QueryCatalog> = {}): QueryCatalog {
  return {
    empty: false,
    classes: [
      {
        name: 'Publication',
        iri: 'http://x/Publication',
        sources: [{ datasetId: 'd1', columns: [{ globalName: 'title' }, { globalName: 'year' }] }],
      },
    ],
    objectProperties: [],
    joinProperties: [],
    ...over,
  } as unknown as QueryCatalog
}

describe('exampleOqlFrom — the Python example names a class this tenant has (J6-F18 / J7-F21)', () => {
  it('builds the query from the ACTIVE catalog, not a demo class', () => {
    const oql = exampleOqlFrom(catalog())
    expect(oql).toContain('Publication')
    expect(oql).toContain('title')
    expect(oql).not.toContain('Paper')
  })

  it('quotes a class or property the language cannot write bare, so the example runs as copied', () => {
    const odd = catalog({
      classes: [
        {
          name: 'Int_sales-2024',
          iri: 'http://x/Int_sales-2024',
          sources: [{ datasetId: 'd1', columns: [{ globalName: 'order' }] }],
        },
      ],
    } as unknown as Partial<QueryCatalog>)
    expect(exampleOqlFrom(odd)).toBe('SELECT "Int_sales-2024"."order" FROM "Int_sales-2024"')
    // A name that is already bare stays bare.
    expect(exampleOqlFrom(catalog())).toBe('SELECT Publication.title FROM Publication')
  })

  it('returns null when nothing is promoted, rather than a class that does not exist', () => {
    expect(exampleOqlFrom(catalog({ empty: true, classes: [] } as Partial<QueryCatalog>))).toBeNull()
    expect(exampleOqlFrom(null)).toBeNull()
  })
})

describe('pythonTokenSnippet — the Python client, the project by its handle', () => {
  const papers = { id: '0b6f2c1e-0000-4000-8000-000000000001', handle: 'papers' }

  it('sets the address and the new token in the environment and names the project by its handle', () => {
    const s = pythonTokenSnippet('https://aran.example', 'aran_pat_x', 'SELECT Publication.title FROM Publication', papers)
    expect(s).toContain('export ARAN_URL="https://aran.example"')
    expect(s).toContain('export ARAN_TOKEN="aran_pat_x"')
    expect(s).toContain('aran.connect(project_id="papers")')
    expect(s).toContain('"""SELECT Publication.title FROM Publication"""')
    // The id is what the old example asked for, and no client outside the browser shows it.
    expect(s).not.toContain(papers.id)
  })

  it('says nothing is promoted only when a project is chosen and its schema is empty', () => {
    const s = pythonTokenSnippet('https://aran.example', 'aran_pat_x', null, papers)
    expect(s).toMatch(/# Nothing is promoted in this project yet/)
    expect(s).toContain('<Class>')
  })

  it('with no project chosen, asks for one instead of claiming nothing is promoted', () => {
    const s = pythonTokenSnippet('https://aran.example', 'aran_pat_x', null, null)
    expect(s).toContain('# Choose a project above to fill in its handle and a class.')
    expect(s).not.toMatch(/promoted/)
    expect(s).not.toContain('<project id>')
  })
})
