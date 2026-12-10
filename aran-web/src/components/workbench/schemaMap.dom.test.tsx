import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { server } from '@/test/server'
import { operatorOk, queryEngine } from '@/test/handlers'
import type { QueryCatalog } from '@/services/types'
import { SchemaMap, MAP_CLASS_LIMIT } from './SchemaMap'
import { checkOqlOk, editorView, mountWorkbench } from '@/test/workbench'

/**
 * The schema panel's map and path tool (audit §4.3 S7), in the worksheet: the list stays mounted
 * (and counted once) under the map, nodes are `canvas-node-<name>`, a self-join is a labelled loop,
 * and a path between two classes is written at the caret or opened in a new tab — never over the
 * tab's text (R2).
 */

function cls(name: string) {
  return {
    iri: `http://ex.org/${name}`, name, intView: `int_${name}`, rowCount: 10, enforcedConstraintCount: 0,
    sources: [{ datasetId: `ds-${name}`, wrapperSql: '', intView: `int_${name}`, rowCount: 10,
      columns: [{ global: `http://ex.org/${name}_id`, globalName: 'id', source: 'id' }] }],
  }
}

const CATALOG = {
  empty: false, schemaVersionId: 'v3', versionNumber: 3,
  classes: [cls('Int_acm'), cls('Int_researchers'), cls('Int_affiliations')],
  joinProperties: [
    { iri: 'http://ex.org/hasAuthor', name: 'hasAuthor', leftClass: 'Int_acm', rightClass: 'Int_researchers', leftCol: 'l', rightCol: 'r', tier: 'HYPOTHESIS' },
    { iri: 'http://ex.org/hasAffiliation', name: 'hasAffiliation', leftClass: 'Int_researchers', rightClass: 'Int_affiliations', leftCol: 'l', rightCol: 'r' },
    { iri: 'http://ex.org/cites', name: 'cites', leftClass: 'Int_acm', rightClass: 'Int_acm', leftCol: 'l', rightCol: 'r' },
  ],
  objectProperties: [],
} as unknown as QueryCatalog

function engine() {
  server.use(queryEngine({
    catalog: () => operatorOk({ catalog: JSON.stringify(CATALOG) }),
    'check-oql': checkOqlOk,
  }).handler)
}

const classIds = () => Array.from(document.querySelectorAll('[data-testid^="catalog-class-"]'))
  .map((el) => el.getAttribute('data-testid'))

describe('the schema map (S7)', () => {
  it('draws canvas-node ids over a list that stays mounted — catalogClassNames() counts each class once', async () => {
    engine()
    const user = await mountWorkbench()
    const before = classIds()
    await user.click(screen.getByTestId('schema-view-map'))
    expect(await screen.findByTestId('canvas-node-Int_acm')).toBeInTheDocument()
    expect(screen.getByTestId('canvas-node-Int_affiliations')).toBeInTheDocument()
    expect(classIds()).toEqual(before)
    expect(screen.getByTestId('schema-list').closest('[hidden]')).not.toBeNull()
    // catalogRelationships() still reads the relations off the hidden list.
    expect(screen.getByTestId('catalog-rel-hasAuthor')).toHaveAttribute('data-from', 'Int_acm')
  })

  it('draws a self-join as a labelled loop that says OQL refuses it', async () => {
    engine()
    const user = await mountWorkbench()
    await user.click(screen.getByTestId('schema-view-map'))
    const loop = await screen.findByTestId('canvas-self-join')
    expect(loop).toHaveAttribute('data-name', 'cites')
    expect(loop.textContent).toContain('OQL refuses')
  })

  it('the path tool previews the chain and writes it at the caret as one undoable edit', async () => {
    engine()
    const user = await mountWorkbench()
    const v = editorView()
    v.dispatch({ changes: { from: 0, insert: 'SELECT Int_acm.title FROM ' }, selection: { anchor: 'SELECT Int_acm.title FROM '.length }, userEvent: 'input' })
    await user.click(screen.getByTestId('schema-view-map'))
    await user.selectOptions(await screen.findByTestId('schema-path-from'), 'Int_acm')
    await user.selectOptions(screen.getByTestId('schema-path-to'), 'Int_affiliations')
    expect(screen.getByTestId('schema-path-preview'))
      .toHaveTextContent('FROM Int_acm -[hasAuthor]-> Int_researchers -[hasAffiliation]-> Int_affiliations')
    await user.click(screen.getByTestId('schema-path-insert'))
    await waitFor(() => expect(editorView().state.doc.toString())
      .toBe('SELECT Int_acm.title FROM Int_acm -[hasAuthor]-> Int_researchers -[hasAffiliation]-> Int_affiliations'))
  })

  it('"Open in a new tab" leaves the tab the user is in exactly as it was (R2)', async () => {
    engine()
    const user = await mountWorkbench()
    editorView().dispatch({ changes: { from: 0, insert: 'my draft' }, userEvent: 'input' })
    await user.click(screen.getByTestId('schema-view-map'))
    // Clicking two nodes is the mouse's way; Enter on a focused node is the keyboard's.
    fireEvent.keyDown(await screen.findByTestId('canvas-node-Int_affiliations'), { key: 'Enter' })
    fireEvent.keyDown(screen.getByTestId('canvas-node-Int_acm'), { key: 'Enter' })
    expect(screen.getByTestId('schema-path-preview'))
      .toHaveTextContent('FROM Int_affiliations -[hasAffiliation]-> Int_researchers -[hasAuthor]-> Int_acm')
    await user.click(screen.getByTestId('schema-path-new-tab'))
    const strip = screen.getByRole('tablist', { name: 'Worksheet tabs' })
    expect(within(strip).getByRole('tab', { selected: true })).toHaveTextContent('Int_affiliations to Int_acm')
    await waitFor(() => expect(editorView().state.doc.toString())
      .toBe('SELECT Int_affiliations.*\nFROM Int_affiliations -[hasAffiliation]-> Int_researchers -[hasAuthor]-> Int_acm'))
    await user.click(within(strip).getByRole('tab', { name: /Query 1/ }))
    await waitFor(() => expect(editorView().state.doc.toString()).toBe('my draft'))
  })

  it('in a SQL tab writes a class as its int_ view, and offers the OQL path only as a new OQL tab (B1)', async () => {
    engine()
    const user = await mountWorkbench()
    await user.click(screen.getByTestId('wb-lang-sql'))
    editorView().dispatch({ changes: { from: 0, insert: 'SELECT * FROM ' }, selection: { anchor: 'SELECT * FROM '.length }, userEvent: 'input' })
    await user.click(screen.getByTestId('schema-view-map'))
    fireEvent.keyDown(await screen.findByTestId('canvas-node-Int_researchers'), { key: 'Enter', shiftKey: true })
    await waitFor(() => expect(editorView().state.doc.toString()).toBe('SELECT * FROM int_Int_researchers'))

    await user.selectOptions(screen.getByTestId('schema-path-from'), 'Int_acm')
    await user.selectOptions(screen.getByTestId('schema-path-to'), 'Int_affiliations')
    expect(screen.getByTestId('schema-path-insert')).toBeDisabled()
    expect(screen.getByTestId('schema-path-insert')).toHaveAttribute('title', expect.stringContaining('A path is OQL'))
    await user.click(screen.getByTestId('schema-path-new-tab'))
    expect(screen.getByTestId('wb-lang-oql')).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(editorView().state.doc.toString())
      .toBe('SELECT Int_acm.*\nFROM Int_acm -[hasAuthor]-> Int_researchers -[hasAffiliation]-> Int_affiliations'))
  })

  it('says when two classes have no path, instead of offering one', async () => {
    const user = userEvent.setup()
    const lonely = { ...CATALOG, classes: [...CATALOG.classes, cls('Lonely')] } as QueryCatalog
    render(<SchemaMap catalog={lonely} onInsert={() => {}} onOpenTab={() => {}} />)
    await user.selectOptions(screen.getByTestId('schema-path-from'), 'Int_acm')
    await user.selectOptions(screen.getByTestId('schema-path-to'), 'Lonely')
    expect(screen.getByTestId('schema-path-none')).toHaveTextContent('No chain of join properties links Int_acm to Lonely')
    expect(screen.queryByTestId('schema-path-insert')).toBeNull()
  })

  it(`warns above ${MAP_CLASS_LIMIT} classes that the list reads better`, () => {
    const many = { ...CATALOG, classes: Array.from({ length: MAP_CLASS_LIMIT + 1 }, (_, i) => cls(`C${i}`)), joinProperties: [] } as unknown as QueryCatalog
    render(<SchemaMap catalog={many} onInsert={() => {}} onOpenTab={() => {}} />)
    expect(screen.getByTestId('schema-map-many')).toHaveTextContent('use the list')
  })
})
