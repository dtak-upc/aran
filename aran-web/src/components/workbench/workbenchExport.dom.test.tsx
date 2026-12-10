import { afterEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { server } from '@/test/server'
import { operatorOk, queryEngine } from '@/test/handlers'
import { checkOqlOk, fillEditor, mountWorkbench } from '@/test/workbench'
import { deferred, slowBody } from '@/test/async'
import type { QueryCatalog, QueryRunResult } from '@/services/types'
import type { FileWritable, SaveTarget } from '@/lib/transfer'

/**
 * Exporting every row from the workbench (UI Tier D5, audit J8-F21): the wait on the server's query
 * is visible and can be stopped (the query itself cannot be, D7), the bytes show as they arrive
 * against the file's announced size, the finished notice keeps the words the e2e contract reads
 * ("Downloaded N rows as CSV."), and where the browser has a save picker the file can be streamed
 * straight to disk instead of held in the tab.
 */

const CATALOG = {
  empty: false, schemaVersionId: 'v3', versionNumber: 3,
  classes: [{
    iri: 'http://ex.org/Int_acm', name: 'Int_acm', intView: 'int_Int_acm', rowCount: 40, enforcedConstraintCount: 0,
    sources: [{
      datasetId: 'ds-acm', datasetName: 'acm.csv', wrapperSql: 'SELECT * FROM ${SNAPSHOT}', intView: 'int_Int_acm', rowCount: 40,
      access: 'MATERIALIZED', columns: [{ global: 'http://ex.org/title', globalName: 'title', source: 'title', sqlType: 'VARCHAR' }],
    }],
  }],
  joinProperties: [],
  objectProperties: [],
} as unknown as QueryCatalog

const RESULT: QueryRunResult = {
  headers: ['http://ex.org/title'], headerNames: ['title'],
  rows: [['Federated Query Processing']] as QueryRunResult['rows'],
  // More rows than the page: the "to a file…" items are offered only then.
  rowCount: 1, truncated: true, hasMore: true, elapsedMs: 4,
  logicalPlan: 'LogicalProject', optimizedPlan: 'EnumerableProject',
  planShape: { kind: 'PROJECT', detail: 'title', inputs: [] },
  scans: [], planning: { productions: 7, budget: 5000, elapsedMillis: 3, degradation: 'NONE', tripped: null, productionsByRule: {} },
}

function engine(result: QueryRunResult = RESULT) {
  server.use(queryEngine({
    catalog: () => operatorOk({ catalog: JSON.stringify(CATALOG) }),
    'run-oql': () => operatorOk({ result: JSON.stringify(result), sql: 'SELECT 1' }),
    'check-oql': checkOqlOk,
  }).handler)
}

async function renderWorkbench() {
  const user = await mountWorkbench()
  fillEditor('SELECT Int_acm.title FROM Int_acm')
  await user.click(screen.getByTestId('oql-run'))
  await screen.findByTestId('oql-results')
  return user
}

afterEach(() => {
  vi.unstubAllGlobals()
  // A spy keeps its calls into the next test unless it is restored: "never made into an object URL" below.
  vi.restoreAllMocks()
})

describe('exporting every row (D5)', { timeout: 20_000 }, () => {
  it('shows the wait on the server, ends only the wait when stopped, and says so without calling it a failure', async () => {
    engine()
    const serverBusy = deferred()
    server.use(http.post('/api/query/export', async () => {
      await serverBusy.promise
      return new HttpResponse('title\n', { headers: { 'X-Aran-Row-Count': '1', 'Content-Type': 'text/csv' } })
    }))
    const user = await renderWorkbench()

    await user.click(screen.getByTestId('oql-export'))
    await user.click(screen.getByTestId('oql-export-all'))

    const bar = await screen.findByTestId('oql-export-progress')
    expect(bar).toHaveAttribute('data-phase', 'preparing')
    expect(screen.getByRole('progressbar', { name: 'Exporting every row as CSV' })).toBeInTheDocument()
    expect(bar).toHaveTextContent('runs the whole query first')
    expect(screen.getByTestId('oql-export')).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Stop waiting' }))

    const notice = await screen.findByTestId('oql-export-notice')
    expect(notice).toHaveTextContent(/Stopped waiting for the export/)
    expect(notice).toHaveTextContent(/may still be running on the server/)
    expect(notice).toHaveAttribute('role', 'status')
    expect(notice).not.toHaveClass('is-error')
    expect(screen.queryByTestId('oql-export-progress')).toBeNull()
    expect(screen.getByTestId('oql-export')).toBeEnabled()
    serverBusy.resolve()
  })

  it('shows the bytes against the announced size while the file arrives, then the notice the e2e contract reads', async () => {
    engine()
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:export')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    HTMLAnchorElement.prototype.click = vi.fn()
    const held = deferred()
    server.use(http.post('/api/query/export', () => new HttpResponse(slowBody('ti', 'tle\n', held.promise), {
      headers: { 'X-Aran-Row-Count': '1', 'Content-Type': 'text/csv', 'Content-Length': '6' },
    })))
    const user = await renderWorkbench()

    await user.click(screen.getByTestId('oql-export'))
    await user.click(screen.getByTestId('oql-export-all'))

    await waitFor(() => expect(screen.getByTestId('oql-export-progress')).toHaveAttribute('data-phase', 'receiving'))
    await waitFor(() => expect(screen.getByTestId('oql-export-progress-text')).toHaveTextContent('2 B of 6 B (33%)'))
    expect(screen.getByTestId('oql-export-progress-text')).toHaveTextContent('1 row')
    expect(screen.getByRole('button', { name: 'Stop download' })).toBeInTheDocument()

    held.resolve()

    expect(await screen.findByTestId('oql-export-notice')).toHaveTextContent('Downloaded 1 row as CSV.')
    expect(screen.queryByTestId('oql-export-progress')).toBeNull()
  })

  it('offers no "to a file" items where the browser has no save picker', async () => {
    engine()
    const user = await renderWorkbench()
    await user.click(screen.getByTestId('oql-export'))
    expect(screen.getByTestId('oql-export-all')).toBeInTheDocument()
    expect(screen.queryByTestId('oql-export-file-csv')).toBeNull()
    expect(screen.queryByTestId('oql-export-file-parquet')).toBeNull()
  })

  it('offers no "to a file" items when every row is already on screen', async () => {
    engine({ ...RESULT, truncated: false, hasMore: false })
    vi.stubGlobal('showSaveFilePicker', vi.fn())
    const user = await renderWorkbench()
    await user.click(screen.getByTestId('oql-export'))
    expect(screen.getByTestId('oql-export-all-parquet')).toBeInTheDocument()
    expect(screen.queryByTestId('oql-export-file-csv')).toBeNull()
    expect(screen.queryByTestId('oql-export-file-parquet')).toBeNull()
  })

  // Tier D review: J8-F21 is closed only for the "to a file…" items. The default "Every row" export
  // (the browser's own download) still holds the whole file until its last byte, and the menu now
  // says which is which instead of letting the progress bar imply streaming to disk.
  it('says in the menu how each export lands: downloads when complete, or streams to a file (Chromium)', async () => {
    engine()
    vi.stubGlobal('showSaveFilePicker', vi.fn())
    const user = await renderWorkbench()
    await user.click(screen.getByTestId('oql-export'))

    expect(screen.getByTestId('oql-export-all')).toHaveTextContent('Every row (CSV)downloads when complete')
    expect(screen.getByTestId('oql-export-all-parquet')).toHaveTextContent('column types kept; downloads when complete')
    expect(screen.getByTestId('oql-export-file-csv')).toHaveTextContent('streams to a file as it arrives (Chromium) — for a large result')
    expect(screen.getByTestId('oql-export-file-parquet')).toHaveTextContent('streams to a file as it arrives (Chromium)')
    // Without a LIMIT there is no limit hint to read.
    expect(screen.queryByTestId('oql-export-limit')).toBeNull()
  })

  it('streams into the file the person picked and names it in the notice — nothing is made into an object URL', async () => {
    engine()
    const written: string[] = []
    let closed = false
    const dec = new TextDecoder()
    const writable: FileWritable = {
      write: async (d) => { written.push(dec.decode(d)) },
      close: async () => { closed = true },
      abort: async () => {},
    }
    const picked: SaveTarget = { name: 'orders.csv', createWritable: async () => writable }
    const showSaveFilePicker = vi.fn(async () => picked)
    vi.stubGlobal('showSaveFilePicker', showSaveFilePicker)
    const createObjectURL = vi.spyOn(URL, 'createObjectURL')
    server.use(http.post('/api/query/export', () => new HttpResponse('title\n', {
      headers: { 'X-Aran-Row-Count': '1', 'Content-Type': 'text/csv', 'Content-Length': '6' },
    })))
    const user = await renderWorkbench()

    await user.click(screen.getByTestId('oql-export'))
    await user.click(screen.getByTestId('oql-export-file-csv'))

    expect(await screen.findByTestId('oql-export-notice')).toHaveTextContent('Saved 1 row as CSV to orders.csv.')
    expect(showSaveFilePicker).toHaveBeenCalledWith(expect.objectContaining({ suggestedName: 'aran-export.csv' }))
    expect(written.join('')).toBe('title\n')
    expect(closed).toBe(true)
    expect(createObjectURL).not.toHaveBeenCalled()
  })

  it('a picker the person closes is a choice: no request, no notice, the menu stays usable', async () => {
    engine()
    vi.stubGlobal('showSaveFilePicker', vi.fn(async () => { throw Object.assign(new Error('The user aborted a request.'), { name: 'AbortError' }) }))
    let asked = 0
    server.use(http.post('/api/query/export', () => { asked += 1; return new HttpResponse('x') }))
    const user = await renderWorkbench()

    await user.click(screen.getByTestId('oql-export'))
    await user.click(screen.getByTestId('oql-export-file-csv'))

    await waitFor(() => expect(screen.getByTestId('oql-export')).toBeEnabled())
    expect(asked).toBe(0)
    expect(screen.queryByTestId('oql-export-notice')).toBeNull()
    expect(within(screen.getByTestId('oql-results')).queryByRole('alert')).toBeNull()
  })

  it('a refused export reports the refusal and writes nothing to the chosen file', async () => {
    engine()
    const createWritable = vi.fn()
    vi.stubGlobal('showSaveFilePicker', vi.fn(async () => ({ name: 'o.csv', createWritable })))
    server.use(http.post('/api/query/export', () => HttpResponse.json(
      { title: 'Query failed', detail: 'Unknown class: Nope', status: 422, errorCode: 'INVALID_OQL' }, { status: 422 })))
    const user = await renderWorkbench()

    await user.click(screen.getByTestId('oql-export'))
    await user.click(screen.getByTestId('oql-export-file-csv'))

    const notice = await screen.findByTestId('oql-export-notice')
    expect(notice).toHaveTextContent('Export failed: Unknown class: Nope.')
    // The picker created the file before the server refused: it is said to be there (Tier D review).
    expect(notice).toHaveTextContent('The browser created o.csv when you picked it, so it is left there empty or partial — delete it yourself.')
    expect(notice).toHaveAttribute('role', 'alert')
    expect(createWritable).not.toHaveBeenCalled()
  })

  // Tier D review: "a stopped or failed export leaves the file you picked as it was" was false — the
  // picker creates (or empties) the file as soon as it resolves. Stop says what is left, before and after.
  it('stopping an export into a picked file says the file is left behind, and never that nothing was saved', async () => {
    engine()
    vi.stubGlobal('showSaveFilePicker', vi.fn(async () => ({
      name: 'orders.csv',
      createWritable: async () => ({ write: async () => {}, close: async () => {}, abort: async () => {} }),
    })))
    const held = deferred()
    server.use(http.post('/api/query/export', () => new HttpResponse(slowBody('ti', 'tle\n', held.promise), {
      headers: { 'X-Aran-Row-Count': '1', 'Content-Type': 'text/csv', 'Content-Length': '6' },
    })))
    const user = await renderWorkbench()

    await user.click(screen.getByTestId('oql-export'))
    await user.click(screen.getByTestId('oql-export-file-csv'))
    const stop = await screen.findByRole('button', { name: 'Stop download' })
    expect(stop).toHaveAttribute('title', 'Stops this download. The browser created orders.csv when you picked it, so it is left there empty or partial — delete it yourself.')
    await user.click(stop)

    const notice = await screen.findByTestId('oql-export-notice')
    expect(notice).toHaveTextContent('Download stopped. The browser created orders.csv when you picked it, so it is left there empty or partial — delete it yourself.')
    expect(notice).not.toHaveTextContent(/nothing was saved/i)
    expect(notice).toHaveAttribute('role', 'status')
    held.resolve()
  })
})
