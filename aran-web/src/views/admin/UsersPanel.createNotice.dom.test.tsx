import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { MemoryRouter } from 'react-router-dom'
import { server } from '@/test/server'
import { signIn } from '@/test/owner'
import { api, ApiError } from '@/services/api'
import type { TenantMember } from '@/services/types'
import { UsersPanel } from './UsersPanel'

/**
 * A member create that did not answer "created" (UI audit J7-F7; register V86 — A3's notice,
 * re-ported onto the Users panel Tier A8 rewrote, as the first item of C5).
 *
 * With Keycloak cold a create can outlive the page's deadline having provisioned the account. Its
 * one-time password is lost — it existed only in the response the page stopped waiting for — so
 * the panel re-reads the members, names the person if they are in the list now, and offers Reset
 * password (confirmed: it replaces a password). A person who was merely already a member gets
 * their name and join date and nothing that would replace a password they are using.
 */

const owner: TenantMember = {
  userId: 'u-owner', email: 'alice@example.org', displayName: 'Alice Owner', role: 'OWNER',
  joinedAt: '2026-01-01T09:00:00Z', lastSeenAt: null,
}
const bo = (joinedAt: string): TenantMember => ({
  userId: 'u-bo', email: 'bo@example.org', displayName: 'Bo Member', role: 'MEMBER', joinedAt, lastSeenAt: null,
})

const stoppedWaiting = () => new ApiError(0, null, 'The page stopped waiting after 30 s.', {
  kind: 'timeout', mayStillBeRunning: true,
})

afterEach(() => vi.restoreAllMocks())

function renderPanel() {
  signIn({ tenantId: 't-test', userId: owner.userId })
  return render(<MemoryRouter><UsersPanel /></MemoryRouter>)
}

async function fillAndCreate(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByRole('textbox', { name: 'Email' }), 'bo@example.org')
  await user.type(screen.getByRole('textbox', { name: 'Full name' }), 'Bo Member')
  await user.click(screen.getByRole('button', { name: 'Create' }))
}

describe('a create the page stopped waiting for', () => {
  it('finds the person in the re-read, says the attempt finished late, and offers a confirmed Reset password', async () => {
    let created = false
    server.use(
      http.get('/api/tenant/members', () => HttpResponse.json(created ? [owner, bo(new Date().toISOString())] : [owner])),
      http.post('/api/tenant/members/u-bo/password', () => HttpResponse.json({
        member: bo(new Date().toISOString()), temporaryPassword: 'Fresh-Temp-1',
      })),
    )
    vi.spyOn(api, 'createTenantMember').mockImplementation(async () => {
      created = true
      throw stoppedWaiting()
    })
    const user = userEvent.setup()
    renderPanel()
    await fillAndCreate(user)

    const notice = await screen.findByTestId('users-member-now')
    expect(notice).toHaveAttribute('data-kind', 'landed-late')
    expect(within(notice).getByText(/finished after the page stopped waiting/)).toBeVisible()
    // The page has no sentence of failure to show: the person is a member now.
    expect(screen.queryByRole('alert')).toBeNull()

    await user.click(within(notice).getByRole('button', { name: /Reset password for Bo Member/ }))
    const dialog = await screen.findByRole('alertdialog', { name: /Reset Bo Member’s password\?/ })
    expect(within(dialog).getByTestId('admin-member-confirm-consequences')).toHaveTextContent(
      /one-time password this page never received/,
    )
    expect(within(dialog).getByTestId('admin-member-confirm-consequences')).toHaveTextContent(/recorded in Activity/)

    await user.click(within(dialog).getByTestId('admin-member-confirm-confirm'))
    // The new temporary password is shown once, and the notice that offered it is gone.
    expect(await screen.findByText('Fresh-Temp-1')).toBeVisible()
    await waitFor(() => expect(screen.queryByTestId('users-member-now')).toBeNull())
  })

  it('a re-read that fails claims nothing: the failure sentence stands, with no notice and no Reset', async () => {
    let reads = 0
    server.use(http.get('/api/tenant/members', () => {
      // The first read is the page's own; every later one is the re-read the failed create asked for.
      reads += 1
      return reads === 1 ? HttpResponse.json([owner]) : HttpResponse.json({ title: 'down' }, { status: 500 })
    }))
    vi.spyOn(api, 'createTenantMember').mockRejectedValue(stoppedWaiting())
    const user = userEvent.setup()
    renderPanel()
    await fillAndCreate(user)

    expect(await screen.findByRole('alert')).toHaveTextContent(/stopped waiting/)
    expect(screen.queryByTestId('users-member-now')).toBeNull()
    expect(screen.queryByRole('button', { name: /Reset password for Bo/ })).toBeNull()
  })
})

describe('a create refused because the person is already a member', () => {
  it('names them and when they joined, and offers nothing that would replace their password', async () => {
    server.use(http.get('/api/tenant/members', () => HttpResponse.json([owner, bo('2026-03-02T10:00:00Z')])))
    vi.spyOn(api, 'createTenantMember').mockRejectedValue(
      new ApiError(409, { title: 'Conflict', detail: 'bo is already a member', errorCode: 'ALREADY_A_MEMBER' } as never, 'bo is already a member'),
    )
    const user = userEvent.setup()
    renderPanel()
    await fillAndCreate(user)

    const notice = await screen.findByTestId('users-member-now')
    expect(notice).toHaveAttribute('data-kind', 'already-member')
    expect(within(notice).getByText(/Bo Member \(bo@example.org\) is already a member — since/)).toBeVisible()
    expect(within(notice).queryByRole('button', { name: /Reset password/ })).toBeNull()
    await user.click(within(notice).getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByTestId('users-member-now')).toBeNull()
  })
})
