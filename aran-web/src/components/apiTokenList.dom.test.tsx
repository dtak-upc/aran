import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '@/test/server'
import { withQueryClient } from '@/test/withQueryClient'
import type { ApiTokenSummary } from '@/services/types'
import { ApiTokensDialog } from './ApiTokensDialog'

/**
 * Your API tokens on the design system's Table (W4-18): the revoke confirmation is the row's detail
 * row, focus goes into it on its safe choice and back to the Revoke that asked (J6-F18 / J7-F21),
 * and the Table adds the arrow keys between the rows' Revoke buttons and a sortable name heading.
 */

const token = (over: Partial<ApiTokenSummary>): ApiTokenSummary => ({
  id: 'tok', name: 'token', prefix: 'aran_pat_0000', scope: 'READ', status: 'active', expiresAt: null,
  lastUsedAt: null, revokedAt: null, createdAt: '2026-08-01T00:00:00Z', ...over,
})

const TOKENS: ApiTokenSummary[] = [
  token({ id: 'tok-1', name: 'nightly export', lastUsedAt: '2026-09-20T02:00:00Z' }),
  token({ id: 'tok-2', name: 'old notebook', status: 'revoked', revokedAt: '2026-09-01T00:00:00Z', lastUsedAt: '2026-08-20T00:00:00Z' }),
  token({ id: 'tok-3', name: 'agent', scope: 'FULL', lastUsedAt: '2026-09-25T00:00:00Z' }),
]

async function renderDialog() {
  server.use(http.get('/api/tokens', () => HttpResponse.json(TOKENS)))
  render(withQueryClient(<ApiTokensDialog isOpen onClose={() => {}} />))
  return screen.findByRole('table', { name: 'Your API tokens' })
}

const names = (table: HTMLElement) =>
  within(table).getAllByRole('row').slice(1).filter((r) => !r.hasAttribute('data-table-detail'))
    .map((r) => within(r).getAllByRole('cell')[0].textContent)

describe('Your API tokens on the shared Table', () => {
  it('is the table its testid names, in the order the server sent', async () => {
    const table = await renderDialog()
    expect(table).toBe(screen.getByTestId('api-token-list'))
    expect(names(table)).toEqual(['nightly export', 'old notebook', 'agent'])
    // A revoked token offers no Revoke.
    expect(screen.queryByTestId('api-token-revoke-tok-2')).toBeNull()
  })

  it('asks in a row under the token, focused on "keep"; keep and Escape hand focus back to its Revoke', async () => {
    const user = userEvent.setup()
    const table = await renderDialog()
    await user.click(screen.getByTestId('api-token-revoke-tok-1'))

    const panel = screen.getByTestId('api-token-revoke-confirm-panel-tok-1')
    const rows = within(table).getAllByRole('row')
    const tokenRow = screen.getByTestId('api-token-revoke-tok-1').closest('tr')!
    // The detail row directly under its token, one cell across the table.
    expect(rows[rows.indexOf(tokenRow) + 1]).toContainElement(panel)
    expect(panel.closest('td')).toHaveAttribute('colspan', '7')
    expect(screen.getByTestId('api-token-revoke-cancel-tok-1')).toHaveFocus()
    expect(panel).toHaveAccessibleDescription(/Revoke “nightly export” \(Read only, last used/)

    await user.click(screen.getByTestId('api-token-revoke-cancel-tok-1'))
    expect(screen.queryByTestId('api-token-revoke-confirm-panel-tok-1')).toBeNull()
    expect(screen.getByTestId('api-token-revoke-tok-1')).toHaveFocus()

    await user.click(screen.getByTestId('api-token-revoke-tok-3'))
    expect(screen.getByTestId('api-token-revoke-cancel-tok-3')).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.queryByTestId('api-token-revoke-confirm-panel-tok-3')).toBeNull()
    expect(screen.getByTestId('api-token-revoke-tok-3')).toHaveFocus()
    // Escape backed out of the revoke, not out of the tokens dialog.
    expect(screen.getByTestId('api-tokens-dialog')).toBeInTheDocument()
  })

  it('walks the rows\' Revoke buttons with the arrow keys, passing a revoked token', async () => {
    const user = userEvent.setup()
    await renderDialog()
    screen.getByTestId('api-token-revoke-tok-1').focus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByTestId('api-token-revoke-tok-3')).toHaveFocus()
    await user.keyboard('{Home}')
    expect(screen.getByTestId('api-token-revoke-tok-1')).toHaveFocus()
  })

  it('sorts by name from its heading, the confirmation staying under its token', async () => {
    const user = userEvent.setup()
    const table = await renderDialog()
    await user.click(screen.getByTestId('api-token-revoke-tok-1'))
    await user.click(within(table).getByRole('button', { name: /name/ }))
    expect(within(table).getByRole('columnheader', { name: /name/ })).toHaveAttribute('aria-sort', 'ascending')
    expect(names(table)).toEqual(['agent', 'nightly export', 'old notebook'])
    const tokenRow = screen.getByTestId('api-token-revoke-tok-1').closest('tr')!
    expect(tokenRow.nextElementSibling).toContainElement(screen.getByTestId('api-token-revoke-confirm-panel-tok-1'))
  })

  it('does not sort by a date: a first press would list the oldest first, unlike Administration\'s token list', async () => {
    const table = await renderDialog()
    for (const heading of [/last used/, /expires/]) {
      expect(within(within(table).getByRole('columnheader', { name: heading })).queryByRole('button')).toBeNull()
    }
  })
})
