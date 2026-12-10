import { afterEach, describe, expect, it, vi } from 'vitest'
import { useEffect } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { MemoryRouter, Route, Routes, useNavigate, type NavigateFunction } from 'react-router-dom'
import { server } from '@/test/server'
import { topBarProbes } from '@/test/handlers'
import { withQueryClient } from '@/test/withQueryClient'
import { stubViewport } from '@/test/viewport'
import { AppLayout } from './AppLayout'
import { useAuthStore } from '@/stores/authStore'
import { useNavigationStore } from '@/stores/navigationStore'
import { createQueryClient } from '@/services/queryClient'
import { queryKeys } from '@/services/queryKeys'
import type { Me } from '@/services/types'
import { licenseFixture } from '@/test/license'

/**
 * The shell fits the window (D1; audit J8-F15, J7-F22, J6-F23): the labelled rail from 1280 px, an
 * icon rail from 768 px, and below it no rail — a menu button opens the navigation as a sheet.
 * jsdom has no layout, so each test says how wide the window is (`stubViewport`) and the shell's
 * mode is read off the DOM (`data-rail`), the accessible names and the focus.
 */

/** An active licence with nothing near its end: the shell's licence banner (UI Tier D7) stays away. */
const ACTIVE_LICENSE = licenseFixture({ tenantId: 't' })

function handlers() {
  return [
    ...topBarProbes(),
    http.get('/api/tenants/t/license', () => HttpResponse.json(ACTIVE_LICENSE)),
  ]
}

/** The router's `navigate`, for a navigation no control of the shell made — the browser's Back. */
const router: { navigate: NavigateFunction } = { navigate: () => {} }
function CaptureNavigate() {
  const navigate = useNavigate()
  useEffect(() => { router.navigate = navigate }, [navigate])
  return null
}

async function renderShell(path = '/dashboard') {
  useAuthStore.setState({
    me: { userId: 'u', displayName: 'Ada Lovelace', email: 'ada@example.com' } as Me,
    activeTenant: { tenantId: 't', name: 'Acme', slug: 'acme', role: 'OWNER' } as never,
  })
  // The shell reads the organization's licence for its banner (UI Tier D7), so it renders under a
  // query cache of its own.
  const client = createQueryClient()
  const rendered = render(withQueryClient(
    <MemoryRouter initialEntries={[path]}>
      <CaptureNavigate />
      <Routes>
        <Route path="/dashboard" element={<AppLayout><p>home body</p></AppLayout>} />
        <Route path="/datasets" element={<AppLayout><p>datasets body</p></AppLayout>} />
        <Route path="/tenants" element={<AppLayout><p>tenants body</p></AppLayout>} />
      </Routes>
    </MemoryRouter>,
    client,
  ))
  // The top bar probes the API and the identity provider on mount, and the banner reads the
  // licence; wait for all three, so no request outlives the test.
  await screen.findByRole('button', { name: 'System status: online' })
  await waitFor(() => expect(client.getQueryState(queryKeys.license('t'))?.status).toBe('success'))
  return rendered
}

afterEach(() => {
  vi.unstubAllGlobals()
  useNavigationStore.setState({ navDrawerOpen: false })
})

describe('the full rail (1280 px and up)', () => {
  it('is the labelled 224 px rail, with its group names', async () => {
    server.use(...handlers())
    stubViewport(1440)
    await renderShell()
    const rail = screen.getByTestId('nav-rail')
    expect(rail).toHaveAttribute('data-rail', 'full')
    const nav = within(rail).getByRole('navigation', { name: 'Workspace' })
    expect(within(nav).getByText('Connect')).toBeInTheDocument()
    expect(within(nav).getByText('Datasets')).not.toHaveClass('sr-only')
    expect(screen.queryByTestId('topbar-nav-toggle')).toBeNull()
  })

  it('is also what a window without matchMedia gets — the layout every screen was built at', async () => {
    server.use(...handlers())
    await renderShell()
    expect(screen.getByTestId('nav-rail')).toHaveAttribute('data-rail', 'full')
  })
})

describe('the icon rail (768–1279 px)', () => {
  it('keeps every link and its accessible name, and drops the visible words and group names', async () => {
    server.use(...handlers())
    stubViewport(1100)
    await renderShell()
    const rail = screen.getByTestId('nav-rail')
    expect(rail).toHaveAttribute('data-rail', 'icons')
    const nav = within(rail).getByRole('navigation', { name: 'Workspace' })
    const link = within(nav).getByRole('link', { name: 'Datasets' })
    expect(link).toHaveAttribute('href', '/datasets')
    // The words are there for a screen reader and a spec; the eye gets them as a tip (below).
    expect(link).not.toHaveAttribute('title')
    expect(within(link).getByText('Datasets')).toHaveClass('sr-only')
    expect(within(nav).queryByText('Connect')).toBeNull()
    expect(within(nav).getAllByRole('link')).toHaveLength(10)
  })

  it('shows a link\'s name beside it on hover and on keyboard focus, and Escape dismisses it', async () => {
    server.use(...handlers())
    stubViewport(1100)
    const user = userEvent.setup()
    await renderShell()
    const link = within(screen.getByTestId('nav-rail')).getByRole('link', { name: 'Datasets' })
    expect(screen.queryByTestId('fixed-tip')).toBeNull()

    await user.hover(link)
    expect(screen.getByTestId('fixed-tip')).toHaveTextContent('Datasets')
    // Presentation only: the link already has its name, so a screen reader must not hear it twice.
    expect(screen.getByTestId('fixed-tip')).toHaveAttribute('aria-hidden', 'true')
    await user.unhover(link)
    expect(screen.queryByTestId('fixed-tip')).toBeNull()

    // The keyboard: Tab onto it, and the name is there — a `title` never showed on focus.
    for (let i = 0; i < 20 && document.activeElement !== link; i++) await user.tab()
    expect(link).toHaveFocus()
    expect(await screen.findByTestId('fixed-tip')).toHaveTextContent('Datasets')
    await user.keyboard('{Escape}')
    expect(screen.queryByTestId('fixed-tip')).toBeNull()
    // Leaving it, and the next link\'s name replaces it.
    await user.tab()
    expect(await screen.findByTestId('fixed-tip')).toHaveTextContent('Alignments')
  })

  // WCAG 1.4.13 "hoverable" (Tier D review): the tip sat 8 px off the trigger and let the pointer
  // through, so moving onto it — what someone reading it under magnification does — closed it.
  it('stays open while the pointer moves from the link onto the tip, and closes when it leaves both', async () => {
    server.use(...handlers())
    stubViewport(1100)
    const user = userEvent.setup()
    await renderShell()
    const link = within(screen.getByTestId('nav-rail')).getByRole('link', { name: 'Datasets' })
    await user.hover(link)
    const tip = screen.getByTestId('fixed-tip')
    // Opened by the pointer, the tip takes the pointer: it can be hovered.
    expect(tip).not.toHaveClass('pointer-events-none')
    // A browser names where the pointer went (`relatedTarget`); user-event's moves do not, so the
    // moves are the browser's own events. The pixels are e2e/demo/d1-responsive.spec.ts's.
    fireEvent.mouseOut(link, { relatedTarget: tip })
    expect(screen.getByTestId('fixed-tip')).toHaveTextContent('Datasets')
    // Back onto the link and over again: still the same tip.
    fireEvent.mouseOut(tip, { relatedTarget: link })
    expect(screen.getByTestId('fixed-tip')).toHaveTextContent('Datasets')
    fireEvent.mouseOut(link, { relatedTarget: screen.getByTestId('fixed-tip') })
    expect(screen.getByTestId('fixed-tip')).toBeInTheDocument()
    // Off the tip onto the page: gone.
    fireEvent.mouseOut(screen.getByTestId('fixed-tip'), { relatedTarget: screen.getByText('home body') })
    expect(screen.queryByTestId('fixed-tip')).toBeNull()
  })

  it('a tip kept open by keyboard focus lets the pointer through, so it never swallows a click on the page', async () => {
    server.use(...handlers())
    stubViewport(1100)
    const user = userEvent.setup()
    await renderShell()
    const link = within(screen.getByTestId('nav-rail')).getByRole('link', { name: 'Datasets' })
    for (let i = 0; i < 20 && document.activeElement !== link; i++) await user.tab()
    expect(await screen.findByTestId('fixed-tip')).toHaveClass('pointer-events-none')
  })

  it('a click leaves no tip behind once the pointer has gone — the focus a press leaves is not the keyboard\'s', async () => {
    server.use(...handlers())
    stubViewport(1100)
    const user = userEvent.setup()
    await renderShell()
    const link = within(screen.getByTestId('nav-rail')).getByRole('link', { name: 'Datasets' })
    await user.click(link)
    expect(await screen.findByText('datasets body')).toBeVisible()
    await user.unhover(link)
    expect(screen.queryByTestId('fixed-tip')).toBeNull()
  })

  it('shows hover and focus tips for the guided tour and the account control too, and none in the labelled rail', async () => {
    server.use(...handlers())
    const viewport = stubViewport(1100)
    const user = userEvent.setup()
    await renderShell()
    await user.hover(screen.getByRole('button', { name: 'Account — Ada Lovelace' }))
    expect(screen.getByTestId('fixed-tip')).toHaveTextContent('Ada Lovelace')
    await user.unhover(screen.getByRole('button', { name: 'Account — Ada Lovelace' }))
    await user.hover(screen.getByTestId('nav-guided-tour'))
    expect(screen.getByTestId('fixed-tip')).toHaveTextContent('Guided tour')
    await user.unhover(screen.getByTestId('nav-guided-tour'))
    // A window that grows to the labelled rail has no tip to show, and none left over.
    await user.hover(within(screen.getByTestId('nav-rail')).getByRole('link', { name: 'Datasets' }))
    expect(screen.getByTestId('fixed-tip')).toBeInTheDocument()
    act(() => { viewport.resize(1440); window.dispatchEvent(new Event('resize')) })
    expect(screen.queryByTestId('fixed-tip')).toBeNull()
    await user.hover(within(screen.getByTestId('nav-rail')).getByRole('link', { name: 'Datasets' }))
    expect(screen.queryByTestId('fixed-tip')).toBeNull()
  })

  it('keeps the account panel: its trigger is named for the person, and it opens', async () => {
    server.use(...handlers())
    stubViewport(1100)
    const user = userEvent.setup()
    await renderShell()
    await user.click(screen.getByRole('button', { name: 'Account — Ada Lovelace' }))
    expect(await screen.findByTestId('nav-user-email')).toHaveTextContent('ada@example.com')
    expect(screen.getByTestId('nav-api-tokens')).toBeInTheDocument()
  })
})

describe('the navigation drawer (below 768 px)', () => {
  it('has no rail; the top bar has a menu button that says what it opens', async () => {
    server.use(...handlers())
    stubViewport(390)
    await renderShell()
    expect(screen.queryByTestId('nav-rail')).toBeNull()
    const button = screen.getByRole('button', { name: 'Open navigation' })
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(button).toHaveAttribute('aria-haspopup', 'dialog')
    expect(screen.queryByRole('dialog', { name: 'Navigation' })).toBeNull()
  })

  it('opens the same navigation as a dialog, with the labels, and Escape closes it with focus back on the button', async () => {
    server.use(...handlers())
    stubViewport(390)
    const user = userEvent.setup()
    await renderShell()
    const button = screen.getByRole('button', { name: 'Open navigation' })
    await user.click(button)
    const drawer = await screen.findByRole('dialog', { name: 'Navigation' })
    expect(button).toHaveAttribute('aria-expanded', 'true')
    const nav = within(drawer).getByRole('navigation', { name: 'Workspace' })
    expect(within(nav).getByText('Integrate')).toBeInTheDocument()
    expect(within(nav).getAllByRole('link')).toHaveLength(10)
    // The first control is in it, so the keyboard starts inside the sheet.
    expect(drawer.contains(document.activeElement)).toBe(true)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Navigation' })).toBeNull()
    expect(button).toHaveFocus()
  })

  it('a followed link closes the sheet and the page it opens is the one on screen', async () => {
    server.use(...handlers())
    stubViewport(390)
    const user = userEvent.setup()
    await renderShell()
    await user.click(screen.getByRole('button', { name: 'Open navigation' }))
    const drawer = await screen.findByRole('dialog', { name: 'Navigation' })
    await user.click(within(drawer).getByRole('link', { name: 'Datasets' }))
    expect(await screen.findByText('datasets body')).toBeVisible()
    expect(screen.queryByRole('dialog', { name: 'Navigation' })).toBeNull()
    // The page took focus (its heading), not the menu button the sheet was opened from.
    expect(screen.getByRole('heading', { level: 1, name: 'Datasets' })).toHaveFocus()
  })

  it('an action in the account panel that navigates closes the sheet too, never leaves it over the new page', async () => {
    server.use(...handlers())
    stubViewport(390)
    const user = userEvent.setup()
    await renderShell()
    await user.click(screen.getByRole('button', { name: 'Open navigation' }))
    const drawer = await screen.findByRole('dialog', { name: 'Navigation' })
    await user.click(within(drawer).getByRole('button', { name: 'Account — Ada Lovelace' }))
    await user.click(await screen.findByTestId('nav-organizations'))
    expect(await screen.findByText('tenants body')).toBeVisible()
    expect(screen.queryByRole('dialog', { name: 'Navigation' })).toBeNull()
  })

  it('has a visible Close control — a touch screen reader has no Escape and no backdrop to press — and focus goes back to the menu button', async () => {
    server.use(...handlers())
    stubViewport(390)
    const user = userEvent.setup()
    await renderShell()
    const button = screen.getByRole('button', { name: 'Open navigation' })
    await user.click(button)
    const drawer = await screen.findByRole('dialog', { name: 'Navigation' })
    const close = within(drawer).getByRole('button', { name: 'Close navigation' })
    // In the sheet only: the rail has nothing to close.
    expect(close).toHaveAttribute('data-testid', 'nav-drawer-close')
    await user.click(close)
    expect(screen.queryByRole('dialog', { name: 'Navigation' })).toBeNull()
    expect(button).toHaveFocus()
    expect(button).toHaveAttribute('aria-expanded', 'false')
  })

  it('is reachable with the keyboard alone: Tab from the brand link lands on Close', async () => {
    server.use(...handlers())
    stubViewport(390)
    const user = userEvent.setup()
    await renderShell()
    await user.click(screen.getByRole('button', { name: 'Open navigation' }))
    const drawer = await screen.findByRole('dialog', { name: 'Navigation' })
    expect(within(drawer).getByRole('link', { name: 'Aran — home' })).toHaveFocus()
    await user.tab()
    expect(within(drawer).getByRole('button', { name: 'Close navigation' })).toHaveFocus()
  })

  it('closes when the route changes by any other means — the browser\'s Back — and the page it returns to keeps focus', async () => {
    server.use(...handlers())
    stubViewport(390)
    const user = userEvent.setup()
    await renderShell()
    act(() => router.navigate('/datasets'))
    expect(await screen.findByText('datasets body')).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Open navigation' }))
    expect(await screen.findByRole('dialog', { name: 'Navigation' })).toBeInTheDocument()
    // Back: no control of the sheet is involved.
    act(() => router.navigate(-1))
    expect(await screen.findByText('home body')).toBeVisible()
    expect(screen.queryByRole('dialog', { name: 'Navigation' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Open navigation' })).toHaveAttribute('aria-expanded', 'false')
    // The new page's heading, not the menu button the sheet was opened from.
    expect(screen.getByRole('heading', { level: 1, name: 'Home' })).toHaveFocus()
  })

  it('stays open for a navigation that changes no path — opening it is not a route change', async () => {
    server.use(...handlers())
    stubViewport(390)
    const user = userEvent.setup()
    await renderShell()
    await user.click(screen.getByRole('button', { name: 'Open navigation' }))
    await screen.findByRole('dialog', { name: 'Navigation' })
    act(() => router.navigate('/dashboard?tab=x'))
    expect(screen.getByRole('dialog', { name: 'Navigation' })).toBeInTheDocument()
  })

  it('does not stay open when the window grows past 768 px — a rotated tablet has a rail again', async () => {
    server.use(...handlers())
    const viewport = stubViewport(600)
    const user = userEvent.setup()
    await renderShell()
    await user.click(screen.getByRole('button', { name: 'Open navigation' }))
    expect(await screen.findByRole('dialog', { name: 'Navigation' })).toBeInTheDocument()
    act(() => viewport.resize(1024))
    expect(screen.queryByRole('dialog', { name: 'Navigation' })).toBeNull()
    expect(screen.getByTestId('nav-rail')).toHaveAttribute('data-rail', 'icons')
    expect(useNavigationStore.getState().navDrawerOpen).toBe(false)
  })

  it('shrinks the top bar\'s words to what fits and keeps every control named', async () => {
    server.use(...handlers())
    stubViewport(390)
    await renderShell()
    // Visually the words are gone below 640 px (`max-sm:sr-only`); the names stay.
    expect(screen.getByRole('button', { name: /Jobs/ })).toBeInTheDocument()
    expect(screen.getByTestId('topbar-command-button')).toHaveTextContent('Search or go to…')
    expect(screen.getByRole('button', { name: /System status/ })).toBeInTheDocument()
  })
})
