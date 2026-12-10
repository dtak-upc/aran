import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom'
import { server } from '@/test/server'
import { demoWorld, queryEngine } from '@/test/handlers'
import { CommandPalette } from './CommandPalette'
import { clearPaletteCache } from '@/lib/paletteSearch'
import { withQueryClient } from '@/test/withQueryClient'
import { renderAt } from '@/test/routing'
import { useProjectsStore } from '@/stores/projectsStore'
import { useTheme } from '@/lib/theme'
import { OqlPlanView } from '@/views/OqlPlanView'
import { DEMO_PROJECT_ID } from '@/services/demo/demoWorld'
import type { Worksheet } from '@/services/types'
import { MAX_TABS } from '@/lib/worksheetTabs'
import { workbenchQueryPath } from '@/lib/workbenchStorage'
import { editorText } from '@/test/workbench'

/**
 * The palette finds objects by name (UI audit J8-F17: "⌘K on a pill labelled 'Search or jump
 * to…' answers 'no matches' for IPaper or acm"), against the demo scenario served as MSW handlers.
 */

function renderPalette() {
  return renderAt('/dashboard', [['*', <CommandPalette open onClose={() => {}} />]])
}

beforeEach(() => {
  clearPaletteCache()
  useProjectsStore.setState({ projects: [], status: 'idle', activeProjectId: null } as never)
})

// The demo world answers every read the palette fans out; on a loaded machine that ran past 5 s
// (review 3 of C1), so these get the same headroom as the cases below.
describe('the command palette searches objects', { timeout: 20_000 }, () => {
  it('finds a dataset by part of its name and opens its page', async () => {
    server.use(demoWorld(), http.get('/api/projects/:id/worksheets', () => HttpResponse.json([])))
    const user = userEvent.setup()
    renderPalette()
    const input = screen.getByRole('combobox', { name: 'Search Aran' })
    await user.type(input, 'acm')
    const option = await screen.findByTestId('palette-dataset-acm_papers.csv', {}, { timeout: 5000 })
    expect(option).toHaveAttribute('role', 'option')
    expect(within(screen.getByRole('listbox')).getByRole('group', { name: 'Datasets' })).toContainElement(option)
    // The first option is active; Enter opens it.
    expect(input.getAttribute('aria-activedescendant')).toBe(option.id)
    await user.keyboard('{Enter}')
    expect(screen.getByTestId('address')).toHaveTextContent(/^\/datasets\/[^/?]+$/)
  })

  it('finds an integrated class and opens its page, as every other object kind does (review 3 of C1)', async () => {
    server.use(demoWorld(), http.get('/api/projects/:id/worksheets', () => HttpResponse.json([])))
    // Integrated classes are a project's: the active project's are searched.
    useProjectsStore.setState({ activeProjectId: DEMO_PROJECT_ID })
    const user = userEvent.setup()
    renderPalette()
    await user.type(screen.getByRole('combobox', { name: 'Search Aran' }), 'IPaper')
    await user.click(await screen.findByTestId('palette-class-IPaper', {}, { timeout: 5000 }))
    expect(screen.getByTestId('address')).toHaveTextContent(/^\/classes\/IPaper$/)
  })

  it('a page still comes first for its own name (ui1: "workbench" + Enter goes to /oql)', async () => {
    server.use(demoWorld(), http.get('/api/projects/:id/worksheets', () => HttpResponse.json([])))
    const user = userEvent.setup()
    renderPalette()
    await user.type(screen.getByRole('combobox', { name: 'Search Aran' }), 'workbench')
    await user.keyboard('{Enter}')
    expect(screen.getByTestId('address')).toHaveTextContent('/oql')
  })

  it('"promote" offers the Compile · Promote stage of Alignments, where a schema is promoted', async () => {
    server.use(demoWorld(), http.get('/api/projects/:id/worksheets', () => HttpResponse.json([])))
    const user = userEvent.setup()
    renderPalette()
    await user.type(screen.getByRole('combobox', { name: 'Search Aran' }), 'promote')
    await user.click(await screen.findByTestId('palette-action-compile-promote'))
    expect(screen.getByTestId('address')).toHaveTextContent('/alignments?stage=compile')
  })

  it('offers to follow the system theme again once a theme was chosen, and only then', async () => {
    server.use(demoWorld(), http.get('/api/projects/:id/worksheets', () => HttpResponse.json([])))
    useTheme.getState().setPreference('system')
    const user = userEvent.setup()
    const first = renderPalette()
    await user.type(screen.getByRole('combobox', { name: 'Search Aran' }), 'theme')
    expect(screen.queryByTestId('palette-action-theme-system')).toBeNull()
    first.unmount()

    useTheme.getState().setPreference('dark')
    renderPalette()
    await user.type(screen.getByRole('combobox', { name: 'Search Aran' }), 'system theme')
    await user.click(screen.getByTestId('palette-action-theme-system'))
    expect(useTheme.getState().explicit).toBe(false)
    expect(localStorage.getItem('aran.ui.theme')).toBeNull()
  })

  it('a reload that failed over a stale project list names what went unsearched (review 2 of C4)', async () => {
    // The store kept the list it had (status 'error'), and the palette's own reload fails again.
    useProjectsStore.setState({ projects: [{ id: DEMO_PROJECT_ID, name: 'Demo' }], status: 'error', error: 'Service Unavailable', activeProjectId: DEMO_PROJECT_ID } as never)
    server.use(
      http.get('/api/projects', () => HttpResponse.json({ title: 'Service Unavailable' }, { status: 503 })),
      demoWorld(),
    )
    const user = userEvent.setup()
    renderPalette()
    await user.type(screen.getByRole('combobox', { name: 'Search Aran' }), 'zzz-nothing')
    expect(await screen.findByTestId('command-palette-unsearched', {}, { timeout: 5000 }))
      .toHaveTextContent('Not searched: projects; repositories and datasets; data products; saved worksheets.')
  })

  it('a kind with more matches than it lists says how many, and to keep typing (review 2 of C4)', async () => {
    server.use(
      http.get('/api/projects', () => HttpResponse.json([{ id: 'p1', name: 'Research' }])),
      http.get('/api/repositories', () => HttpResponse.json([{ id: 'r1', projectId: 'p1', name: 'uploads', type: 'FILE_SYSTEM' }])),
      http.get('/api/datasets', () => HttpResponse.json(Array.from({ length: 12 }, (_, i) => (
        { id: `d${i}`, repositoryId: 'r1', name: `papers_${i}.csv`, bootstrapStatus: 'READY' })))),
      http.get('/api/projects/p1/products', () => HttpResponse.json([])),
      http.get('/api/projects/p1/worksheets', () => HttpResponse.json([])),
      queryEngine({ catalog: () => HttpResponse.json({ title: 'down' }, { status: 503 }) }).handler,
    )
    const user = userEvent.setup()
    renderPalette()
    await user.type(screen.getByRole('combobox', { name: 'Search Aran' }), 'papers')
    const datasets = await screen.findByRole('group', { name: 'Datasets' }, { timeout: 5000 })
    expect(within(datasets).getAllByRole('option')).toHaveLength(5)
    expect(within(datasets).getByTestId('palette-dataset-more')).toHaveTextContent('5 of 12 shown — keep typing to narrow them.')
    expect(screen.getByTestId('command-palette-status')).toHaveTextContent('12 objects found by name; 5 shown — keep typing to narrow them.')
  })

  it('names what it could not search instead of answering "no matches" about it — the active project\'s classes', async () => {
    // A person with no project has no class to search; one whose project's catalog could not be
    // read has classes that went unsearched.
    useProjectsStore.setState({ activeProjectId: 'p1' })
    server.use(
      http.get('/api/projects', () => HttpResponse.json([{ id: 'p1', name: 'Research' }])),
      http.get('/api/projects/p1/products', () => HttpResponse.json([])),
      http.get('/api/projects/p1/worksheets', () => HttpResponse.json([])),
      http.get('/api/repositories', () => HttpResponse.json([])),
      http.get('/api/datasets', () => HttpResponse.json([])),
      queryEngine({ catalog: () => HttpResponse.json({ title: 'down' }, { status: 503 }) }).handler,
    )
    const user = userEvent.setup()
    renderPalette()
    await user.type(screen.getByRole('combobox', { name: 'Search Aran' }), 'IPaper')
    expect(await screen.findByTestId('command-palette-unsearched', {}, { timeout: 5000 })).toHaveTextContent('Not searched: the integrated classes.')
    expect(screen.getByTestId('command-palette-status')).toHaveTextContent('No matches in what could be searched.')
  })
})

/**
 * A pick made while the workbench is already open (C4 review): the palette changes only the query
 * string, the workbench stays mounted, and it used to read `?q=` / `?worksheet=` on mount alone —
 * the pick opened nothing while the palette closed as if it had worked. Rendered here over a real
 * BrowserRouter, so `window.location` is the address the workbench consumes. A class picked here
 * opens its page (review 3 of C1); a `?q=` link followed in-app — a class's "Query in workbench",
 * a product's "Open in workbench" — is what still reaches a mounted workbench with a query.
 */
// Each test mounts the whole workbench (CodeMirror included); the full parallel suite on a shared
// machine ran two of them past the default 5 s (the gate of C5), so they get the headroom the load needs.
describe('the palette over the open workbench', { timeout: 20_000 }, () => {
  function WorkbenchWithPalette() {
    const [open, setOpen] = useState(false)
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>open palette</button>
        <Link to={workbenchQueryPath('SELECT IPaper.* FROM IPaper', 'Rows of IPaper')}>query IPaper</Link>
        <CommandPalette open={open} onClose={() => setOpen(false)} />
        <OqlPlanView />
      </>
    )
  }

  async function renderAtWorkbench() {
    window.history.replaceState(null, '', '/oql')
    render(withQueryClient(
      <BrowserRouter>
        <Routes>
          <Route path="/oql" element={<WorkbenchWithPalette />} />
          <Route path="/classes/:name" element={<p data-testid="class-route" />} />
        </Routes>
      </BrowserRouter>,
    ))
    await screen.findByTestId('oql-editor', {}, { timeout: 5000 })
    return userEvent.setup()
  }

  const followQueryLink = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('link', { name: 'query IPaper' }))

  const tabs = () => within(screen.getByRole('tablist', { name: 'Worksheet tabs' })).getAllByRole('tab')
  const selectedTab = () => within(screen.getByRole('tablist', { name: 'Worksheet tabs' })).getByRole('tab', { selected: true })

  async function pick(user: ReturnType<typeof userEvent.setup>, query: string, testId: string) {
    await user.click(screen.getByRole('button', { name: 'open palette' }))
    await user.type(screen.getByRole('combobox', { name: 'Search Aran' }), query)
    await user.click(await screen.findByTestId(testId, {}, { timeout: 5000 }))
  }

  afterEach(() => {
    window.history.replaceState(null, '', '/')
  })

  it('an integrated class picked here opens its page, not a tab (review 3 of C1)', async () => {
    server.use(demoWorld())
    useProjectsStore.setState({ activeProjectId: DEMO_PROJECT_ID })
    const user = await renderAtWorkbench()
    await pick(user, 'IPaper', 'palette-class-IPaper')
    expect(await screen.findByTestId('class-route')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/classes/IPaper')
  })

  it('a query link followed in-app opens a tab on its rows, and the link is consumed', async () => {
    server.use(demoWorld())
    const user = await renderAtWorkbench()
    const before = tabs().length
    await followQueryLink(user)
    await waitFor(() => expect(selectedTab()).toHaveTextContent('Rows of IPaper'))
    expect(tabs()).toHaveLength(before + 1)
    await waitFor(() => expect(editorText()).toBe('SELECT IPaper.* FROM IPaper'))
    // Consumed, as a mount consumes a link: a reload must not open it again.
    expect(window.location.search).toBe('')

    // The same query again selects the tab that holds it rather than opening a second one.
    await user.click(screen.getAllByRole('tab')[0])
    await followQueryLink(user)
    await waitFor(() => expect(selectedTab()).toHaveTextContent('Rows of IPaper'))
    expect(tabs()).toHaveLength(before + 1)
  })

  it('a full worksheet says the query did not open — never a silent nothing — and consumes the link', async () => {
    server.use(demoWorld())
    const user = await renderAtWorkbench()
    const add = screen.getByTestId('wb-tab-new')
    while (tabs().length < MAX_TABS) fireEvent.click(add)
    await followQueryLink(user)
    expect(await screen.findByTestId('wb-toast')).toHaveTextContent(`A worksheet holds at most ${MAX_TABS} tabs, so “Rows of IPaper” did not open.`)
    expect(tabs()).toHaveLength(MAX_TABS)
    expect(window.location.search).toBe('')
  })

  it('a saved worksheet opens on the workbench it was picked from', async () => {
    const ws: Worksheet = {
      id: 'w1', projectId: DEMO_PROJECT_ID, title: 'Monthly papers', ownerId: 'u1', ownerName: 'Ada', ownedByCaller: true,
      version: 1, createdAt: '2026-09-30T10:00:00Z', updatedAt: '2026-09-30T10:00:00Z',
      tabs: [{ id: 't1', title: 'Counts', lang: 'oql', oql: 'SELECT COUNT(*) AS n FROM IPaper', sql: '' }],
    }
    const { tabs: _tabs, ...summary } = ws
    server.use(
      http.get(`/api/projects/${DEMO_PROJECT_ID}/worksheets`, () => HttpResponse.json([summary])),
      http.get(`/api/projects/${DEMO_PROJECT_ID}/worksheets/w1`, () => HttpResponse.json(ws)),
      demoWorld(),
    )
    const user = await renderAtWorkbench()
    await pick(user, 'Monthly', 'palette-worksheet-Monthly papers')
    await waitFor(() => expect(editorText()).toBe('SELECT COUNT(*) AS n FROM IPaper'))
    expect(selectedTab()).toHaveTextContent('Counts')
    expect(window.location.search).toBe('')
  })
})
