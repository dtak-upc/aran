import { beforeEach, describe, expect, it } from 'vitest'
import { useState } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { http, HttpResponse } from 'msw'
import { OqlPlanView } from '@/views/OqlPlanView'
import { QueryProvider } from '@/components/QueryProvider'
import { createQueryClient, type ChannelLike } from '@/services/queryClient'
import { api } from '@/services/api'
import { server } from '@/test/server'
import { operatorOk, queryEngine } from '@/test/handlers'
import { signIn } from '@/test/owner'
import { useProjectsStore } from '@/stores/projectsStore'
import { checkOqlOk } from '@/test/workbench'
import type { QueryCatalog } from '@/services/types'

/**
 * UI audit J8-F18, the workbench half (UI Tier C7): "after a promote in another tab the workbench
 * offers the previous version's classes". The catalog is a cached query now, and a promote —
 * made in this tab or announced by another tab of this browser — invalidates it, so the open
 * workbench re-reads it and says the version moved, without waiting for a focus or a reload.
 */

const catalogAt = (versionNumber: number, className: string) => ({
  empty: false, schemaVersionId: `v${versionNumber}`, versionNumber,
  classes: [{
    iri: `http://ex.org/${className}`, name: className, intView: `int_${className}`, rowCount: 4, enforcedConstraintCount: 0,
    sources: [{
      datasetId: 'ds-acm', datasetName: 'acm.csv', wrapperSql: 'SELECT * FROM ${SNAPSHOT}', intView: `int_${className}`, rowCount: 4,
      columns: [{ global: 'http://ex.org/title', globalName: 'title', source: 'title', sqlType: 'VARCHAR' }],
    }],
  }],
  joinProperties: [], objectProperties: [],
}) as unknown as QueryCatalog

/** A BroadcastChannel stand-in that delivers what a test sends, as another tab would. */
class OtherTabs implements ChannelLike {
  onmessage: ((event: MessageEvent) => void) | null = null
  posted: unknown[] = []
  postMessage(message: unknown) { this.posted.push(message) }
  close() {}
  send(data: unknown) { this.onmessage?.({ data } as MessageEvent) }
}

let active: QueryCatalog
let catalogReads: number
let hold: Promise<void> | null

beforeEach(() => {
  signIn()
  // The catalog is one project's: the workbench reads the active project's.
  useProjectsStore.setState({ activeProjectId: 'p1' })
  active = catalogAt(3, 'Int_acm')
  catalogReads = 0
  hold = null
  server.use(queryEngine({
    catalog: async () => {
      catalogReads += 1
      if (hold) await hold
      return operatorOk({ catalog: JSON.stringify(active) })
    },
    'check-oql': checkOqlOk,
  }).handler)
})

function renderWorkbench(client = createQueryClient(), channel: ChannelLike | null = null) {
  return render(
    <QueryProvider client={client} channel={channel}>
      <MemoryRouter><OqlPlanView /></MemoryRouter>
    </QueryProvider>,
  )
}

describe('the workbench catalog over the query cache (J8-F18)', () => {
  it('a promote in another tab of this browser reaches the open workbench at once', async () => {
    const otherTabs = new OtherTabs()
    renderWorkbench(createQueryClient(), otherTabs)
    await waitFor(() => expect(screen.getByTestId('wb-schema-chip')).toHaveTextContent('schema v3 · active'))

    active = catalogAt(4, 'Int_papers')
    otherTabs.send({ keys: [['query-catalog'], ['schema-versions']] })

    await waitFor(() => expect(screen.getByTestId('wb-schema-chip')).toHaveTextContent('v4 is now active'))
    expect(await screen.findAllByText('Int_papers')).not.toHaveLength(0)
    expect(screen.queryByText('Int_acm')).not.toBeInTheDocument()
  })

  it('a promote made in this tab does the same, and tells the other tabs', async () => {
    const otherTabs = new OtherTabs()
    server.use(http.post('/api/graph/promote/v4', () => HttpResponse.json({ promoted: 'v4' })))
    renderWorkbench(createQueryClient(), otherTabs)
    await waitFor(() => expect(screen.getByTestId('wb-schema-chip')).toHaveTextContent('schema v3 · active'))

    active = catalogAt(4, 'Int_papers')
    await api.promoteDraft('v4')

    await waitFor(() => expect(screen.getByTestId('wb-schema-chip')).toHaveTextContent('v4 is now active'))
    expect(otherTabs.posted).toContainEqual({ keys: expect.arrayContaining([['query-catalog']]) })
  })

  it('after a promote made while it was closed, the workbench does not paint the invalidated catalog as current (review 2 of C7)', async () => {
    server.use(http.post('/api/graph/promote/v4', () => HttpResponse.json({ promoted: 'v4' })))
    // The app's provider stays mounted (it is the root's); only the workbench route comes and goes.
    let showWorkbench: (on: boolean) => void = () => {}
    function App() {
      const [on, setOn] = useState(true)
      showWorkbench = setOn
      return on ? <MemoryRouter><OqlPlanView /></MemoryRouter> : <p>elsewhere</p>
    }
    render(<QueryProvider client={createQueryClient()} channel={new OtherTabs()}><App /></QueryProvider>)
    await waitFor(() => expect(screen.getByTestId('wb-schema-chip')).toHaveTextContent('schema v3 · active'))
    act(() => showWorkbench(false))

    // The usual flow: promote elsewhere in the app, then open the workbench, within gcTime.
    let release: () => void = () => {}
    hold = new Promise<void>((r) => { release = r })
    active = catalogAt(4, 'Int_papers')
    await api.promoteDraft('v4')
    act(() => showWorkbench(true))

    // While the re-read is out, the cached v3 is known stale: neither offered nor called active.
    await waitFor(() => expect(screen.getByTestId('wb-schema-chip')).toHaveTextContent('re-reading after a schema change'))
    expect(screen.getByTestId('wb-schema-chip')).not.toHaveTextContent('v3')
    expect(screen.queryByText('Int_acm')).not.toBeInTheDocument()
    expect(screen.getByTestId('catalog-loading')).toBeInTheDocument()

    release()
    // The fresh answer is the first the page sees: v4 is simply active, not a warning about the
    // user's own promote.
    await waitFor(() => expect(screen.getByTestId('wb-schema-chip')).toHaveTextContent('schema v4 · active'))
    expect(screen.getByTestId('wb-schema-chip')).not.toHaveTextContent('is now active')
    expect(await screen.findAllByText('Int_papers')).not.toHaveLength(0)
  })

  it('a return to the workbench paints the schema it last read, without waiting on the engine', async () => {
    const client = createQueryClient()
    const first = renderWorkbench(client)
    await waitFor(() => expect(screen.getByTestId('wb-schema-chip')).toHaveTextContent('schema v3 · active'))
    first.unmount()

    // An engine that would not answer: the return visit must not need it.
    let release: () => void = () => {}
    hold = new Promise<void>((r) => { release = r })
    renderWorkbench(client)
    expect(screen.getByTestId('wb-schema-chip')).toHaveTextContent('schema v3 · active')
    expect(screen.queryByTestId('catalog-loading')).not.toBeInTheDocument()
    // Within CATALOG_STALE_MS it is not re-read at all — the catalog walks the whole schema, and
    // a promote reaches it through invalidation, not through a re-read on every visit.
    expect(catalogReads).toBe(1)
    release()
  })
})
