import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { MemoryRouter } from 'react-router-dom'
import { server } from '@/test/server'
import { signIn } from '@/test/owner'
import type { TenantMember } from '@/services/types'
import { UsersPanel } from './UsersPanel'

/**
 * The member list on the design system's Table (W4-18): its rows keep their testids and the order
 * useAdminTable gives (J7-F17: Joined sorts newest first on its first press and says so, and each
 * heading says what a press will do), the arrow keys walk the rows' Reset password buttons, and a
 * role select still only proposes (J7-F4).
 */

const member = (over: Partial<TenantMember>): TenantMember => ({
  userId: 'u', email: 'x@example.org', displayName: 'x', role: 'MEMBER', joinedAt: '2026-01-01T09:00:00Z',
  lastSeenAt: null, ...over,
})

// The signed-in owner, whose own row can neither reset nor remove itself.
const ANA = member({ userId: 'u-ana', email: 'ana@example.org', displayName: 'Ana Pérez', role: 'OWNER', joinedAt: '2026-03-01T09:00:00Z' })
const BRU = member({ userId: 'u-bru', email: 'bru@example.org', displayName: 'Bru Vidal', joinedAt: '2026-09-01T09:00:00Z' })
const CARLA = member({ userId: 'u-carla', email: 'carla@example.org', displayName: 'Carla Puig', role: 'OWNER', joinedAt: '2026-05-01T09:00:00Z' })

async function renderPanel() {
  // Any other /api call — a role change, a reset, a removal — is unanswered and fails the test.
  server.use(http.get('/api/tenant/members', () => HttpResponse.json([CARLA, BRU, ANA])))
  signIn({ tenantId: 't-test', userId: ANA.userId })
  render(<MemoryRouter><UsersPanel /></MemoryRouter>)
  return screen.findByRole('table', { name: 'The organization’s members' })
}

const order = (table: HTMLElement) =>
  within(table).getAllByRole('row').slice(1).map((r) => r.getAttribute('data-testid'))

describe('Users — the member list on the shared Table', () => {
  it('lists the members by name, each row under its testid, and says the order on the Name heading', async () => {
    const table = await renderPanel()
    expect(order(table)).toEqual(['admin-member-ana@example.org', 'admin-member-bru@example.org', 'admin-member-carla@example.org'])
    expect(within(table).getByRole('columnheader', { name: /Name/ })).toHaveAttribute('aria-sort', 'ascending')
    expect(within(screen.getByTestId('admin-member-ana@example.org')).getByText('(you)')).toBeInTheDocument()
  })

  it('sorts Joined newest first on its first press, and says descending (J7-F17)', async () => {
    const user = userEvent.setup()
    const table = await renderPanel()
    const joined = within(table).getByRole('columnheader', { name: /Joined/ })
    await user.click(within(joined).getByRole('button'))
    expect(joined).toHaveAttribute('aria-sort', 'descending')
    expect(order(table)).toEqual(['admin-member-bru@example.org', 'admin-member-carla@example.org', 'admin-member-ana@example.org'])
    await user.click(within(joined).getByRole('button'))
    expect(joined).toHaveAttribute('aria-sort', 'ascending')
    expect(order(table)).toEqual(['admin-member-ana@example.org', 'admin-member-carla@example.org', 'admin-member-bru@example.org'])
  })

  it('tells a keyboard or screen-reader user what a press on a heading will do', async () => {
    const user = userEvent.setup()
    const table = await renderPanel()
    const sortButton = (name: RegExp) => within(within(table).getByRole('columnheader', { name })).getByRole('button')
    expect(sortButton(/Joined/)).toHaveAccessibleDescription('Sort by Joined')
    expect(sortButton(/Name/)).toHaveAccessibleDescription('Sorted ascending — click to sort descending')
    await user.click(sortButton(/Joined/))
    expect(sortButton(/Joined/)).toHaveAccessibleDescription('Sorted descending — click to sort ascending')
    expect(sortButton(/Name/)).toHaveAccessibleDescription('Sort by Name')
  })

  it('walks the rows\' Reset password with the arrow keys, passing your own row and never landing on a role select', async () => {
    const user = userEvent.setup()
    await renderPanel()
    const reset = (name: string) => screen.getByRole('button', { name: `Reset password for ${name}` })
    reset('Bru Vidal').focus()
    await user.keyboard('{ArrowDown}')
    expect(reset('Carla Puig')).toHaveFocus()
    // Ana's row is yours: its buttons are disabled and its only other control is the role select,
    // which an arrow key would change. Home passes it for the first row it can land on.
    await user.keyboard('{Home}')
    expect(reset('Bru Vidal')).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(reset('Bru Vidal')).toHaveFocus()
    expect(screen.queryByTestId('admin-member-confirm')).toBeNull()
  })

  it('a role select only proposes: the change opens its confirmation and writes nothing (J7-F4)', async () => {
    const user = userEvent.setup()
    await renderPanel()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Role for Bru Vidal' }), 'OWNER')
    expect(await screen.findByTestId('admin-member-confirm')).toBeInTheDocument()
    // Its value stays the stored role until the confirmation commits it.
    expect(screen.getByRole('combobox', { name: 'Role for Bru Vidal' })).toHaveValue('MEMBER')
  })

  it('says why it is empty when the role filter leaves nobody', async () => {
    const user = userEvent.setup()
    server.use(http.get('/api/tenant/members', () => HttpResponse.json([ANA])))
    signIn({ tenantId: 't-test', userId: ANA.userId })
    render(<MemoryRouter><UsersPanel /></MemoryRouter>)
    const table = await screen.findByRole('table', { name: 'The organization’s members' })
    await user.selectOptions(screen.getByRole('combobox', { name: 'Filter by role' }), 'MEMBER')
    expect(within(table).getAllByRole('row')).toHaveLength(2)
    expect(table).toHaveTextContent('Nobody has that role.')
  })
})
