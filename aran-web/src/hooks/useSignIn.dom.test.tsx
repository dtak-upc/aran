import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useSignIn } from './useSignIn'

/**
 * A sign-in that has started the redirect never settles in this page — and the page may come back.
 * Pressing Back from the identity provider restores the SPA from the back/forward cache with the
 * hook's state exactly as the click left it, so the button said "redirecting…" and ignored every
 * later press until a reload (C6 round 2). Three surfaces share the hook, so the fix lives in it.
 */

const login = vi.fn<(returnTo?: string) => Promise<void>>()

vi.mock('@/services/keycloak', () => ({
  login: (returnTo?: string) => login(returnTo),
}))

const Probe = () => {
  const { busy, signIn } = useSignIn('/oql')
  return (
    <button type="button" onClick={signIn} aria-disabled={busy}>
      {busy ? 'redirecting…' : 'sign in'}
    </button>
  )
}

/** What the browser fires when a page comes back: `persisted` says it was the back/forward cache. */
function pageshow(persisted: boolean) {
  act(() => {
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }))
  })
}

beforeEach(() => {
  login.mockReset()
  // The redirect started: the promise never comes back to this page.
  login.mockReturnValue(new Promise<void>(() => {}))
})

describe('useSignIn — a page restored from the back/forward cache', () => {
  it('is pressable again, and the press starts another sign-in, instead of staying on "redirecting…"', async () => {
    const user = userEvent.setup()
    render(<Probe />)
    await user.click(screen.getByRole('button'))
    expect(screen.getByRole('button').textContent).toBe('redirecting…')
    // Before the restore a second press is ignored: one redirect at a time.
    await user.click(screen.getByRole('button'))
    expect(login).toHaveBeenCalledTimes(1)

    pageshow(true)

    expect(screen.getByRole('button').textContent).toBe('sign in')
    expect(screen.getByRole('button')).toHaveAttribute('aria-disabled', 'false')
    await user.click(screen.getByRole('button'))
    expect(login).toHaveBeenCalledTimes(2)
    expect(login).toHaveBeenLastCalledWith('/oql')
  })

  it('leaves a page that was not restored alone: the first show of a page is not a way back', async () => {
    const user = userEvent.setup()
    render(<Probe />)
    await user.click(screen.getByRole('button'))

    pageshow(false)

    expect(screen.getByRole('button').textContent).toBe('redirecting…')
    await user.click(screen.getByRole('button'))
    expect(login).toHaveBeenCalledTimes(1)
  })
})
