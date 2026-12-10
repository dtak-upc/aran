import { describe, expect, it } from 'vitest'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, RouterProvider, Routes, createMemoryRouter } from 'react-router-dom'
import { server } from '@/test/server'
import { topBarProbes } from '@/test/handlers'
import { AppLayout } from './AppLayout'
import { useAuthStore } from '@/stores/authStore'
import { trackRouteLoad, usePageObject, useNavigationStore } from '@/stores/navigationStore'
import type { Me } from '@/services/types'

/**
 * The workspace shell's navigation (UI audit J8-F10, J8-F16): a title per route, one heading per
 * page, a skip link past the rail, focus moved to the new page on navigation, crumbs that are
 * links and name the open object, and a bar while a page's code loads.
 */

function DatasetPage() {
  usePageObject('acm_papers.csv')
  return <p>dataset body</p>
}

function renderShell(path: string) {
  useAuthStore.setState({ me: { userId: 'u', displayName: 'Ada Lovelace', email: 'ada@example.com' } as Me })
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/dashboard" element={<AppLayout><p>home body</p></AppLayout>} />
        <Route path="/datasets" element={<AppLayout><p>datasets body</p></AppLayout>} />
        <Route path="/datasets/:id" element={<AppLayout><DatasetPage /></AppLayout>} />
        <Route path="/oql" element={<AppLayout><h1>Query workbench</h1><input aria-label="editor" /></AppLayout>} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('the shell', () => {
  it('titles the tab per route and gives the page one heading', async () => {
    server.use(...topBarProbes())
    renderShell('/dashboard')
    expect(document.title).toBe('Home · Aran')
    expect(screen.getByRole('heading', { level: 1, name: 'Home' })).toBeInTheDocument()
  })

  it('the first Tab stop skips the rail to the page', async () => {
    server.use(...topBarProbes())
    const user = userEvent.setup()
    renderShell('/dashboard')
    await user.tab()
    const skip = screen.getByRole('link', { name: 'Skip to main content' })
    expect(skip).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('heading', { level: 1, name: 'Home' })).toHaveFocus()
  })

  it('a rail link moves focus to the new page\'s heading and marks itself current', async () => {
    server.use(...topBarProbes())
    const user = userEvent.setup()
    renderShell('/dashboard')
    const rail = screen.getByRole('navigation', { name: 'Workspace' })
    await user.click(within(rail).getByRole('link', { name: 'Datasets' }))
    expect(await screen.findByText('datasets body')).toBeVisible()
    expect(screen.getByRole('heading', { level: 1, name: 'Datasets' })).toHaveFocus()
    expect(within(rail).getByRole('link', { name: 'Datasets' })).toHaveAttribute('aria-current', 'page')
    expect(within(rail).getByRole('link', { name: 'Home' })).not.toHaveAttribute('aria-current')
    expect(document.title).toBe('Datasets · Aran')
  })

  it('a page that draws its own heading keeps one, and focus goes to it', async () => {
    server.use(...topBarProbes())
    const user = userEvent.setup()
    renderShell('/dashboard')
    await user.click(within(screen.getByRole('navigation', { name: 'Workspace' })).getByRole('link', { name: 'Query workbench' }))
    expect(await screen.findAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(screen.getByRole('heading', { level: 1, name: 'Query workbench' })).toHaveFocus()
  })

  it('a page that arrives under an open dialog leaves focus in the dialog', async () => {
    // A route's code can finish loading after a dialog opened over the old page (the ⌘K palette
    // opened while the workbench loads). Moving focus to the new heading then would leave the
    // dialog open with focus outside it, where its Escape and typing no longer reach it.
    server.use(...topBarProbes())
    useAuthStore.setState({ me: { userId: 'u', displayName: 'Ada Lovelace', email: 'ada@example.com' } as Me })
    const router = createMemoryRouter([
      { path: '/dashboard', element: <AppLayout><p>home body</p></AppLayout> },
      { path: '/datasets', element: <AppLayout><p>datasets body</p></AppLayout> },
    ], { initialEntries: ['/dashboard'] })
    render(
      <>
        <RouterProvider router={router} />
        <div role="dialog" aria-modal="true" aria-label="Command palette">
          <input aria-label="Search Aran" />
        </div>
      </>,
    )
    const search = screen.getByRole('textbox', { name: 'Search Aran' })
    act(() => search.focus())
    await act(async () => { await router.navigate('/datasets') })
    expect(await screen.findByText('datasets body')).toBeVisible()
    expect(search).toHaveFocus()
  })

  it('an object page\'s crumbs link back to its list and name the object; the tab title too', async () => {
    server.use(...topBarProbes())
    renderShell('/datasets/0b6f3c7e-1111-2222-3333-444455556666')
    const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' })
    expect(within(crumbs).getByRole('link', { name: 'Datasets' })).toHaveAttribute('href', '/datasets')
    const current = within(crumbs).getByText('acm_papers.csv')
    expect(current).toHaveAttribute('aria-current', 'page')
    expect(crumbs).not.toHaveTextContent('0b6f3c7e')
    expect(document.title).toBe('acm_papers.csv · Datasets · Aran')
  })

  it('shows a loading bar while a page\'s code is in flight, and only then', async () => {
    server.use(...topBarProbes())
    renderShell('/dashboard')
    expect(screen.queryByRole('progressbar', { name: 'Loading the page' })).toBeNull()
    let release!: () => void
    act(() => { void trackRouteLoad(new Promise<void>((r) => { release = r })) })
    expect(await screen.findByRole('progressbar', { name: 'Loading the page' })).toBeInTheDocument()
    await act(async () => { release() })
    expect(screen.queryByRole('progressbar', { name: 'Loading the page' })).toBeNull()
    expect(useNavigationStore.getState().pendingLoads).toBe(0)
  })
})
