import { afterEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import { server } from '@/test/server'
import { operatorFailure, operatorOk, queryEngine } from '@/test/handlers'
import { useAuthStore } from '@/stores/authStore'
import { buildShareUrl } from '@/lib/workbenchStorage'
import type { Me, QueryCatalog, QueryRunResult } from '@/services/types'
import { checkOqlOk, editorView, fillEditor, mountWorkbench } from '@/test/workbench'
import { stubClipboard } from '@/test/clipboard'

/**
 * History and share links (audit §4.3 S9, the client half; J5-F7, J5-F17, J5-F18): history is kept
 * per user and tenant under the frozen `aran:` prefix, with the legacy browser-wide list migrated
 * once; an entry says how its run ended, its rows, timings and schema version; a share link
 * carries `q`, `lang` and `v`, is consumed with `history.replaceState`, and warns when `v` is not
 * the ACTIVE version; "copied" appears only once the clipboard resolved.
 */

const CATALOG = {
  empty: false, schemaVersionId: 'v3', versionNumber: 3,
  classes: [{
    iri: 'http://ex.org/Int_acm', name: 'Int_acm', intView: 'int_Int_acm', rowCount: 40, enforcedConstraintCount: 0,
    sources: [{ datasetId: 'ds-acm', wrapperSql: '', intView: 'int_Int_acm', rowCount: 40,
      columns: [{ global: 'http://ex.org/title', globalName: 'title', source: 'title' }] }],
  }],
  joinProperties: [], objectProperties: [],
} as unknown as QueryCatalog

const RESULT: QueryRunResult = {
  headers: ['http://ex.org/title'], headerNames: ['title'], rows: [['a']],
  rowCount: 1000, offset: 0, pageSize: 1000, hasMore: true, truncated: true, elapsedMs: 35,
  planning: { productions: 9, budget: 5000, elapsedMillis: 12, degradation: 'NONE', tripped: null, productionsByRule: {} },
}

function engine() {
  server.use(queryEngine({
    catalog: () => operatorOk({ catalog: JSON.stringify(CATALOG) }),
    'check-oql': checkOqlOk,
    'run-oql': (p) => p.oql.includes('Nope')
      ? operatorFailure('INVALID_OQL', 'Unknown class: Nope')
      : operatorOk({ result: JSON.stringify(RESULT), sql: 'SELECT 1' }),
  }).handler)
}

afterEach(() => {
  window.history.replaceState(null, '', '/')
})

describe('history (S9)', () => {
  it('keeps each run under the user and tenant — its tier, rows, timings and version; a failure too', async () => {
    useAuthStore.setState({ me: { userId: 'u-ana' } as Me, activeTenantId: 't-1' })
    engine()
    const user = await mountWorkbench()
    fillEditor('SELECT Int_acm.title FROM Int_acm')
    await user.click(screen.getByTestId('oql-run'))
    await screen.findByTestId('oql-results')
    fillEditor('SELECT Nope.x FROM Nope')
    await user.click(screen.getByTestId('oql-run'))
    await screen.findByTestId('oql-error')

    const stored = JSON.parse(localStorage.getItem('aran:wb:history:t-1:u-ana') ?? '[]') as Array<Record<string, unknown>>
    expect(stored.map((e) => [e.query, e.status])).toEqual([
      ['SELECT Nope.x FROM Nope', 'error'], ['SELECT Int_acm.title FROM Int_acm', 'ok'],
    ])
    expect(localStorage.getItem('aran:wb:history')).toBeNull()

    await user.click(screen.getByTestId('wb-side-tab-history'))
    const entries = within(screen.getByTestId('wb-history')).getAllByTestId('wb-history-entry')
    expect(entries[0]).toHaveAttribute('data-status', 'error')
    expect(entries[0]).toHaveTextContent('failed · Unknown name')
    expect(entries[1]).toHaveAttribute('data-status', 'ok')
    expect(entries[1]).toHaveTextContent('1,000+ rows · planned 12 ms · ran 35 ms · v3')
    expect(within(entries[1]).getByText('OQL')).toBeInTheDocument()
  })

  it('the blank tab\'s Recent list marks a failed run as failed, as History does (B8)', async () => {
    useAuthStore.setState({ me: { userId: 'u-ana' } as Me, activeTenantId: 't-1' })
    engine()
    const user = await mountWorkbench()
    fillEditor('SELECT Int_acm.title FROM Int_acm')
    await user.click(screen.getByTestId('oql-run'))
    await screen.findByTestId('oql-results')
    fillEditor('SELECT Nope.x FROM Nope')
    await user.click(screen.getByTestId('oql-run'))
    await screen.findByTestId('oql-error')

    await user.click(screen.getByTestId('wb-tab-new'))
    const recent = within(await screen.findByTestId('wb-start')).getAllByTestId('wb-start-recent')
    expect(recent.map((r) => [r.getAttribute('data-status'), r.querySelector('code')?.textContent])).toEqual([
      ['error', 'SELECT Nope.x FROM Nope'], ['ok', 'SELECT Int_acm.title FROM Int_acm'],
    ])
    expect(recent[0]).toHaveTextContent('failed · Unknown name')
    expect(recent[1]).not.toHaveTextContent('failed')
  })

  it('with the user or tenant not known yet, keeps nothing and leaves the legacy list for its owner (B5)', async () => {
    const legacy = JSON.stringify([{ query: 'SELECT Int_acm.title FROM Int_acm', ts: Date.now(), label: 'SELECT Int_acm.title FROM Int_acm' }])
    localStorage.setItem('aran:qhist', legacy)
    engine()
    const user = await mountWorkbench()
    fillEditor('SELECT Int_acm.title FROM Int_acm')
    await user.click(screen.getByTestId('oql-run'))
    await screen.findByTestId('oql-results')
    await user.click(screen.getByTestId('wb-side-tab-history'))
    expect(within(screen.getByTestId('wb-history')).queryAllByTestId('wb-history-entry')).toHaveLength(0)
    expect(Object.keys(localStorage).filter((k) => k.startsWith('aran:wb:history'))).toEqual([])
    expect(localStorage.getItem('aran:qhist')).toBe(legacy)
  })

  it('takes the legacy browser-wide history once, under the user who opened it, and clears it', async () => {
    localStorage.setItem('aran:qhist', JSON.stringify([{ query: 'SELECT Int_acm.title FROM Int_acm', ts: Date.now(), label: 'SELECT Int_acm.title FROM Int_acm' }]))
    useAuthStore.setState({ me: { userId: 'u-ana' } as Me, activeTenantId: 't-1' })
    engine()
    const user = await mountWorkbench()
    await user.click(screen.getByTestId('wb-side-tab-history'))
    expect(within(screen.getByTestId('wb-history')).getAllByTestId('wb-history-entry')).toHaveLength(1)
    expect(localStorage.getItem('aran:qhist')).toBeNull()
    expect(localStorage.getItem('aran:wb:history:t-1:u-ana')).toContain('SELECT Int_acm.title')
  })
})

describe('share links (S9)', () => {
  it('Share writes q, lang and v, and says "copied" only once the clipboard resolved (J5-F17)', async () => {
    engine()
    const user = await mountWorkbench()
    fillEditor('SELECT Int_acm.title FROM Int_acm')
    let resolve!: () => void
    const writeText = vi.fn((_text: string) => new Promise<void>((r) => { resolve = r }))
    stubClipboard(writeText)
    await user.click(screen.getByTestId('wb-share'))
    expect(screen.getByTestId('wb-share')).not.toHaveTextContent('copied')
    const url = new URL(writeText.mock.calls[0][0])
    expect(url.searchParams.get('v')).toBe('3')
    expect(url.searchParams.get('q')).not.toBeNull()
    resolve()
    await waitFor(() => expect(screen.getByTestId('wb-share')).toHaveTextContent('copied'))
  })

  it('a link from another schema version opens in its tab, leaves the address, and warns', async () => {
    engine()
    window.history.replaceState(null, '', buildShareUrl('SELECT Int_acm.title FROM Int_acm', 'oql', 2))
    const user = await mountWorkbench()
    await waitFor(() => expect(editorView().state.doc.toString()).toBe('SELECT Int_acm.title FROM Int_acm'))
    expect(window.location.search).toBe('')
    const warn = await screen.findByTestId('wb-shared-version')
    expect(warn).toHaveTextContent('written against schema v2; v3 is active now')
    await user.click(within(warn).getByRole('button', { name: 'OK' }))
    expect(screen.queryByTestId('wb-shared-version')).toBeNull()
  })

  it('a link from the active version opens without a warning', async () => {
    engine()
    window.history.replaceState(null, '', buildShareUrl('SELECT Int_acm.title FROM Int_acm', 'oql', 3))
    await mountWorkbench()
    await waitFor(() => expect(editorView().state.doc.toString()).toBe('SELECT Int_acm.title FROM Int_acm'))
    expect(screen.queryByTestId('wb-shared-version')).toBeNull()
  })
})
