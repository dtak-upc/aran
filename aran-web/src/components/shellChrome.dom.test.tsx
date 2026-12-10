import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { MemoryRouter } from 'react-router-dom'
import { server } from '@/test/server'
import { operatorOk, queryEngine, topBarProbes } from '@/test/handlers'
import { TerminalTopBar } from './TerminalTopBar'
import { IconRail } from './IconRail'
import { useAuthStore } from '@/stores/authStore'
import { useTheme } from '@/lib/theme'
import type { Me } from '@/services/types'
import { withQueryClient } from '@/test/withQueryClient'

/**
 * The shell's overlays on the shared primitives (UI audit J8-F10: "popovers ignore Escape; the
 * palette leaks focus"). The diagnostics and account panels were hand-rolled — a full-screen
 * click-catcher, no Escape, focus never moved in or back — and the palette let Tab walk out into
 * the page behind it.
 */

describe('the top bar', () => {
  it('the diagnostics panel opens with focus inside and Escape closes it with focus back on the status', async () => {
    server.use(...topBarProbes())
    const user = userEvent.setup()
    render(withQueryClient(<MemoryRouter><TerminalTopBar /></MemoryRouter>))
    const status = await screen.findByRole('button', { name: /^System status: (online|checking…)$/ })
    await user.click(status)
    const panel = screen.getByRole('dialog', { name: 'System diagnostics' })
    expect(within(panel).getByRole('button', { name: 'Probe the services again' })).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'System diagnostics' })).toBeNull()
    expect(status).toHaveFocus()
  })

  it('the palette keeps Tab inside it, and closing it returns focus to the pill', async () => {
    // It reads the objects it searches when it opens: an empty tenant, nothing promoted.
    server.use(...topBarProbes(), http.get('/api/projects', () => HttpResponse.json([])),
      http.get('/api/repositories', () => HttpResponse.json([])), http.get('/api/datasets', () => HttpResponse.json([])),
      queryEngine({ catalog: () => operatorOk({}) }).handler)
    const user = userEvent.setup()
    render(withQueryClient(<MemoryRouter><TerminalTopBar /></MemoryRouter>))
    const pill = screen.getByTestId('topbar-command-button')
    await user.click(pill)
    const palette = screen.getByRole('dialog', { name: 'Command palette' })
    const input = within(palette).getByRole('combobox', { name: 'Search Aran' })
    expect(input).toHaveFocus()
    // The only Tab stop in the palette is its input: Tab must not leave for the page behind.
    await user.tab()
    expect(input).toHaveFocus()
    // Arrow keys move the active option, named to assistive tech through aria-activedescendant.
    await user.keyboard('{ArrowDown}')
    const active = input.getAttribute('aria-activedescendant')
    expect(active && document.getElementById(active)).toHaveAttribute('aria-selected', 'true')
    // Wait for the search to settle before closing, so nothing lands after the test.
    await within(palette).findByText(/Type to search/)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).toBeNull()
    expect(pill).toHaveFocus()
  })
})

describe('the rail', () => {
  it('the account panel closes on Escape with focus back on its trigger, and the theme is Light, Dark or System', async () => {
    useTheme.getState().setPreference('system')
    useAuthStore.setState({ me: { userId: 'u', displayName: 'Ada Lovelace', email: 'ada@example.com' } as Me })
    const user = userEvent.setup()
    render(<MemoryRouter><IconRail /></MemoryRouter>)
    const trigger = screen.getByTestId('nav-user-menu')
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog')
    await user.click(trigger)
    const panel = screen.getByRole('dialog', { name: 'Account' })
    expect(within(panel).getByTestId('nav-user-email')).toHaveTextContent('ada@example.com')

    // A radio group, so "follow the system" is a choice that can be made again after a switch
    // (C4 review: the switch could leave the OS but never return to it).
    const theme = within(panel).getByRole('group', { name: 'THEME' })
    expect(within(theme).getByRole('radio', { name: 'System' })).toBeChecked()
    await user.click(within(theme).getByRole('radio', { name: 'Dark' }))
    expect(within(theme).getByRole('radio', { name: 'Dark' })).toBeChecked()
    expect(document.documentElement).toHaveClass('dark')
    expect(localStorage.getItem('aran.ui.theme')).toBe('dark')
    // The arrow keys move the choice, as in every radio group.
    await user.keyboard('{ArrowRight}')
    expect(within(theme).getByRole('radio', { name: 'System' })).toBeChecked()
    expect(localStorage.getItem('aran.ui.theme')).toBeNull()
    expect(document.documentElement).toHaveClass('light')

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Account' })).toBeNull()
    expect(trigger).toHaveFocus()
  })

  it('Edit Profile stays a button (ui1 finds it by role) and its dialog returns focus to the trigger', async () => {
    useAuthStore.setState({ me: { userId: 'u', displayName: 'Ada Lovelace', email: 'ada@example.com' } as Me })
    const user = userEvent.setup()
    render(<MemoryRouter><IconRail /></MemoryRouter>)
    const trigger = screen.getByTestId('nav-user-menu')
    await user.click(trigger)
    await user.click(screen.getByRole('button', { name: 'Edit Profile' }))
    expect(screen.getByRole('dialog', { name: 'Edit user profile' })).toBeVisible()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Edit user profile' })).toBeNull()
    expect(trigger).toHaveFocus()
  })
})
