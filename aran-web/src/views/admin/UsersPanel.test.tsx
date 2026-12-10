import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import type { TenantMember } from '@/services/types'
import type { ResourceState } from './useAdminResource'

vi.mock('@/services/api', () => ({
  api: { listTenantMembers: vi.fn(() => new Promise(() => {})) },
}))

const { HandoverPanel, RemovalPanel, UsersPanel, UsersSection } = await import('./UsersPanel')

/**
 * The Users section's rows and handover panel (audit J7-F4, J7-F16, J7-F18, UI-OD9).
 *
 * `renderToStaticMarkup` renders each piece with the props that decide it — what an owner can and
 * cannot do to their own row, the lock on the only owner, and what the panel shows after a create
 * versus a reinstatement. What a role select's change does is UsersPanel.members.dom.test.tsx's.
 */

const user = (overrides: Partial<TenantMember> = {}): TenantMember => ({
  userId: 'u-marta', email: 'marta@upc.edu', displayName: 'Marta', role: 'MEMBER',
  joinedAt: '2026-09-01T10:00:00Z', lastSeenAt: null, ...overrides,
})

/**
 * The member list holding `u`, seen by `u` when `isSelf`. Another owner, seen recently, sits beside
 * `u` unless `onlyOwner`, so only the case that asks for it has an only owner to lock.
 */
function row(u: TenantMember, isSelf = false, onlyOwner = false) {
  const other = user({ userId: 'u-other', email: 'other@upc.edu', displayName: 'Other', role: 'OWNER', lastSeenAt: '2026-10-01T09:00:00Z' })
  const resource: ResourceState<TenantMember[]> = { data: onlyOwner ? [u] : [u, other], error: null, loading: false, refreshedAt: null }
  return renderToStaticMarkup(
    <UsersSection resource={resource} onRetry={() => {}} meId={isSelf ? u.userId : null} roleFilter=""
      onRoleFilter={() => {}} onPropose={() => {}} />,
  )
}

/** The whole `<button …>` tag whose aria-label is `label`, attribute order aside. */
function buttonTag(html: string, label: string): string {
  return html.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`))?.[0] ?? ''
}

describe('a member row', () => {
  it('marks your own row and disables removing or resetting yourself', () => {
    const html = row(user({ displayName: 'Alice', role: 'OWNER' }), true)
    expect(html).toContain('(you)')
    expect(buttonTag(html, 'Remove Alice')).toContain('disabled=""')
    expect(buttonTag(html, 'Reset password for Alice')).toContain('disabled=""')
  })

  it('leaves another member removable', () => {
    const html = row(user())
    expect(html).not.toContain('(you)')
    expect(buttonTag(html, 'Remove Marta')).not.toContain('disabled=""')
  })

  it('locks the only owner’s role select and says why', () => {
    const html = row(user({ role: 'OWNER' }), false, true)
    const select = html.match(/<select[^>]*aria-label="Role for Marta"[^>]*>/)?.[0] ?? ''
    expect(select).toContain('disabled=""')
    expect(select).toContain('The only owner cannot be demoted')
  })

  it('shows last activity, and "never" for someone never seen — not a blank', () => {
    expect(row(user({ lastSeenAt: null }))).toContain('>never<')
  })
})

describe('HandoverPanel', () => {
  it('after a create: the password once, with Copy invitation beside it', () => {
    const html = renderToStaticMarkup(
      <HandoverPanel
        organization="UPC Data Lab"
        onDismiss={() => {}}
        handover={{ reset: false, created: { member: user(), temporaryPassword: 'k7Fq2mZp', reinstated: false } }}
      />,
    )
    expect(html).toContain('k7Fq2mZp')
    expect(html).toContain('Copy invitation')
    expect(html).toContain('at their next sign-in')
    expect(html.toLowerCase()).not.toContain('keycloak')
  })

  it('after a reinstatement: a new password, that the old one is dead, and what did not come back', () => {
    const html = renderToStaticMarkup(
      <HandoverPanel
        organization={null}
        onDismiss={() => {}}
        handover={{ reset: false, created: { member: user(), temporaryPassword: 'n3wPassw0rd', reinstated: true } }}
      />,
    )
    expect(html).toContain('Access restored for Marta')
    expect(html).toContain('n3wPassw0rd')
    expect(html).toContain('the one they had no longer works')
    expect(html).toContain('stay revoked')
    expect(html).toContain('Copy sign-in details')
  })
})

describe('RemovalPanel', () => {
  it('names the projects the removal handed to you, so none is lost without anyone knowing', () => {
    const html = renderToStaticMarkup(
      <RemovalPanel
        onDismiss={() => {}}
        removal={{
          name: 'Marta',
          result: { tokensRevoked: 1, projectAccessRemoved: 2, projectsHandedOver: [{ id: 'p', name: 'Sales' }] },
        }}
      />,
    )
    expect(html).toContain('Marta was removed — 1 API token revoked.')
    expect(html).toContain('Only Marta administered Sales')
    expect(html).toContain('role="status"')
  })
})

describe('UsersSection', () => {
  const state = (over: Partial<ResourceState<TenantMember[]>>): ResourceState<TenantMember[]> => ({
    data: null, error: null, loading: false, refreshedAt: null, ...over,
  })
  const section = (resource: ResourceState<TenantMember[]>) => renderToStaticMarkup(
    <UsersSection resource={resource} onRetry={() => {}} meId={null} roleFilter="" onRoleFilter={() => {}} onPropose={() => {}} />,
  )

  it('a failed read is a card with Retry, not an error line with no way back', () => {
    const html = section(state({ error: 'request failed: 503' }))
    expect(html).toContain('Could not load the organization’s members.')
    expect(html).toContain('request failed: 503')
    expect(html).toContain('Retry')
  })

  it('offers a role filter and a Last active column (J7-F17)', () => {
    const html = section(state({ data: [user()] }))
    expect(html).toContain('aria-label="Filter by role"')
    expect(html).toContain('Last active')
    expect(html).toContain('marta@upc.edu')
  })
})

describe('UsersPanel', () => {
  it('no longer tells an owner about the identity provider underneath (J7-F18)', () => {
    const html = renderToStaticMarkup(<MemoryRouter><UsersPanel /></MemoryRouter>)
    expect(html).toContain('Members')
    expect(html.toLowerCase()).not.toContain('keycloak')
  })

  it('shows its own read loading rather than an empty table', () => {
    const html = renderToStaticMarkup(<MemoryRouter><UsersPanel /></MemoryRouter>)
    expect(html).toContain('Loading…')
    expect(html).not.toContain('Nobody yet')
  })
})
