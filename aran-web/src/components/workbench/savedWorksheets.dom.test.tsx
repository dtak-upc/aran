import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { axeViolations } from '@/test/axe'
import { server } from '@/test/server'
import { operatorOk, queryEngine } from '@/test/handlers'
import { useProjectsStore } from '@/stores/projectsStore'
import { useJobsStore } from '@/stores/jobsStore'
import { saveWorksheet, worksheetKey } from '@/lib/worksheetTabs'
import { TEST_OWNER, signIn } from '@/test/owner'
import { openedWorksheet } from '@/lib/worksheetStore'
import { workbenchQueryPath, worksheetPath } from '@/lib/workbenchStorage'
import type { Job, QueryCatalog, SaveWorksheetBody, Worksheet } from '@/services/types'
import { stubClipboard } from '@/test/clipboard'
import { checkOqlOk, editorText, editorView, fillEditor, mountWorkbench } from '@/test/workbench'

/**
 * Saved worksheets in the workbench (audit §4.3 S9, W-B9), through the DOM over the real `api.ts`
 * with MSW standing in for the store: save, save again with If-Match, the two-way choice a
 * concurrent save leaves, another member's worksheet read-only with "Duplicate to edit", nothing
 * discarded without a question, and a binding whose worksheet has gone.
 */

const CATALOG = {
  empty: false, schemaVersionId: 'v3', versionNumber: 3,
  classes: [{
    iri: 'http://ex.org/Int_acm', name: 'Int_acm', intView: 'int_Int_acm', rowCount: 40, enforcedConstraintCount: 0,
    sources: [{
      datasetId: 'ds-acm', wrapperSql: 'SELECT * FROM ${SNAPSHOT}', intView: 'int_Int_acm', rowCount: 40,
      columns: [{ global: 'http://ex.org/title', globalName: 'title', source: 'title', sqlType: 'VARCHAR' }],
    }],
  }],
  joinProperties: [],
  objectProperties: [],
} as unknown as QueryCatalog

const PROJECT = { id: 'p1', name: 'Papers', description: '', ownerId: 'u1', createdAt: '2026-09-01T00:00:00Z' }

function worksheet(over: Partial<Worksheet> = {}): Worksheet {
  return {
    id: 'w1', projectId: 'p1', title: 'Monthly papers', ownerId: 'u1', ownerName: 'Ada', ownedByCaller: true,
    version: 1, createdAt: '2026-09-30T10:00:00Z', updatedAt: '2026-09-30T10:00:00Z',
    tabs: [{ id: 't1', title: 'Papers', lang: 'oql', oql: 'SELECT Int_acm.title FROM Int_acm', sql: '' }],
    ...over,
  }
}

/** The store, in memory: what each request sent, and what it answers. */
function store(initial: Worksheet[] = []) {
  const rows = new Map(initial.map((w) => [w.id, w]))
  const sent: Array<{ method: string; path: string; ifMatch: string | null; body?: SaveWorksheetBody }> = []
  let next = 2
  let conflictOnce = false
  const handlers = [
    http.get('/api/projects/p1/worksheets', () => HttpResponse.json([...rows.values()].map(({ tabs: _t, ...s }) => s))),
    http.get('/api/projects/p1/worksheets/:id', ({ params }) => {
      const w = rows.get(String(params.id))
      return w ? HttpResponse.json(w) : HttpResponse.json({ title: 'Not Found', status: 404, detail: 'Worksheet not found' }, { status: 404 })
    }),
    http.post('/api/projects/p1/worksheets', async ({ request }) => {
      const body = (await request.json()) as SaveWorksheetBody
      sent.push({ method: 'POST', path: '/worksheets', ifMatch: request.headers.get('If-Match'), body })
      const w = worksheet({ id: `w${next++}`, title: body.title, tabs: body.tabs, version: 1, ownedByCaller: true, ownerName: 'Me' })
      rows.set(w.id, w)
      return HttpResponse.json(w, { status: 201 })
    }),
    http.put('/api/projects/p1/worksheets/:id', async ({ request, params }) => {
      const body = (await request.json()) as SaveWorksheetBody
      const ifMatch = request.headers.get('If-Match')
      sent.push({ method: 'PUT', path: `/worksheets/${params.id}`, ifMatch, body })
      const w = rows.get(String(params.id))!
      if (conflictOnce || ifMatch !== `"${w.version}"`) {
        conflictOnce = false
        return HttpResponse.json({ title: 'Conflict', status: 409, errorCode: 'VERSION_CONFLICT',
          detail: `This worksheet was saved elsewhere after the version you opened; it is now v${w.version}.` }, { status: 409 })
      }
      const saved = { ...w, title: body.title, tabs: body.tabs, version: w.version + 1 }
      rows.set(saved.id, saved)
      return HttpResponse.json(saved)
    }),
    http.delete('/api/projects/p1/worksheets/:id', ({ request, params }) => {
      sent.push({ method: 'DELETE', path: `/worksheets/${params.id}`, ifMatch: request.headers.get('If-Match') })
      rows.delete(String(params.id))
      return new HttpResponse(null, { status: 204 })
    }),
  ]
  server.use(...handlers)
  return {
    sent, rows,
    /** Someone saved it elsewhere: the stored version moves on. */
    savedElsewhere(id: string, oql: string) {
      const w = rows.get(id)!
      rows.set(id, { ...w, version: w.version + 1, tabs: [{ ...w.tabs[0], oql }] })
    },
    conflictNextSave() { conflictOnce = true },
  }
}

const RESULT = {
  headers: ['http://ex.org/title'], headerNames: ['title'], rows: [['Federated Query Processing']],
  rowCount: 1, truncated: false, elapsedMs: 4,
}

async function renderWorkbench(waitForClass: string | false = 'Int_acm', project: string | null = 'p1') {
  const engine = queryEngine({
    catalog: () => operatorOk({ catalog: JSON.stringify(CATALOG) }),
    'check-oql': checkOqlOk,
    'run-oql': () => operatorOk({ result: JSON.stringify(RESULT), sql: 'SELECT 1' }),
  })
  lastEngine = engine
  server.use(engine.handler)
  const user = await mountWorkbench({ waitForClass, project })
  // jsdom's 1024 px window starts the side panel as a rail; its Worksheets button opens it there.
  await user.click(screen.getByTestId('wb-rail-worksheets'))
  return user
}

const state = () => screen.getByTestId('wb-ws-current').getAttribute('data-state')
let lastEngine: ReturnType<typeof queryEngine> | null = null

/** The signed-in owner's own tabs key: the worksheet is kept per user and tenant. */
const KEPT = worksheetKey(TEST_OWNER)!

beforeEach(() => {
  localStorage.clear()
  signIn()
  useProjectsStore.setState({ projects: [PROJECT] as never, status: 'ready', activeProjectId: 'p1' })
})

describe('saving a worksheet to a project (W-B9)', () => {
  it('a first save asks for a name and the project, then later saves name the version they edited', async () => {
    const s = store()
    const user = await renderWorkbench()
    await screen.findByTestId('wb-ws-empty')
    expect(state()).toBe('scratch')
    fillEditor('SELECT Int_acm.title FROM Int_acm')

    await user.click(screen.getByTestId('wb-ws-save'))
    const dialog = await screen.findByTestId('wb-ws-save-dialog')
    expect(within(dialog).getByTestId('wb-ws-project-select')).toHaveValue('p1')
    await user.type(within(dialog).getByTestId('wb-ws-name'), 'Monthly papers')
    await user.click(within(dialog).getByTestId('wb-ws-save-confirm'))

    await waitFor(() => expect(state()).toBe('saved'))
    expect(s.sent[0]).toMatchObject({ method: 'POST', ifMatch: null })
    expect(s.sent[0].body?.tabs[0]).toMatchObject({ oql: 'SELECT Int_acm.title FROM Int_acm', lang: 'oql' })
    expect(screen.getByTestId('wb-ws-title')).toHaveTextContent('Monthly papers')
    expect(screen.getByTestId('wb-ws-chip')).toHaveAttribute('data-state', 'saved')
    expect(await screen.findByTestId('wb-ws-item')).toHaveAttribute('data-title', 'Monthly papers')

    fillEditor('SELECT Int_acm.* FROM Int_acm')
    await waitFor(() => expect(state()).toBe('changed'))
    await user.click(screen.getByTestId('wb-ws-save'))
    await waitFor(() => expect(state()).toBe('saved'))
    expect(s.sent[1]).toMatchObject({ method: 'PUT', path: '/worksheets/w2', ifMatch: '"1"' })
    expect(screen.getByTestId('wb-ws-status')).toHaveTextContent('Saved · v2')
  })

  it('the binding is in this browser the moment a save resolves — a reload or a closed tab right after stays bound', async () => {
    store()
    const user = await renderWorkbench()
    await screen.findByTestId('wb-ws-empty')
    fillEditor('SELECT Int_acm.title FROM Int_acm')
    // Past the keep debounce, so only the save itself can put the binding there.
    await new Promise((r) => setTimeout(r, 450))
    const kept = () => JSON.parse(localStorage.getItem(KEPT) ?? '{}').binding ?? null
    expect(kept()).toBeNull()

    await user.click(screen.getByTestId('wb-ws-save'))
    const dialog = await screen.findByTestId('wb-ws-save-dialog')
    await user.type(within(dialog).getByTestId('wb-ws-name'), 'Monthly papers')
    await user.click(within(dialog).getByTestId('wb-ws-save-confirm'))
    await waitFor(() => expect(state()).toBe('saved'))
    expect(kept()).toMatchObject({ id: 'w2', version: 1, title: 'Monthly papers' })

    fillEditor('SELECT Int_acm.* FROM Int_acm')
    await waitFor(() => expect(state()).toBe('changed'))
    await user.click(screen.getByTestId('wb-ws-save'))
    await waitFor(() => expect(state()).toBe('saved'))
    // Not left at v1, whose next save would 409 against this very save.
    expect(kept()).toMatchObject({ id: 'w2', version: 2 })
  })

  it('an edit still waiting to be kept is written when the page is left', async () => {
    store()
    await renderWorkbench()
    await new Promise((r) => setTimeout(r, 450))
    fillEditor('SELECT Int_acm.title FROM Int_acm -- typed just before the reload')
    window.dispatchEvent(new Event('pagehide'))
    expect(localStorage.getItem(KEPT)).toContain('-- typed just before the reload')
  })

  it('"Save as new…" to another project leaves the pane listing the project its select names', async () => {
    useProjectsStore.setState({
      projects: [PROJECT, { ...PROJECT, id: 'p2', name: 'Other' }] as never, status: 'ready', activeProjectId: 'p1',
    })
    store([])
    const elsewhere: Worksheet[] = []
    server.use(
      http.get('/api/projects/p2/worksheets', () => HttpResponse.json(elsewhere.map(({ tabs: _t, ...s }) => s))),
      http.post('/api/projects/p2/worksheets', async ({ request }) => {
        const body = (await request.json()) as SaveWorksheetBody
        const w = worksheet({ id: 'w9', projectId: 'p2', title: body.title, tabs: body.tabs, ownerName: 'Me' })
        elsewhere.push(w)
        return HttpResponse.json(w, { status: 201 })
      }),
    )
    const user = await renderWorkbench()
    await screen.findByTestId('wb-ws-empty')
    fillEditor('SELECT Int_acm.title FROM Int_acm')
    await user.click(screen.getByTestId('wb-ws-save-as'))
    const dialog = await screen.findByTestId('wb-ws-save-dialog')
    await user.selectOptions(within(dialog).getByTestId('wb-ws-project-select'), 'p2')
    await user.type(within(dialog).getByTestId('wb-ws-name'), 'Kept elsewhere')
    await user.click(within(dialog).getByTestId('wb-ws-save-confirm'))

    await waitFor(() => expect(state()).toBe('saved'))
    expect(screen.getByTestId('wb-ws-project')).toHaveValue('p1')
    await screen.findByTestId('wb-ws-empty')
    expect(screen.queryByTestId('wb-ws-item')).toBeNull()
  })

  it('Ctrl+S saves from the editor, and never reaches the browser', async () => {
    const s = store([worksheet({ id: 'w1', version: 4 })])
    saveWorksheet(openedWorksheet(worksheet({ id: 'w1', version: 4 })), TEST_OWNER)
    await renderWorkbench()
    fillEditor('SELECT Int_acm.* FROM Int_acm')
    const event = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true })
    editorView().contentDOM.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    // The keystroke React has not rendered yet is in what is sent: the save reads the editor itself.
    await waitFor(() => expect(s.sent.at(-1)).toMatchObject({ method: 'PUT', ifMatch: '"4"' }))
    expect(s.sent.at(-1)?.body?.tabs[0].oql).toBe('SELECT Int_acm.* FROM Int_acm')
  })

  it('Ctrl+S on a non-Latin layout (key "ы", code KeyS) saves too, instead of the browser saving the page', async () => {
    const s = store([worksheet({ id: 'w1', version: 4 })])
    saveWorksheet(openedWorksheet(worksheet({ id: 'w1', version: 4 })), TEST_OWNER)
    await renderWorkbench()
    fillEditor('SELECT Int_acm.* FROM Int_acm')
    const event = new KeyboardEvent('keydown', { key: 'ы', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true })
    editorView().contentDOM.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    await waitFor(() => expect(s.sent.at(-1)).toMatchObject({ method: 'PUT', ifMatch: '"4"' }))
  })

  it('Ctrl+S on a worksheet with nothing unsaved writes no new version, and says it is saved', async () => {
    const s = store([worksheet({ id: 'w1', version: 4 })])
    saveWorksheet(openedWorksheet(worksheet({ id: 'w1', version: 4 })), TEST_OWNER)
    await renderWorkbench()
    editorView().contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true }))
    expect(await screen.findByTestId('wb-toast')).toHaveTextContent('“Monthly papers” is already saved (v4).')
    expect(s.sent).toEqual([])
  })

  it('a keystroke made while a save was in flight stays an unsaved change', async () => {
    store([worksheet()])
    saveWorksheet(openedWorksheet(worksheet()), TEST_OWNER)
    let release!: () => void
    server.use(http.put('/api/projects/p1/worksheets/w1', async ({ request }) => {
      const body = (await request.json()) as SaveWorksheetBody
      await new Promise<void>((r) => { release = r })
      return HttpResponse.json(worksheet({ version: 2, tabs: body.tabs }))
    }))
    const user = await renderWorkbench()
    fillEditor('edit one')
    await user.click(screen.getByTestId('wb-ws-save'))
    await waitFor(() => expect(release).toBeTypeOf('function'))
    fillEditor('edit two')
    // Let the edit reach the worksheet before the answer does: the binding must still be the SENT tabs.
    await new Promise((r) => setTimeout(r, 50))
    release()
    await waitFor(() => expect(screen.getByTestId('wb-ws-status')).toHaveTextContent('Unsaved changes since v2'))
  })
})

describe('a save made elsewhere since (409): Load theirs / Save mine as a copy', () => {
  it('"Save mine as a copy" keeps theirs and saves these tabs as a new worksheet of the user\'s', async () => {
    const s = store([worksheet()])
    saveWorksheet(openedWorksheet(worksheet()), TEST_OWNER)
    const user = await renderWorkbench()
    s.savedElsewhere('w1', 'SELECT Int_acm.title FROM Int_acm -- theirs')
    fillEditor('SELECT Int_acm.* FROM Int_acm')
    await user.click(screen.getByTestId('wb-ws-save'))

    const dialog = await screen.findByTestId('wb-ws-conflict')
    expect(dialog).toHaveAttribute('role', 'alertdialog')
    expect(dialog).toHaveTextContent('your edits since v1 are discarded')
    await user.click(within(dialog).getByTestId('wb-ws-save-copy'))

    await waitFor(() => expect(screen.queryByTestId('wb-ws-conflict')).toBeNull())
    expect(s.sent.at(-1)).toMatchObject({ method: 'POST', body: { title: 'Monthly papers (my copy)' } })
    expect(screen.getByTestId('wb-ws-title')).toHaveTextContent('Monthly papers (my copy)')
    expect(editorText()).toBe('SELECT Int_acm.* FROM Int_acm')
    expect(s.rows.get('w1')?.tabs[0].oql).toContain('-- theirs')
  })

  it('while the list refreshes after the copy it is marked busy, so a reader waits for the copy to arrive', async () => {
    const s = store([worksheet()])
    saveWorksheet(openedWorksheet(worksheet()), TEST_OWNER)
    const user = await renderWorkbench()
    expect(await screen.findByTestId('wb-ws-item')).toHaveAttribute('data-title', 'Monthly papers')
    expect(screen.getByTestId('wb-ws-list')).not.toHaveAttribute('aria-busy')
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    server.use(http.get('/api/projects/p1/worksheets', async () => {
      await held
      return HttpResponse.json([...s.rows.values()].map(({ tabs: _t, ...w }) => w))
    }))
    s.savedElsewhere('w1', 'theirs')
    fillEditor('mine')
    await user.click(screen.getByTestId('wb-ws-save'))
    await user.click(await screen.findByTestId('wb-ws-save-copy'))
    await waitFor(() => expect(screen.queryByTestId('wb-ws-conflict')).toBeNull())

    // The refresh has not answered: the old items stay, and the list says it is not settled.
    expect(screen.getByTestId('wb-ws-list')).toHaveAttribute('aria-busy', 'true')
    expect(screen.getAllByTestId('wb-ws-item')).toHaveLength(1)
    release()
    await waitFor(() => expect(screen.getByTestId('wb-ws-list')).not.toHaveAttribute('aria-busy'))
    expect(screen.getAllByTestId('wb-ws-item').map((el) => el.getAttribute('data-title')).sort())
      .toEqual(['Monthly papers', 'Monthly papers (my copy)'])
  })

  it('a rename that meets a newer save closes the rename dialog, and the copy carries the new name', async () => {
    const s = store([worksheet()])
    saveWorksheet(openedWorksheet(worksheet()), TEST_OWNER)
    const user = await renderWorkbench()
    s.savedElsewhere('w1', 'theirs')
    await user.click(screen.getByTestId('wb-ws-rename'))
    const rename = await screen.findByTestId('wb-ws-save-dialog')
    await user.clear(within(rename).getByTestId('wb-ws-name'))
    await user.type(within(rename).getByTestId('wb-ws-name'), 'Q3 report')
    await user.click(within(rename).getByTestId('wb-ws-save-confirm'))

    const conflict = await screen.findByTestId('wb-ws-conflict')
    // Left open under the conflict, the rename would then save over whatever that choice leaves bound.
    expect(screen.queryByTestId('wb-ws-save-dialog')).toBeNull()
    expect(within(conflict).getByTestId('wb-ws-copy-title')).toHaveTextContent('“Q3 report”')
    await user.click(within(conflict).getByTestId('wb-ws-save-copy'))

    await waitFor(() => expect(screen.queryByTestId('wb-ws-conflict')).toBeNull())
    expect(s.sent.at(-1)).toMatchObject({ method: 'POST', body: { title: 'Q3 report' } })
    expect(screen.getByTestId('wb-ws-title')).toHaveTextContent('Q3 report')
    expect(screen.queryByTestId('wb-ws-save-dialog')).toBeNull()
    expect(s.rows.get('w1')?.title).toBe('Monthly papers')
  })

  it('a rename that fails otherwise says so in its dialog, which stays open to retry', async () => {
    store([worksheet()])
    saveWorksheet(openedWorksheet(worksheet()), TEST_OWNER)
    server.use(http.put('/api/projects/p1/worksheets/w1', () =>
      HttpResponse.json({ title: 'Bad Request', status: 400, detail: 'A worksheet name holds at most 200 characters.' }, { status: 400 })))
    const user = await renderWorkbench()
    await user.click(screen.getByTestId('wb-ws-rename'))
    const rename = await screen.findByTestId('wb-ws-save-dialog')
    await user.type(within(rename).getByTestId('wb-ws-name'), ' (Q3)')
    await user.click(within(rename).getByTestId('wb-ws-save-confirm'))
    expect(await within(rename).findByTestId('wb-ws-save-error')).toHaveTextContent('at most 200 characters')
    expect(screen.getByTestId('wb-ws-save-dialog')).toBeInTheDocument()
  })

  it('"Load theirs" replaces these tabs with the saved version, as the dialog said', async () => {
    const s = store([worksheet()])
    saveWorksheet(openedWorksheet(worksheet()), TEST_OWNER)
    const user = await renderWorkbench()
    s.savedElsewhere('w1', 'SELECT Int_acm.title FROM Int_acm -- theirs')
    fillEditor('mine')
    await user.click(screen.getByTestId('wb-ws-save'))
    await user.click(await screen.findByTestId('wb-ws-load-theirs'))

    await waitFor(() => expect(editorText()).toBe('SELECT Int_acm.title FROM Int_acm -- theirs'))
    expect(state()).toBe('saved')
    expect(screen.getByTestId('wb-ws-status')).toHaveTextContent('v2')
  })

  it('"Keep editing" saves nothing and keeps the edits; the next save asks again', async () => {
    const s = store([worksheet()])
    saveWorksheet(openedWorksheet(worksheet()), TEST_OWNER)
    const user = await renderWorkbench()
    s.savedElsewhere('w1', 'theirs')
    fillEditor('mine')
    await user.click(screen.getByTestId('wb-ws-save'))
    await user.click(await screen.findByTestId('wb-ws-conflict-cancel'))
    expect(editorText()).toBe('mine')
    expect(state()).toBe('changed')
    await user.click(screen.getByTestId('wb-ws-save'))
    expect(await screen.findByTestId('wb-ws-conflict')).toBeInTheDocument()
  })
})

describe('another member\'s worksheet: read-only, "Duplicate to edit" (§4.3 S9)', () => {
  it('opens read-only from the list, says whose it is, and a duplicate becomes the user\'s own', async () => {
    const s = store([worksheet({ ownedByCaller: false, ownerName: 'Ada' })])
    const user = await renderWorkbench()
    const item = await screen.findByTestId('wb-ws-item')
    expect(item).toHaveTextContent('read-only')
    await user.click(item)

    await waitFor(() => expect(editorText()).toBe('SELECT Int_acm.title FROM Int_acm'))
    expect(state()).toBe('readonly')
    expect(screen.getByTestId('wb-ws-readonly')).toHaveTextContent("Ada's worksheet")
    expect(screen.getByTestId('oql-editor')).toHaveAttribute('aria-readonly', 'true')
    expect(screen.queryByTestId('wb-ws-save')).toBeNull()
    expect(screen.queryByTestId('wb-ws-delete')).toBeNull()
    expect(screen.queryByTestId('wb-tab-close')).toBeNull()

    await user.click(screen.getByTestId('wb-ws-duplicate'))
    const dialog = await screen.findByTestId('wb-ws-save-dialog')
    expect(within(dialog).getByTestId('wb-ws-name')).toHaveValue('Copy of Monthly papers')
    await user.click(within(dialog).getByTestId('wb-ws-save-confirm'))

    await waitFor(() => expect(state()).toBe('saved'))
    expect(s.sent.at(-1)).toMatchObject({ method: 'POST', body: { title: 'Copy of Monthly papers' } })
    expect(screen.getByTestId('oql-editor')).toHaveAttribute('aria-readonly', 'false')
  })

  it('a schema insert writes nothing into it, says so, and Run sends the text on screen (R1)', async () => {
    store([worksheet({ ownedByCaller: false, ownerName: 'Ada' })])
    const user = await renderWorkbench()
    await user.click(await screen.findByTestId('wb-ws-item'))
    await waitFor(() => expect(state()).toBe('readonly'))
    const shown = 'SELECT Int_acm.title FROM Int_acm'
    expect(editorText()).toBe(shown)

    await user.click(screen.getByTestId('wb-side-tab-schema'))
    await user.click(screen.getAllByTestId('schema-insert-class')[0])
    expect(editorText()).toBe(shown)
    expect(screen.getByTestId('wb-ws-readonly-refused')).toHaveTextContent('Nothing was written into it')
    // Code that reaches the view directly is refused too: only the owner's version can land.
    editorView().dispatch({ changes: { from: 0, insert: 'Int_acm' } })
    expect(editorText()).toBe(shown)

    await user.click(screen.getByTestId('oql-run'))
    await screen.findByTestId('oql-results')
    expect(lastEngine?.calls.filter((c) => c.operation === 'run-oql').map((c) => c.parameters.oql)).toEqual([shown])
    expect(screen.queryByTestId('oql-stale')).toBeNull()
  })

  it('axe finds nothing on the Worksheets pane, read-only banner and all', async () => {
    store([worksheet({ ownedByCaller: false, ownerName: 'Ada' })])
    const user = await renderWorkbench()
    await user.click(await screen.findByTestId('wb-ws-item'))
    await screen.findByTestId('wb-ws-readonly')
    expect(await axeViolations()).toEqual([])
  })
})

describe('a failed project load is said with a retry, never as an empty picker', () => {
  function projectsAnswering(...answers: Array<'fail' | 'ok'>) {
    let calls = 0
    server.use(http.get('/api/projects', () => {
      const answer = answers[Math.min(calls++, answers.length - 1)]
      return answer === 'ok'
        ? HttpResponse.json([PROJECT])
        : HttpResponse.json({ title: 'Service Unavailable', status: 503, detail: 'The server is restarting.' }, { status: 503 })
    }))
    return { calls: () => calls }
  }

  it('the Worksheets pane asks again, says the load failed, and its retry brings the projects', async () => {
    useProjectsStore.setState({ projects: [], status: 'error', error: 'The server is restarting.', activeProjectId: null })
    const answers = projectsAnswering('fail', 'ok')
    store()
    // No project, so no schema to list: a query runs over one project's.
    const user = await renderWorkbench(false, null)
    const failed = await screen.findByTestId('wb-ws-projects-error')
    expect(answers.calls()).toBe(1)
    expect(failed).toHaveAttribute('role', 'alert')
    expect(failed).toHaveTextContent('The projects could not be loaded')
    expect(failed).toHaveTextContent('The server is restarting.')
    expect(screen.queryByTestId('wb-ws-no-project')).toBeNull()

    await user.click(within(failed).getByRole('button', { name: /retry/ }))
    await waitFor(() => expect(screen.queryByTestId('wb-ws-projects-error')).toBeNull())
    expect(within(screen.getByTestId('wb-ws-project')).getByRole('option', { name: 'Papers' })).toBeInTheDocument()
    // The caller is in that one project only, so it is chosen for them: nothing is left to pick.
    expect(screen.getByTestId('wb-ws-project')).toHaveValue('p1')
    expect(screen.queryByTestId('wb-ws-no-project')).toBeNull()
  })

  it('the save dialog says the projects did not load, and why it cannot save, with a retry', async () => {
    useProjectsStore.setState({ projects: [], status: 'error', error: 'The server is restarting.', activeProjectId: null })
    projectsAnswering('fail', 'fail', 'ok')
    store()
    // No project, so no schema to list: a query runs over one project's.
    const user = await renderWorkbench(false, null)
    await screen.findByTestId('wb-ws-projects-error')
    fillEditor('SELECT Int_acm.title FROM Int_acm')
    await user.click(screen.getByTestId('wb-ws-save'))
    const dialog = await screen.findByTestId('wb-ws-save-dialog')
    const failed = await within(dialog).findByTestId('wb-ws-save-projects-error')
    expect(failed).toHaveTextContent('The projects could not be loaded')
    await user.type(within(dialog).getByTestId('wb-ws-name'), 'Monthly papers')
    expect(within(dialog).getByTestId('wb-ws-save-reason')).toHaveTextContent('The projects could not be loaded — retry above.')
    expect(within(dialog).getByTestId('wb-ws-save-confirm')).toBeDisabled()

    await user.click(within(failed).getByRole('button', { name: /retry/ }))
    await waitFor(() => expect(within(dialog).queryByTestId('wb-ws-save-projects-error')).toBeNull())
    await user.selectOptions(within(dialog).getByTestId('wb-ws-project-select'), 'p1')
    expect(within(dialog).getByTestId('wb-ws-save-confirm')).toBeEnabled()
  })
})

describe('nothing typed is discarded without a question (R2)', () => {
  it('opening a worksheet over unsaved tabs asks first; cancelling keeps them', async () => {
    store([worksheet()])
    const user = await renderWorkbench()
    fillEditor('SELECT Int_acm.* FROM Int_acm -- my draft')
    await user.click(await screen.findByTestId('wb-ws-item'))

    const confirm = await screen.findByTestId('wb-ws-discard')
    expect(confirm).toHaveTextContent('unsaved tab')
    await user.click(within(confirm).getByTestId('wb-ws-discard-cancel'))
    expect(editorText()).toBe('SELECT Int_acm.* FROM Int_acm -- my draft')

    await user.click(screen.getByTestId('wb-ws-item'))
    await user.click(within(await screen.findByTestId('wb-ws-discard')).getByTestId('wb-ws-discard-confirm'))
    await waitFor(() => expect(editorText()).toBe('SELECT Int_acm.title FROM Int_acm'))
  })

  it('clicking the worksheet already open, with unsaved edits, does nothing — there is nothing to open (C2)', async () => {
    const s = store([worksheet()])
    saveWorksheet(openedWorksheet(worksheet()), TEST_OWNER)
    // Even with a newer version listed: its conflict is the next save's to offer, not this click's.
    s.savedElsewhere('w1', 'SELECT Int_acm.title FROM Int_acm -- theirs')
    server.use(http.get('/api/projects/p1/worksheets/w1', () => HttpResponse.json(worksheet()), { once: true }))
    const user = await renderWorkbench()
    const item = await screen.findByTestId('wb-ws-item')
    expect(item).toHaveAttribute('aria-current', 'true')
    expect(item).toHaveTextContent('v2')
    fillEditor('SELECT Int_acm.* FROM Int_acm -- my edit')
    await waitFor(() => expect(state()).toBe('changed'))

    await user.click(item)
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByTestId('wb-ws-discard')).toBeNull()
    expect(editorText()).toBe('SELECT Int_acm.* FROM Int_acm -- my edit')
    expect(screen.getByTestId('wb-ws-status')).toHaveTextContent('Unsaved changes since v1')
  })

  it('deleting asks with its consequences, sends the version, and leaves the tabs open unsaved', async () => {
    const s = store([worksheet({ version: 3 })])
    saveWorksheet(openedWorksheet(worksheet({ version: 3 })), TEST_OWNER)
    const user = await renderWorkbench()
    await user.click(screen.getByTestId('wb-ws-delete'))
    const confirm = await screen.findByTestId('wb-ws-delete-confirm')
    expect(confirm).toHaveTextContent('Data products created from it keep their definition')
    await user.click(within(confirm).getByTestId('wb-ws-delete-confirm-confirm'))

    await waitFor(() => expect(state()).toBe('scratch'))
    expect(s.sent.at(-1)).toMatchObject({ method: 'DELETE', ifMatch: '"3"' })
    expect(editorText()).toBe('SELECT Int_acm.title FROM Int_acm')
  })
})

describe('the binding is checked against the server on arrival', () => {
  it('a worksheet deleted elsewhere is unbound, said so, and its tabs kept', async () => {
    store([])
    saveWorksheet(openedWorksheet(worksheet()), TEST_OWNER)
    await renderWorkbench()
    expect(await screen.findByTestId('wb-toast')).toHaveTextContent('no longer exists')
    await waitFor(() => expect(state()).toBe('scratch'))
    expect(editorText()).toBe('SELECT Int_acm.title FROM Int_acm')
    await waitFor(() => expect(JSON.parse(localStorage.getItem(KEPT) ?? "{}").binding ?? null).toBeNull())
  })

  it('opening from the list the worksheet on screen loads the newer version the list shows', async () => {
    const s = store([worksheet()])
    saveWorksheet(openedWorksheet(worksheet()), TEST_OWNER)
    s.savedElsewhere('w1', 'SELECT Int_acm.title FROM Int_acm -- newer')
    // The arrival check read v1; the list, read after, shows v2.
    server.use(http.get('/api/projects/p1/worksheets/w1', () => HttpResponse.json(worksheet()), { once: true }))
    const user = await renderWorkbench()
    const item = await screen.findByTestId('wb-ws-item')
    expect(item).toHaveTextContent('v2')
    expect(editorText()).toBe('SELECT Int_acm.title FROM Int_acm')
    expect(screen.getByTestId('wb-ws-status')).toHaveTextContent('Saved · v1')

    await user.click(item)
    await waitFor(() => expect(editorText()).toBe('SELECT Int_acm.title FROM Int_acm -- newer'))
    expect(screen.getByTestId('wb-ws-status')).toHaveTextContent('Saved · v2')
    expect(screen.queryByTestId('wb-ws-discard')).toBeNull()
  })

  it('a newer version saved elsewhere loads when there is nothing unsaved here', async () => {
    const s = store([worksheet()])
    saveWorksheet(openedWorksheet(worksheet()), TEST_OWNER)
    s.savedElsewhere('w1', 'SELECT Int_acm.title FROM Int_acm -- newer')
    await renderWorkbench()
    await waitFor(() => expect(editorText()).toBe('SELECT Int_acm.title FROM Int_acm -- newer'))
    expect(screen.getByTestId('wb-ws-status')).toHaveTextContent('Saved · v2')
  })
})

describe('sharing a saved worksheet', () => {
  it('Share copies a link to the saved worksheet on this tab; once the tab is edited, a link to its query', async () => {
    store([worksheet()])
    saveWorksheet(openedWorksheet(worksheet()), TEST_OWNER)
    const user = await renderWorkbench()
    await waitFor(() => expect(screen.getByTestId('wb-ws-status')).toHaveTextContent('Saved · v1'))
    const writeText = vi.fn((_text: string) => Promise.resolve())
    stubClipboard(writeText)
    expect(screen.getByTestId('wb-share')).toHaveAttribute('title', 'Copy a link to this saved worksheet, open on this tab')
    await user.click(screen.getByTestId('wb-share'))
    const saved = new URL(writeText.mock.calls[0][0])
    expect(`${saved.pathname}${saved.search}`).toBe(worksheetPath('p1', 'w1', 't1'))

    fillEditor('SELECT Int_acm.title FROM Int_acm LIMIT 5')
    await waitFor(() => expect(screen.getByTestId('wb-share'))
      .toHaveAttribute('title', 'Copy a link to this query: its edits are not saved, so the worksheet would not show them'))
    await user.click(screen.getByTestId('wb-share'))
    const query = new URL(writeText.mock.calls[1][0])
    expect(query.searchParams.get('q')).not.toBeNull()
    expect(query.searchParams.get('worksheet')).toBeNull()
  })
})

describe('save as product from a saved worksheet: the run on screen, and where it came from (S10, W-B10)', () => {
  it('publishes what produced the result, says the editor changed, and records the worksheet and tab', async () => {
    store([worksheet()])
    saveWorksheet(openedWorksheet(worksheet()), TEST_OWNER)
    const created: Array<Record<string, unknown>> = []
    server.use(http.post('/api/projects/p1/products', async ({ request }) => {
      created.push((await request.json()) as Record<string, unknown>)
      return HttpResponse.json({ id: 'prod-1', name: 'acm_titles', accessMode: 'MATERIALIZED' }, { status: 201 })
    }))
    const user = await renderWorkbench()
    await user.click(screen.getByTestId('oql-run'))
    await screen.findByTestId('oql-results')
    fillEditor('SELECT Int_acm.* FROM Int_acm')

    await user.click(screen.getByTestId('oql-save-product'))
    const dialog = await screen.findByTestId('save-product-dialog')
    expect(within(dialog).getByTestId('product-definition')).toHaveTextContent('SELECT Int_acm.title FROM Int_acm')
    expect(within(dialog).getByTestId('product-divergence')).toHaveTextContent('Saving publishes what produced this result (just now)')
    expect(within(dialog).getByTestId('product-origin-note')).toHaveTextContent('came from worksheet “Monthly papers”, tab “Papers”')
    await user.type(within(dialog).getByLabelText('NAME'), 'acm_titles')
    await user.click(within(dialog).getByRole('button', { name: 'save only' }))
    await screen.findByTestId('product-saved-note')

    expect(created[0]).toMatchObject({
      name: 'acm_titles', oql: 'SELECT Int_acm.title FROM Int_acm', originWorksheetId: 'w1', originTabId: 't1',
    })
  })

  it('a saved tab edited and run since records the worksheet only — its saved text is another query', async () => {
    store([worksheet()])
    saveWorksheet(openedWorksheet(worksheet()), TEST_OWNER)
    const created: Array<Record<string, unknown>> = []
    server.use(http.post('/api/projects/p1/products', async ({ request }) => {
      created.push((await request.json()) as Record<string, unknown>)
      return HttpResponse.json({ id: 'prod-1', name: 'acm_all', accessMode: 'MATERIALIZED' }, { status: 201 })
    }))
    const user = await renderWorkbench()
    fillEditor('SELECT Int_acm.* FROM Int_acm')
    await waitFor(() => expect(state()).toBe('changed'))
    await user.click(screen.getByTestId('oql-run'))
    await screen.findByTestId('oql-results')

    await user.click(screen.getByTestId('oql-save-product'))
    const dialog = await screen.findByTestId('save-product-dialog')
    expect(within(dialog).getByTestId('product-definition')).toHaveTextContent('SELECT Int_acm.* FROM Int_acm')
    expect(within(dialog).getByTestId('product-origin-note'))
      .toHaveTextContent('saved there with a different query than the one this product publishes')
    await user.type(within(dialog).getByLabelText('NAME'), 'acm_all')
    await user.click(within(dialog).getByRole('button', { name: 'save only' }))
    await screen.findByTestId('product-saved-note')

    expect(created[0]).toMatchObject({ oql: 'SELECT Int_acm.* FROM Int_acm', originWorksheetId: 'w1' })
    expect(created[0]).not.toHaveProperty('originTabId')
  })

  it('an origin deleted elsewhere since does not stop the product: it is made without it, and the note says so', async () => {
    store([worksheet()])
    saveWorksheet(openedWorksheet(worksheet()), TEST_OWNER)
    const created: Array<Record<string, unknown>> = []
    server.use(http.post('/api/projects/p1/products', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>
      created.push(body)
      if (body.originWorksheetId) {
        return HttpResponse.json({ title: 'Invalid request', status: 400, errorCode: 'ORIGIN_NOT_SAVED',
          detail: "The worksheet named as this product's origin is not a saved worksheet of this project." }, { status: 400 })
      }
      return HttpResponse.json({ id: 'prod-3', name: 'acm_titles', accessMode: 'MATERIALIZED' }, { status: 201 })
    }))
    const user = await renderWorkbench()
    await user.click(screen.getByTestId('oql-run'))
    await screen.findByTestId('oql-results')
    await user.click(screen.getByTestId('oql-save-product'))
    const dialog = await screen.findByTestId('save-product-dialog')
    await user.type(within(dialog).getByLabelText('NAME'), 'acm_titles')
    await user.click(within(dialog).getByRole('button', { name: 'save only' }))

    await screen.findByTestId('product-saved-note')
    expect(created).toHaveLength(2)
    expect(created[0]).toMatchObject({ originWorksheetId: 'w1', originTabId: 't1' })
    expect(created[1]).not.toHaveProperty('originWorksheetId')
    expect(created[1]).toMatchObject({ name: 'acm_titles', oql: 'SELECT Int_acm.title FROM Int_acm' })
    expect(screen.getByTestId('product-origin-dropped')).toHaveTextContent('does not record where it came from: “Monthly papers” was deleted')
  })

  it('any other refusal is shown in the dialog, and nothing is retried', async () => {
    store([worksheet()])
    saveWorksheet(openedWorksheet(worksheet()), TEST_OWNER)
    const created: Array<Record<string, unknown>> = []
    server.use(http.post('/api/projects/p1/products', async ({ request }) => {
      created.push((await request.json()) as Record<string, unknown>)
      return HttpResponse.json({ title: 'Invalid request', status: 400, detail: 'Invalid OQL: no class Int_x' }, { status: 400 })
    }))
    const user = await renderWorkbench()
    await user.click(screen.getByTestId('oql-run'))
    await screen.findByTestId('oql-results')
    await user.click(screen.getByTestId('oql-save-product'))
    const dialog = await screen.findByTestId('save-product-dialog')
    await user.type(within(dialog).getByLabelText('NAME'), 'acm_titles')
    await user.click(within(dialog).getByRole('button', { name: 'save only' }))
    expect(await within(dialog).findByText(/Invalid OQL: no class Int_x/)).toBeInTheDocument()
    expect(created).toHaveLength(1)
  })

  it('"Run the current text first" closes the dialog and runs the editor, saving nothing', async () => {
    store([worksheet()])
    saveWorksheet(openedWorksheet(worksheet()), TEST_OWNER)
    const user = await renderWorkbench()
    await user.click(screen.getByTestId('oql-run'))
    await screen.findByTestId('oql-results')
    fillEditor('SELECT Int_acm.* FROM Int_acm')
    await user.click(screen.getByTestId('oql-save-product'))
    await user.click(within(await screen.findByTestId('save-product-dialog')).getByTestId('product-run-current'))

    expect(screen.queryByTestId('save-product-dialog')).toBeNull()
    await waitFor(() => expect(lastEngine?.calls.filter((c) => c.operation === 'run-oql').map((c) => c.parameters.oql))
      .toEqual(['SELECT Int_acm.title FROM Int_acm', 'SELECT Int_acm.* FROM Int_acm']))
  })

  it('an unsaved worksheet records no origin, and the dialog says how to link them', async () => {
    store([])
    const created: Array<Record<string, unknown>> = []
    server.use(http.post('/api/projects/p1/products', async ({ request }) => {
      created.push((await request.json()) as Record<string, unknown>)
      return HttpResponse.json({ id: 'prod-2', name: 'n', accessMode: 'MATERIALIZED' }, { status: 201 })
    }))
    const user = await renderWorkbench()
    fillEditor('SELECT Int_acm.title FROM Int_acm')
    await user.click(screen.getByTestId('oql-run'))
    await screen.findByTestId('oql-results')
    await user.click(screen.getByTestId('oql-save-product'))
    const dialog = await screen.findByTestId('save-product-dialog')
    expect(within(dialog).getByTestId('product-origin-note')).toHaveTextContent('Save the worksheet first to link them')
    expect(within(dialog).queryByTestId('product-divergence')).toBeNull()
    await user.type(within(dialog).getByLabelText('NAME'), 'n')
    await user.click(within(dialog).getByRole('button', { name: 'save only' }))
    await screen.findByTestId('product-saved-note')
    expect(created[0]).not.toHaveProperty('originWorksheetId')
  })
})

/** The job events stream: the test says what it sends, as the server's stream would. */
class FakeEventSource {
  static last: FakeEventSource | null = null
  onerror: (() => void) | null = null
  private listeners: Array<(event: MessageEvent) => void> = []
  constructor(readonly url: string) { FakeEventSource.last = this }
  addEventListener(_type: string, listener: (event: MessageEvent) => void) { this.listeners.push(listener) }
  close() {}
  /** The job moves on: the stream says so, and the jobs list answers the same from then on. */
  send(job: Job) {
    listedJob = job
    for (const l of this.listeners) l(new MessageEvent('job', { data: JSON.stringify(job) }))
  }
}

let listedJob: Job

function buildJob(over: Partial<Job> = {}): Job {
  return {
    id: 'job-build', projectId: 'p1', jobType: 'product:materialize', status: 'RUNNING',
    parameters: { productId: 'prod-1' }, progressStage: 'executing query', progressPercent: null, result: null,
    errorCode: null, errorMessage: null, createdBy: 'u1', createdAt: '2026-12-09T10:00:00Z',
    startedAt: '2026-12-09T10:00:00Z', finishedAt: null, ...over,
  }
}

/**
 * The products side of a save: every create and build start, in order. `refuseOrigin` answers a
 * create naming an origin with ORIGIN_NOT_SAVED; `build` answers the build start.
 */
function productRoutes({ refuseOrigin = false, build = () => HttpResponse.json({ jobId: 'job-build' }, { status: 202 }) }: {
  refuseOrigin?: boolean
  build?: () => Response | Promise<Response>
} = {}) {
  const calls: string[] = []
  let next = 1
  server.use(
    http.post('/api/projects/p1/products', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>
      if (refuseOrigin && body.originWorksheetId) {
        calls.push('create (origin refused)')
        return HttpResponse.json({ title: 'Invalid request', status: 400, errorCode: 'ORIGIN_NOT_SAVED',
          detail: "The worksheet named as this product's origin is not a saved worksheet of this project." }, { status: 400 })
      }
      const id = `prod-${next++}`
      calls.push(`create ${id}`)
      return HttpResponse.json({ id, name: body.name, accessMode: body.accessMode }, { status: 201 })
    }),
    http.post('/api/projects/p1/products/:id/materialize', ({ params }) => {
      calls.push(`build ${params.id}`)
      return build()
    }),
    // The list answers the job as the stream last left it: a list still saying RUNNING after the
    // stream ended would start following the job again once the test is over.
    http.get('/api/jobs', () => HttpResponse.json([listedJob])),
  )
  return calls
}

async function saveFromWorkbench(button: string) {
  const user = await renderWorkbench()
  if (!editorText()) fillEditor('SELECT Int_acm.title FROM Int_acm')
  await user.click(screen.getByTestId('oql-run'))
  await screen.findByTestId('oql-results')
  await user.click(screen.getByTestId('oql-save-product'))
  const dialog = await screen.findByTestId('save-product-dialog')
  await user.type(within(dialog).getByLabelText('NAME'), 'acm_titles')
  await user.click(within(dialog).getByRole('button', { name: button }))
  return { user, dialog }
}

describe('save and build: the product is saved, then its first build starts', () => {
  beforeEach(() => {
    FakeEventSource.last = null
    listedJob = buildJob()
    vi.stubGlobal('EventSource', FakeEventSource)
  })
  afterEach(() => {
    // Unmount first: emptying the store under a mounted dialog shows its build as running again,
    // and the card it mounts would open a stream once the stub is gone.
    cleanup()
    vi.unstubAllGlobals()
    useJobsStore.setState({ jobs: {}, dismissed: {} })
  })

  it('creates the product, then starts its build, shows its stages, and the rows when it ends', async () => {
    store([])
    const calls = productRoutes()
    const { dialog } = await saveFromWorkbench('save and build')

    const note = await within(dialog).findByTestId('product-saved-note')
    expect(note).toHaveAttribute('role', 'status')
    expect(note).toHaveTextContent('Saved. Building its first snapshot… You can close this dialog: the build keeps running')
    expect(await within(dialog).findByText('executing query')).toBeInTheDocument()
    expect(calls).toEqual(['create prod-1', 'build prod-1'])
    expect(within(dialog).queryByRole('button', { name: /save/ })).toBeNull()
    expect(within(dialog).queryByRole('button', { name: /cancel/i })).toBeNull()
    expect(within(dialog).getByRole('button', { name: 'close' })).toBeVisible()

    await waitFor(() => expect(FakeEventSource.last).not.toBeNull())
    FakeEventSource.last!.send(buildJob({ status: 'SUCCEEDED', progressStage: 'done', result: { rowCount: '1234' }, finishedAt: '2026-12-09T10:01:00Z' }))
    await waitFor(() => expect(note).toHaveTextContent('Built: 1,234 rows. JDBC, Iceberg and agents can read it now.'))
    expect(within(dialog).getByRole('link', { name: /open data products/ })).toHaveAttribute('href', '/products?product=prod-1')
  })

  it('a build that fails says the product is saved, why, and where to build it again', async () => {
    store([])
    productRoutes()
    const { dialog } = await saveFromWorkbench('save and build')
    const note = await within(dialog).findByTestId('product-saved-note')

    await waitFor(() => expect(FakeEventSource.last).not.toBeNull())
    FakeEventSource.last!.send(buildJob({ status: 'FAILED', errorMessage: 'The source acm could not be read', finishedAt: '2026-12-09T10:01:00Z' }))
    await waitFor(() => expect(note).toHaveTextContent(
      'The product is saved, but its first build failed: The source acm could not be read. Fix the cause, then build it again from its page.'))
  })

  it('a build refused at the start (402) keeps the product saved and says why', async () => {
    store([])
    const calls = productRoutes({ build: () => HttpResponse.json({
      title: 'License limit exceeded', status: 402, errorCode: 'LICENSE_LIMIT_EXCEEDED',
      detail: "license limit 'maxStorageBytes' exceeded", limit: 'maxStorageBytes', currentUsage: 12 * 1024 ** 3, maxAllowed: 10 * 1024 ** 3,
    }, { status: 402 }) })
    const { dialog } = await saveFromWorkbench('save and build')

    const note = await within(dialog).findByTestId('product-saved-note')
    expect(note).toHaveTextContent(/^The product is saved as DRAFT, but its build could not start: This would bring your organization’s storage to about/)
    expect(note).toHaveTextContent(/Build it from its page once the cause is fixed\.$/)
    expect(calls).toEqual(['create prod-1', 'build prod-1'])
    expect(within(dialog).getByRole('link', { name: /open data products/ })).toHaveAttribute('href', '/products?product=prod-1')
  })

  it('an origin deleted elsewhere: the product is made without it, and the build starts on that product', async () => {
    store([worksheet()])
    saveWorksheet(openedWorksheet(worksheet()), TEST_OWNER)
    const calls = productRoutes({ refuseOrigin: true })
    const { dialog } = await saveFromWorkbench('save and build')

    await within(dialog).findByTestId('product-saved-note')
    expect(calls).toEqual(['create (origin refused)', 'create prod-1', 'build prod-1'])
    expect(within(dialog).getByTestId('product-origin-dropped')).toHaveTextContent('does not record where it came from')
  })

  it('confirms the save while the build start is still on its way, and offers no cancel', async () => {
    store([])
    let answerBuild!: () => void
    const buildAnswered = new Promise<void>((resolve) => { answerBuild = resolve })
    productRoutes({ build: async () => {
      await buildAnswered
      return HttpResponse.json({ jobId: 'job-build' }, { status: 202 })
    } })
    const { dialog } = await saveFromWorkbench('save and build')

    const note = await within(dialog).findByTestId('product-saved-note')
    expect(note).toHaveTextContent('Saved. Starting its first build…')
    expect(within(dialog).getByText(/data product created/)).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: /cancel|save/ })).toBeNull()

    answerBuild()
    await waitFor(() => expect(note).toHaveTextContent('Saved. Building its first snapshot…'))
  })

  it('moves focus to the confirmation, a status region, when a build start is refused', async () => {
    store([])
    productRoutes({ build: () => HttpResponse.json({
      title: 'License limit exceeded', status: 402, errorCode: 'LICENSE_LIMIT_EXCEEDED',
      detail: "license limit 'maxStorageBytes' exceeded", limit: 'maxStorageBytes', currentUsage: 12 * 1024 ** 3, maxAllowed: 10 * 1024 ** 3,
    }, { status: 402 }) })
    const { dialog } = await saveFromWorkbench('save and build')

    const note = await within(dialog).findByTestId('product-saved-note')
    await waitFor(() => expect(note).toHaveTextContent(/its build could not start/))
    expect(note).toHaveAttribute('role', 'status')
    expect(note).toHaveFocus()
  })

  it('"save only" starts no build: the product is a DRAFT the note says to build from its page', async () => {
    store([])
    const calls = productRoutes()
    const { dialog } = await saveFromWorkbench('save only')

    const note = await within(dialog).findByTestId('product-saved-note')
    expect(note).toHaveTextContent(
      'Saved as DRAFT with no rows yet. Build it from its page to create its first snapshot — until then JDBC, Iceberg and agents cannot read it.')
    expect(note).toHaveAttribute('role', 'status')
    expect(note).toHaveFocus()
    expect(calls).toEqual(['create prod-1'])
  })

  it('a VIRTUAL product has one "save" and never builds', async () => {
    store([])
    const calls = productRoutes()
    const user = await renderWorkbench()
    fillEditor('SELECT Int_acm.title FROM Int_acm')
    await user.click(screen.getByTestId('oql-run'))
    await screen.findByTestId('oql-results')
    await user.click(screen.getByTestId('oql-save-product'))
    const dialog = await screen.findByTestId('save-product-dialog')
    await user.type(within(dialog).getByLabelText('NAME'), 'acm_live')
    await user.click(within(dialog).getByTestId('product-access-mode-virtual'))
    expect(within(dialog).queryByRole('button', { name: /save and build|save only/ })).toBeNull()
    await user.click(within(dialog).getByRole('button', { name: 'save' }))

    expect(await within(dialog).findByTestId('product-saved-note')).toHaveTextContent('Readable now')
    expect(calls).toEqual(['create prod-1'])
  })
})

describe('arriving from a data product (W-B10, §4.3 S10)', () => {
  it('"From worksheet X" opens that worksheet on its tab, and the link is consumed', async () => {
    store([worksheet({ tabs: [
      { id: 't1', title: 'Papers', lang: 'oql', oql: 'SELECT Int_acm.title FROM Int_acm', sql: '' },
      { id: 't2', title: 'Counts', lang: 'oql', oql: 'SELECT COUNT(*) AS n FROM Int_acm', sql: '' },
    ] })])
    window.history.replaceState(null, '', worksheetPath('p1', 'w1', 't2'))
    await renderWorkbench()
    await waitFor(() => expect(editorText()).toBe('SELECT COUNT(*) AS n FROM Int_acm'))
    expect(screen.getByTestId('wb-ws-title')).toHaveTextContent('Monthly papers')
    expect(window.location.search).toBe('')
  })

  it('"Open in workbench" opens the definition in a new tab named after the product', async () => {
    store([])
    window.history.replaceState(null, '', workbenchQueryPath('SELECT Int_acm.title FROM Int_acm', 'acm_titles', 3))
    await renderWorkbench()
    expect(within(screen.getByRole('tablist', { name: 'Worksheet tabs' })).getByRole('tab', { selected: true }))
      .toHaveTextContent('acm_titles')
    expect(editorText()).toBe('SELECT Int_acm.title FROM Int_acm')
    expect(window.location.search).toBe('')
  })
})
