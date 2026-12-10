import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SchemaList } from './SchemaList'
import type { QueryCatalog } from '@/services/types'

/**
 * The schema panel's list (audit §4.3 S7, J5-F20, J4-P4): typed properties, estimates that say so
 * and where they come from, sources by dataset name with their access, trust tiers on relations,
 * object properties that say OQL cannot join over them, and a filter over all of it. Every name
 * click writes at the caret — the caller's `onInsert` — and nothing else.
 */

const CATALOG = {
  empty: false, schemaVersionId: 'v3', versionNumber: 3,
  classes: [
    {
      iri: 'http://ex.org/IPaper', name: 'IPaper', intView: 'int_IPaper', rowCount: 84, enforcedConstraintCount: 2,
      sources: [
        { datasetId: 'ds-acm', datasetName: 'acm_papers', access: 'MATERIALIZED', wrapperSql: '', intView: 'int_IPaper', rowCount: 40,
          columns: [
            { global: 'http://ex.org/title', globalName: 'title', source: 'http://src/acm/title', sqlType: 'VARCHAR' },
            { global: 'http://ex.org/year', globalName: 'year', source: 'http://src/acm/year', sqlType: 'BIGINT' },
          ] },
        { datasetId: 'ds-pg', datasetName: 'papers_live', access: 'FEDERATED', dualAccess: true, wrapperSql: '', intView: 'int_IPaper', rowCount: 44,
          columns: [{ global: 'http://ex.org/venue', globalName: 'venue', source: 'http://src/pg/venue' }] },
      ],
    },
    {
      iri: 'http://ex.org/Int_researchers', name: 'Int_researchers', intView: 'int_Int_researchers', rowCount: 0, enforcedConstraintCount: 0,
      sources: [{ datasetId: 'ds-res', datasetName: 'researchers', access: 'MATERIALIZED', wrapperSql: '', intView: 'int_Int_researchers', rowCount: 0,
        columns: [{ global: 'http://ex.org/full_name', globalName: 'full_name', source: 'http://src/res/full_name', sqlType: 'VARCHAR' }] }],
    },
  ],
  joinProperties: [
    { iri: 'http://ex.org/hasAuthor', name: 'hasAuthor', leftClass: 'IPaper', rightClass: 'Int_researchers', leftCol: 'l', rightCol: 'r', tier: 'HYPOTHESIS' },
    { iri: 'http://ex.org/cites', name: 'cites', leftClass: 'IPaper', rightClass: 'IPaper', leftCol: 'l', rightCol: 'r', tier: 'DECLARED' },
  ],
  objectProperties: [{ iri: 'http://ex.org/wrote', name: 'wrote', domainClass: 'Int_researchers', rangeClass: 'IPaper' }],
} as unknown as QueryCatalog

function renderList(lang: 'oql' | 'sql' = 'oql') {
  const onInsert = vi.fn()
  const onCopy = vi.fn()
  render(<SchemaList catalog={CATALOG} lang={lang} onInsert={onInsert} onCopy={onCopy}
    sourceTables={[{ name: 'acm', datasetId: 'ds-acm', columns: ['title', 'year'] }]} />)
  return { onInsert, onCopy, user: userEvent.setup() }
}

describe('the schema list (S7)', () => {
  it('a class row expands to typed properties, says what is an estimate, and names its sources', async () => {
    const { user } = renderList()
    const row = screen.getByTestId('catalog-class-IPaper')
    expect(row).toHaveAttribute('aria-expanded', 'false')
    // R5: an estimate says so, and the tooltip says where it comes from.
    const est = within(row).getByText('~84 est.')
    expect(est.getAttribute('title')).toMatch(/An estimate, not a count: the column profiles of 2 sources/)
    expect(within(screen.getByTestId('catalog-class-Int_researchers')).getByText('no estimate')).toBeInTheDocument()

    await user.click(row)
    expect(row).toHaveAttribute('aria-expanded', 'true')
    const detail = screen.getByTestId('schema-class-detail')
    const props = within(detail).getAllByTestId('schema-prop').map((li) => li.textContent)
    expect(props).toEqual(['titleVARCHAR⧉', 'yearBIGINT⧉', 'venuetype unknown⧉'])
    expect(within(detail).getByText('type unknown').getAttribute('title')).toContain('= != IS NULL IS NOT NULL')
    const sources = within(detail).getAllByTestId('schema-source')
    expect(sources.map((s) => s.getAttribute('data-dataset'))).toEqual(['acm_papers', 'papers_live'])
    expect(sources[1]).toHaveTextContent('Live by default')
    expect(detail).toHaveTextContent('2 enforced — rows that do not pass go to q_IPaper')
    // No key glyph and no cardinality: nothing in the catalog is verified unique.
    expect(document.body.textContent).not.toMatch(/n\.\.1|⦿/)
  })

  it('a click writes the name at the caret — the class, a property, a hop — and nothing else', async () => {
    const { user, onInsert } = renderList()
    await user.click(screen.getByRole('button', { name: 'Write IPaper at the caret' }))
    await user.click(screen.getByTestId('catalog-class-IPaper'))
    await user.click(within(screen.getByTestId('schema-class-detail')).getByRole('button', { name: 'year' }))
    await user.click(within(screen.getByTestId('catalog-rel-hasAuthor')).getByRole('button', { name: 'hasAuthor' }))
    expect(onInsert.mock.calls.map((c) => c[0])).toEqual(['IPaper', 'IPaper.year', '-[hasAuthor]-> Int_researchers'])
  })

  it('relations carry their trust tier; a hypothesis says joins on it can multiply rows', () => {
    renderList()
    const hyp = screen.getByTestId('catalog-rel-hasAuthor')
    expect(hyp).toHaveAttribute('data-from', 'IPaper')
    expect(hyp).toHaveAttribute('data-to', 'Int_researchers')
    expect(hyp).toHaveAttribute('data-tier', 'HYPOTHESIS')
    expect(hyp).toHaveTextContent('joins on it can multiply rows')
    expect(within(hyp).getByText('hypothesis').getAttribute('title')).toBe(
      'Hypothesis join — nothing has shown it is to-one, so joins on it can multiply rows.')
  })

  it('a self-join is listed and refused in words, never offered as a hop', () => {
    renderList()
    const self = screen.getByTestId('catalog-rel-cites')
    expect(self).toHaveTextContent('OQL refuses self-joins')
    expect(within(self).getByRole('button', { name: 'cites' })).toBeDisabled()
  })

  it('object properties are listed — b4 reads them — and say OQL cannot join over them', () => {
    renderList()
    const obj = screen.getByTestId('catalog-rel-wrote')
    expect(obj).toHaveAttribute('data-from', 'Int_researchers')
    expect(obj).toHaveAttribute('data-to', 'IPaper')
    expect(obj).toHaveTextContent('not joinable in OQL')
  })

  it('one filter over classes, properties and relations; a property hit opens its class', async () => {
    const { user } = renderList()
    await user.type(screen.getByRole('textbox', { name: 'Filter classes, properties and relations' }), 'venue')
    expect(screen.getByTestId('catalog-class-IPaper')).toHaveAttribute('aria-expanded', 'true')
    expect(screen.queryByTestId('catalog-class-Int_researchers')).toBeNull()
    expect(within(screen.getByTestId('schema-class-detail')).getAllByTestId('schema-prop').map((p) => p.getAttribute('data-name')))
      .toEqual(['venue'])
    await user.clear(screen.getByRole('textbox', { name: 'Filter classes, properties and relations' }))
    await user.type(screen.getByRole('textbox', { name: 'Filter classes, properties and relations' }), 'author')
    expect(screen.getByTestId('catalog-rel-hasAuthor')).toBeInTheDocument()
    expect(screen.queryByTestId('catalog-rel-cites')).toBeNull()
  })

  it('in the SQL tier a class writes its int_ view and a property its quoted IRI column', async () => {
    const { user, onInsert } = renderList('sql')
    expect(screen.getByTestId('catalog-source-acm')).toHaveTextContent('title, year')
    await user.click(screen.getByRole('button', { name: 'Write int_IPaper at the caret' }))
    await user.click(screen.getByTestId('catalog-class-IPaper'))
    await user.click(within(screen.getByTestId('schema-class-detail')).getByRole('button', { name: 'title' }))
    await user.click(within(screen.getByTestId('catalog-source-acm')).getByRole('button', { name: 'acm' }))
    expect(onInsert.mock.calls.map((c) => c[0])).toEqual(['int_IPaper', '"http://ex.org/title"', 'acm'])
  })

  it('counts in the singular where there is one', () => {
    renderList()
    expect(screen.getByText('2 classes · 2 joins · 1 object property')).toBeInTheDocument()
  })

  it('in the SQL tier a class row shows the int_ view a statement types, and says products are not read here', () => {
    renderList('sql')
    expect(within(screen.getByTestId('catalog-class-IPaper')).getByText('int_IPaper')).toBeInTheDocument()
    expect(screen.getByTestId('schema-list')).toHaveTextContent(
      'Data products are not readable in a SQL tab: read one on its Preview tab or over JDBC.')
  })

  it('every IRI can be copied — the class, each global property, and the source property it reads (J5-F6)', async () => {
    const { user, onCopy } = renderList()
    await user.click(screen.getByTestId('catalog-class-IPaper'))
    await user.click(screen.getByRole('button', { name: 'Copy the IRI of title' }))
    await user.click(screen.getByRole('button', { name: 'Copy the IRI of IPaper' }))
    await user.click(within(screen.getByTestId('schema-mappings')).getByText('Mappings — global and source IRIs'))
    await user.click(screen.getByRole('button', { name: 'Copy the source IRI of venue in papers_live' }))
    expect(onCopy.mock.calls.map((c) => c[0])).toEqual(['http://ex.org/title', 'http://ex.org/IPaper', 'http://src/pg/venue'])
  })
})
