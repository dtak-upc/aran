import { describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '@/test/server'
import { demoWorld, operatorFailure, operatorOk, queryEngine } from '@/test/handlers'
import type { QueryCatalog, QueryRunResult } from '@/services/types'
import { editorView, fillEditor, mountWorkbench } from '@/test/workbench'
import { summaryFixture } from '@/test/summary'

/**
 * The workbench's e2e contract, rendered — `e2eContract.test.tsx` again, but in a DOM.
 *
 * The node-environment file proves each testid is still EMITTED by one component rendered to a
 * string. This one mounts the whole `OqlPlanView` over the real `api.ts`, answers `/api` with
 * MSW, and drives it the way `e2e/pages/WorkbenchPage.ts` does — fill, Escape, click Run, wait
 * for results OR an error — so it also catches a control that moved behind a click, a settle
 * state that shows both testids at once, or an action that runs the wrong text. Still not the
 * browser suite: jsdom has no layout, and the server is a script.
 *
 * Each test names the page-object method whose assumption it pins. Since UI Tier B1a the editor is
 * CodeMirror's `.cm-content` (§4.5): `fillEditor()` (`src/test/workbench.tsx`) replaces its document in
 * one input transaction, which is what Playwright's `fill()` amounts to on a contenteditable (B0's
 * go/no-go, item 2).
 */

const CATALOG: QueryCatalog = {
  empty: false,
  schemaVersionId: 'v3',
  versionNumber: 3,
  classes: [
    {
      iri: 'http://ex.org/Int_acm', name: 'Int_acm', intView: 'int_Int_acm', rowCount: 40,
      sources: [{
        datasetId: 'ds-acm', wrapperSql: 'SELECT * FROM ${SNAPSHOT}', intView: 'int_Int_acm', rowCount: 40,
        columns: [{ global: 'http://ex.org/title', globalName: 'title', source: 'title' }],
      }],
    },
    {
      iri: 'http://ex.org/Int_researchers', name: 'Int_researchers', intView: 'int_Int_researchers', rowCount: 20,
      sources: [{
        datasetId: 'ds-res', wrapperSql: 'SELECT * FROM ${SNAPSHOT}', intView: 'int_Int_researchers', rowCount: 20,
        columns: [{ global: 'http://ex.org/full_name', globalName: 'full_name', source: 'full_name' }],
      }],
    },
  ],
  joinProperties: [
    { iri: 'http://ex.org/hasAuthor', name: 'hasAuthor', leftClass: 'Int_acm', rightClass: 'Int_researchers', leftCol: 'http://ex.org/aid', rightCol: 'http://ex.org/rid' },
  ],
  objectProperties: [],
} as unknown as QueryCatalog

function result(overrides: Partial<QueryRunResult> = {}): QueryRunResult {
  return {
    headers: ['http://ex.org/title'], headerNames: ['title'],
    rows: [['Federated Query Processing'], [null]],
    rowCount: 2, truncated: false, elapsedMs: 12,
    ...overrides,
  }
}

const runOk = (r: QueryRunResult) => () => operatorOk({ result: JSON.stringify(r), sql: 'SELECT 1' })
const catalogOk = (c: QueryCatalog = CATALOG) => () => operatorOk({ catalog: JSON.stringify(c) })

/** The editor is its own lazy chunk, so `goto()`'s visibility wait is a find, not a get. */
async function renderWorkbench() {
  const user = await mountWorkbench({ waitForClass: false })
  return { editor: screen.getByTestId('oql-editor'), user }
}

/**
 * `WorkbenchPage.run`: fill, Escape, click Run. Waiting for the settle is the caller's.
 */
async function run(user: ReturnType<typeof userEvent.setup>, text: string) {
  fillEditor(text)
  screen.getByTestId('oql-editor').focus()
  await user.keyboard('{Escape}')
  await user.click(screen.getByTestId('oql-run'))
}

/**
 * The result pane's `data-state` — the state matrix (§4.3) as rendered, decided once by
 * `workbenchRun.resultState` inside `ResultPanel`. Asserted here rather than on a reducer, so a
 * change to what the pane is handed cannot slip past.
 */
function paneState(): string | null {
  return document.querySelector('.result[data-state]')?.getAttribute('data-state') ?? null
}

/** `WorkbenchPage.column`: a header's own first text node, never the sort glyph beside it. */
function headerLabels(table: HTMLElement): string[] {
  return Array.from(table.querySelectorAll('thead th')).map((th) => {
    const label = Array.from(th.childNodes).find((n) => n.nodeType === Node.TEXT_NODE)
    return (label?.textContent ?? '').trim()
  })
}

describe('workbench e2e contract, rendered (jsdom + MSW)', () => {
  it('goto(): the editor is visible and the catalog is read off attributes, not text', async () => {
    server.use(queryEngine({ catalog: catalogOk() }).handler)
    const { editor } = await renderWorkbench()
    expect(editor).toBeVisible()
    // §4.5: oql-editor is CodeMirror's .cm-content — a named, multi-line textbox.
    expect(editor).toHaveClass('cm-content')
    expect(screen.getByRole('textbox', { name: 'OQL query' })).toBe(editor)

    // catalogClassNames() and catalogRelationships() scan attributes with evaluateAll.
    await screen.findByTestId('catalog-class-Int_acm')
    const classes = Array.from(document.querySelectorAll('[data-testid^="catalog-class-"]'))
      .map((el) => el.getAttribute('data-testid')!.replace(/^catalog-class-/, ''))
    expect(classes).toEqual(expect.arrayContaining(['Int_acm', 'Int_researchers']))
    const rel = screen.getByTestId('catalog-rel-hasAuthor')
    expect(rel).toHaveAttribute('data-from', 'Int_acm')
    expect(rel).toHaveAttribute('data-to', 'Int_researchers')
  })

  it('run(): a running query shows neither results nor an error, then settles on the grid (R4)', async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    server.use(queryEngine({
      catalog: catalogOk(),
      'run-oql': async () => { await held; return runOk(result())() },
    }).handler)
    const { user } = await renderWorkbench()
    await screen.findByTestId('catalog-class-Int_acm')

    await run(user, 'SELECT Int_acm.title FROM Int_acm')
    // The settle wait counts `oql-results` OR `oql-error`; neither may exist mid-run, or it
    // would resolve against the previous state.
    expect(screen.queryByTestId('oql-results')).toBeNull()
    expect(screen.queryByTestId('oql-error')).toBeNull()
    expect(paneState()).toBe('running')

    release()
    const table = await screen.findByTestId('oql-results')
    expect(screen.queryByTestId('oql-error')).toBeNull()
    expect(paneState()).toBe('ok')
    expect(headerLabels(table)).toEqual(['title'])
    const cells = within(table).getAllByRole('cell').map((td) => td.textContent?.trim())
    // records() reads a NULL cell as ∅.
    expect(cells).toEqual(['Federated Query Processing', '∅'])
  })

  it('refuseIfErrored(): a failure after a success replaces the grid, message verbatim (R4)', async () => {
    let n = 0
    server.use(queryEngine({
      catalog: catalogOk(),
      'run-oql': () => (++n === 1
        ? runOk(result())()
        : operatorFailure('INVALID_OQL', 'Expected literal at position 38, got the end of the query')),
    }).handler)
    const { user } = await renderWorkbench()
    await screen.findByTestId('catalog-class-Int_acm')

    await run(user, 'SELECT Int_acm.title FROM Int_acm')
    await screen.findByTestId('oql-results')
    await run(user, 'SELECT Int_acm.title FROM Int_acm WHERE Int_acm.title =')

    const error = await screen.findByTestId('oql-error')
    // v34 asserts on the engine's own words; the card may add a heading, never reword them.
    expect(error).toHaveTextContent('Expected literal at position 38, got the end of the query')
    expect(screen.queryByTestId('oql-results')).toBeNull()
    expect(paneState()).toBe('error')
  })

  it('no schema promoted: the editor stays mounted, Run stays enabled, NO_SCHEMA comes back as oql-error', async () => {
    // workbench-contract.spec.ts runs as a4, whose tenant never promotes (audit §4.1 correction 1).
    const engine = queryEngine({
      catalog: () => operatorOk({}), // no catalog payload: nothing promoted
      'run-oql': () => operatorFailure('NO_SCHEMA', 'no active global schema — promote a version first'),
    })
    server.use(engine.handler, http.get('/api/dashboard/summary', () => HttpResponse.json({
      ...summaryFixture({ projects: 1, repositories: 1, datasets: 2, readyDatasets: 2, projectSchemas: [{ projectId: 'p1', activeSchemaVersion: null, draftSchemaVersion: 1 }] }),
    })))
    const { editor, user } = await renderWorkbench()
    expect(editor).toBeVisible()
    expect(screen.getByTestId('oql-run')).toBeEnabled()
    // The guide says what is missing IN THE RESULT AREA, never instead of the editor (J5-F16, S2).
    const guide = await screen.findByTestId('wb-no-schema')
    expect(guide).toBeVisible()
    expect(guide.closest('.result')).not.toBeNull()
    expect(await within(guide).findByTestId('wb-no-schema-promote')).toHaveTextContent('Promote v1')
    expect(editor).toBeVisible()

    await run(user, 'SELECT Anything.x FROM Anything')
    expect(await screen.findByTestId('oql-error')).toHaveTextContent('no active global schema')
    // R1: the text is the query of record — the server decided, nothing client-side blocked it.
    expect(engine.calls.at(-1)).toEqual({ operation: 'run-oql', parameters: { projectId: 'p1', oql: 'SELECT Anything.x FROM Anything' } })
  })

  it('the pager runs the query on screen, not the edited editor text (R3, J5-F1)', async () => {
    const engine = queryEngine({
      catalog: catalogOk(),
      'run-oql': (p) => runOk(result({
        offset: Number(p.offset ?? 0), pageSize: 1000, hasMore: p.offset === undefined, truncated: p.offset === undefined,
      }))(),
    })
    server.use(engine.handler)
    const { user } = await renderWorkbench()
    await screen.findByTestId('catalog-class-Int_acm')

    await run(user, 'SELECT Int_acm.title FROM Int_acm')
    await screen.findByTestId('oql-pager')
    fillEditor('SELECT Int_researchers.full_name FROM Int_researchers')
    await user.click(screen.getByTestId('oql-page-next'))

    await waitFor(() => expect(engine.calls.filter((c) => c.operation === 'run-oql')).toHaveLength(2))
    const page2 = engine.calls.filter((c) => c.operation === 'run-oql')[1].parameters
    expect(page2.oql).toBe('SELECT Int_acm.title FROM Int_acm')
    expect(page2.offset).toBe('1000')
  })

  it('planNodes(): the Plan tab (oql-profiler) is the way to the plan tree, kind and detail on attributes', async () => {
    server.use(queryEngine({
      catalog: catalogOk(),
      'run-oql': runOk(result({
        logicalPlan: 'LogicalProject', optimizedPlan: 'EnumerableProject',
        planShape: { kind: 'PROJECT', detail: 'title', inputs: [{ kind: 'SCAN', detail: 'u_ds_acm_Int_acm, access=FEDERATED', inputs: [] }] },
      })),
    }).handler)
    const { user } = await renderWorkbench()
    await screen.findByTestId('catalog-class-Int_acm')
    await run(user, 'SELECT Int_acm.title FROM Int_acm')
    await screen.findByTestId('oql-results')

    expect(screen.queryByTestId('oql-plan-tree')).toBeNull()
    await user.click(screen.getByTestId('oql-profiler'))
    const tree = await screen.findByTestId('oql-plan-tree')
    const nodes = within(tree).getAllByTestId('plan-node')
      .map((el) => [el.getAttribute('data-kind'), el.getAttribute('data-detail')])
    // planScans() compares data-detail against u_/int_/src_ — the access mode is its own attribute.
    expect(nodes).toEqual([['PROJECT', 'title'], ['SCAN', 'u_ds_acm_Int_acm']])

    // v32:277→289 — planScans() then column(): the Plan tab hid the grid, and the page object's
    // rows()/column()/records() bring it back through the Results tab (§4.5's one page-object change).
    expect(screen.queryByTestId('oql-results')).toBeNull()
    await user.click(screen.getByTestId('oql-tab-results'))
    expect(headerLabels(await screen.findByTestId('oql-results'))).toEqual(['title'])
  })

  it('the demo world answers as MSW handlers: the same scenario the demo build shows', async () => {
    server.use(demoWorld())
    const { user } = await renderWorkbench()
    await screen.findByTestId('catalog-class-IPaper')
    await run(user, 'SELECT IPaper.title FROM IPaper')
    expect(await screen.findByTestId('oql-results')).toBeVisible()
  })

  it('an unreachable catalog is a catalog-error card with retry, never an empty schema', async () => {
    // waitForCatalogClasses() reloads until classes appear; the card is what a user sees instead.
    server.use(queryEngine({ catalog: () => HttpResponse.error() }).handler)
    await renderWorkbench()
    expect(await screen.findByTestId('catalog-error')).toHaveTextContent(/could not reach aran/i)
  })
  it('export-all and save-as-product receive lastRun.text after an edit, never the editor (R3, J5-F1)', async () => {
    const exports: Array<{ projectId: string; oql: string; format: string }> = []
    const created: Array<{ projectId: string; body: { name: string; oql: string; accessMode?: string } }> = []
    server.use(
      queryEngine({ catalog: catalogOk(), 'run-oql': runOk(result()) }).handler,
      http.post('/api/query/export', async ({ request }) => {
        exports.push((await request.json()) as { projectId: string; oql: string; format: string })
        return new HttpResponse('title\n', { headers: { 'X-Aran-Row-Count': '1', 'Content-Type': 'text/csv' } })
      }),
      http.get('/api/projects', () => HttpResponse.json([
        { id: 'p-1', tenantId: 't', name: 'Bibliometrics', description: '', createdBy: 'tester', createdAt: '2026-09-01T00:00:00Z', color: '', privacy: 'PRIVATE', status: 'ACTIVE', progress: 0 },
      ])),
      http.post('/api/projects/:projectId/products', async ({ request, params }) => {
        const body = (await request.json()) as { name: string; oql: string; accessMode?: string }
        created.push({ projectId: String(params.projectId), body })
        return HttpResponse.json({ id: 'prod-1', projectId: params.projectId, name: body.name, oql: body.oql, accessMode: body.accessMode, status: 'PENDING' })
      }),
    )
    const createObjectURL = vi.fn(() => 'blob:export')
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() })
    HTMLAnchorElement.prototype.click = vi.fn()
    const { user } = await renderWorkbench()
    await screen.findByTestId('catalog-class-Int_acm')

    await run(user, 'SELECT Int_acm.title FROM Int_acm')
    await screen.findByTestId('oql-results')
    fillEditor('SELECT Int_researchers.full_name FROM Int_researchers')
    expect(await screen.findByTestId('oql-stale')).toBeVisible()
    expect(paneState()).toBe('stale')

    await user.click(screen.getByTestId('oql-export'))
    await user.click(screen.getByTestId('oql-export-all'))
    await waitFor(() => expect(exports).toEqual([{ projectId: 'p1', oql: 'SELECT Int_acm.title FROM Int_acm', format: 'CSV' }]))

    await user.click(screen.getByTestId('oql-save-product'))
    expect(await screen.findByTestId('product-definition')).toHaveTextContent('SELECT Int_acm.title FROM Int_acm')

    // What the dialog shows is not what it sends unless this is asserted too: complete the save
    // and read the POST. The editor still holds the Int_researchers query.
    await user.selectOptions(await screen.findByLabelText('PROJECT'), 'p-1')
    await user.type(screen.getByLabelText('NAME'), 'acm_titles')
    await user.click(screen.getByRole('button', { name: 'save only' }))
    await screen.findByTestId('product-saved-note')
    expect(editorView().state.doc.toString()).toBe('SELECT Int_researchers.full_name FROM Int_researchers')
    expect(created).toEqual([{
      projectId: 'p-1',
      body: { name: 'acm_titles', oql: 'SELECT Int_acm.title FROM Int_acm', accessMode: 'MATERIALIZED' },
    }])
  })

  it("a check-oql finding is advice: oql-diagnostic in the status bar, never oql-error, and Run still sends the text (R1)", async () => {
    const engine = queryEngine({
      catalog: catalogOk(),
      'check-oql': () => HttpResponse.json({
        success: false, errorCode: 'INVALID_OQL', errorMessage: 'Unknown class: Paper',
        data: { stage: 'plan', token: 'Paper', alternatives: '["Int_acm"]' },
      }, { status: 422 }),
      'run-oql': () => operatorFailure('INVALID_OQL', 'Unknown class: Paper'),
    })
    server.use(engine.handler)
    const { user } = await renderWorkbench()
    await screen.findByTestId('catalog-class-Int_acm')

    fillEditor('SELECT Paper.title FROM Paper')
    const diagnostics = await screen.findByTestId('oql-diagnostic', {}, { timeout: 3000 })
    expect(diagnostics).toHaveTextContent('Unknown class: Paper')
    expect(screen.queryByTestId('oql-error')).toBeNull()
    expect(screen.getByTestId('oql-run')).toBeEnabled()

    await user.click(screen.getByTestId('oql-run'))
    expect(await screen.findByTestId('oql-error')).toHaveTextContent('Unknown class: Paper')
    expect(engine.calls.filter((c) => c.operation === 'run-oql').map((c) => c.parameters.oql)).toEqual(['SELECT Paper.title FROM Paper'])
  })

  it('the error card names the kind, says where, and moves the caret there (S5, J5-F15)', async () => {
    server.use(queryEngine({
      catalog: catalogOk(),
      'run-oql': () => HttpResponse.json({
        success: false, errorCode: 'INVALID_OQL',
        errorMessage: 'Expected literal at position 55, got the end of the query',
        data: { stage: 'parse', position: '55', line: '2', column: '35' },
      }, { status: 422 }),
    }).handler)
    const { user } = await renderWorkbench()
    await screen.findByTestId('catalog-class-Int_acm')

    const text = 'SELECT Int_acm.title\nFROM Int_acm WHERE Int_acm.title ='
    await run(user, text)
    const card = await screen.findByTestId('oql-error')
    expect(card).toHaveTextContent('Syntax error')
    // One place, said once: the line and column below, not the parser's offset as well.
    expect(within(card).getByTestId('oql-error-message')).toHaveTextContent(/^Expected literal, got the end of the query$/)
    const where = within(card).getByTestId('oql-error-location')
    expect(where).toHaveTextContent('line 2, column 35')
    editorView().dispatch({ selection: { anchor: 0 } })
    await user.click(where)
    expect(editorView().state.selection.main.head).toBe(text.length)
  })

  it("while a run is in flight the editor's shortcuts do not start another request (D7)", async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    const engine = queryEngine({
      catalog: catalogOk(),
      'run-oql': async () => { await held; return runOk(result())() },
      'rewrite-oql': () => operatorOk({ sql: 'SELECT 1', logicalPlan: '', optimizedPlan: '' }),
    })
    server.use(engine.handler)
    const { user } = await renderWorkbench()
    await screen.findByTestId('catalog-class-Int_acm')

    await run(user, 'SELECT Int_acm.title FROM Int_acm')
    await screen.findByTestId('oql-stop-waiting')
    const editor = screen.getByTestId('oql-editor')
    // Explain, Run and Run at cursor — the toolbar shows none of them while this tab waits.
    fireEvent.keyDown(editor, { key: 'Enter', keyCode: 13, ctrlKey: true, shiftKey: true })
    fireEvent.keyDown(editor, { key: 'Enter', keyCode: 13, ctrlKey: true })
    fireEvent.keyDown(editor, { key: 'Enter', keyCode: 13, ctrlKey: true, altKey: true })
    await new Promise((r) => setTimeout(r, 30))
    expect(screen.getByTestId('oql-stop-waiting')).toBeVisible()
    expect(engine.calls.map((c) => c.operation).filter((o) => o !== 'catalog')).toEqual(['run-oql'])
    // Consumed, not typed: no newline went into the query.
    expect(editorView().state.doc.toString()).toBe('SELECT Int_acm.title FROM Int_acm')

    release()
    expect(await screen.findByTestId('oql-results')).toBeVisible()
    expect(screen.queryByTestId('oql-stopped')).toBeNull()
  })

  it('a failure in the statement run at the cursor moves the caret into THAT statement, not the first', async () => {
    // The server's position is into the text it was sent — the second statement alone — so the
    // card must add where that statement starts in the buffer (`failedFrom`).
    const second = 'SELECT Int_researchers.full_name FROM Int_researchers WHERE WHERE'
    const at = second.lastIndexOf('WHERE')
    const engine = queryEngine({
      catalog: catalogOk(),
      'run-oql': () => HttpResponse.json({
        success: false, errorCode: 'INVALID_OQL',
        errorMessage: `Unexpected WHERE at position ${at}`,
        data: { stage: 'parse', position: String(at), line: '1', column: String(at + 1) },
      }, { status: 422 }),
    })
    server.use(engine.handler)
    const { user } = await renderWorkbench()
    await screen.findByTestId('catalog-class-Int_acm')

    const buffer = `SELECT Int_acm.title FROM Int_acm;\n\n${second};`
    fillEditor(buffer)
    editorView().dispatch({ selection: { anchor: buffer.length - 3 } })
    await user.click(screen.getByTestId('oql-run-menu'))
    await user.click(screen.getByTestId('oql-run-statement'))
    const card = await screen.findByTestId('oql-error')
    expect(engine.calls.filter((c) => c.operation === 'run-oql').map((c) => c.parameters.oql)).toEqual([second])

    editorView().dispatch({ selection: { anchor: 0 } })
    await user.click(within(card).getByTestId('oql-error-location'))
    const sel = editorView().state.selection.main
    const start = buffer.indexOf(second)
    expect({ from: sel.from, to: sel.to }).toEqual({ from: start + at, to: start + at + 'WHERE'.length })
    expect(buffer.slice(sel.from, sel.to)).toBe('WHERE')
  })

  it('Stop waiting drops the answer and shows neither result nor error; the server is not told (D7)', async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    const engine = queryEngine({
      catalog: catalogOk(),
      'run-oql': async () => { await held; return runOk(result())() },
    })
    server.use(engine.handler)
    const { user } = await renderWorkbench()
    await screen.findByTestId('catalog-class-Int_acm')

    await run(user, 'SELECT Int_acm.title FROM Int_acm')
    const stop = await screen.findByTestId('oql-stop-waiting')
    expect(stop).toHaveAttribute('title', expect.stringContaining('up to about four minutes'))
    await user.click(stop)
    expect(await screen.findByTestId('oql-stopped')).toHaveTextContent('may still be finishing')
    expect(paneState()).toBe('stopped')
    release()
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByTestId('oql-results')).toBeNull()
    expect(screen.queryByTestId('oql-error')).toBeNull()
    expect(paneState()).toBe('stopped')
    expect(screen.getByTestId('oql-run')).toBeEnabled()
  })
})
