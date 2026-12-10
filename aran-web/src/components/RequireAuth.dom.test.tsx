import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { axeViolations } from '@/test/axe'

/**
 * The two surfaces a session that ended leaves behind (J7-F6) now that `login()` can reject
 * (C6 review): "Sign in again" on a plain-http LAN page used to do nothing at all — the promise
 * was dropped, so the click was silent and the only explanation lived on /login. Both surfaces say
 * why, in place, and keep the keyboard where it was.
 */

const signIn = vi.fn<(returnTo?: string) => Promise<void>>()

vi.mock('@/services/keycloak', () => ({
  ensureFreshToken: async () => 'test-token',
  isAuthenticated: () => true,
  keycloakInitFailed: false,
  tokenParsed: () => undefined,
  onSessionEnded: () => () => {},
  logout: vi.fn(),
  login: (returnTo?: string) => signIn(returnTo),
}))

const { SessionEndedDialog, SessionEndedBanner } = await import('./RequireAuth')

const INSECURE_REJECTION = new TypeError("Cannot read properties of undefined (reading 'digest')")

function setSecureContext(value: boolean) {
  Object.defineProperty(window, 'isSecureContext', { value, configurable: true })
}

beforeEach(() => {
  signIn.mockReset()
  signIn.mockResolvedValue(undefined)
  setSecureContext(true)
})

describe.each([
  ['the session-ended dialog', () => render(<MemoryRouter><SessionEndedDialog open onStay={() => {}} returnTo="/datasets/abc" /></MemoryRouter>)],
  ['the session-ended banner', () => render(<MemoryRouter><SessionEndedBanner returnTo="/datasets/abc" /></MemoryRouter>)],
])('%s', (_name, mount) => {
  it('signs in again to the page it was on', async () => {
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByTestId('session-ended-signin'))
    expect(signIn).toHaveBeenCalledWith('/datasets/abc')
  })

  it('says why on a plain-http page, where the sign-in cannot start, instead of doing nothing', async () => {
    setSecureContext(false)
    signIn.mockRejectedValue(INSECURE_REJECTION)
    const user = userEvent.setup()
    mount()
    const button = screen.getByTestId('session-ended-signin')
    await user.click(button)
    const failure = await screen.findByTestId('session-ended-failure')
    expect(failure.textContent).toContain('Sign-in cannot start on this address')
    expect(failure.textContent).toContain('https://')
    // The user is where they were: the button was never disabled, so focus is still on it, and it
    // is live again for another try.
    expect(button).toHaveFocus()
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'false'))
    expect(button.textContent).toBe('Sign in again')
  })

  it('does not send a person who may hold unsaved work to another page to read the failure', async () => {
    signIn.mockRejectedValue(new Error('NetworkError when attempting to fetch resource.'))
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByTestId('session-ended-signin'))
    const failure = await screen.findByTestId('session-ended-failure')
    expect(failure.textContent).toContain('Sign-in could not start')
    expect(within(failure).queryByRole('link')).toBeNull()
  })

  it('axe finds nothing in the failed state', async () => {
    signIn.mockRejectedValue(new Error('boom'))
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByTestId('session-ended-signin'))
    await screen.findByTestId('session-ended-failure')
    expect(await axeViolations()).toEqual([])
  })
})

describe('the session-ended banner — what a screen reader is told (C6 round 2)', () => {
  // role="alert" is atomic: an alert that holds another alert re-reads the whole banner with the
  // failure, and the failure twice on some readers. The sentence and the failure are siblings.
  it('does not nest the failure alert inside another alert, and announces the sentence and the failure each once', async () => {
    signIn.mockRejectedValue(new Error('NetworkError when attempting to fetch resource.'))
    const user = userEvent.setup()
    render(<MemoryRouter><SessionEndedBanner returnTo="/datasets/abc" /></MemoryRouter>)
    await user.click(screen.getByTestId('session-ended-signin'))
    const failure = await screen.findByTestId('session-ended-failure')

    expect(document.querySelectorAll('[role="alert"] [role="alert"]')).toHaveLength(0)
    const alerts = screen.getAllByRole('alert')
    expect(alerts).toHaveLength(2)
    // The sentence's alert holds neither the failure nor the button: it is announced alone.
    const sentence = alerts.find((a) => a.textContent?.includes('Your session has ended'))
    expect(sentence).toBeDefined()
    expect(sentence!.contains(failure)).toBe(false)
    expect(sentence!.contains(screen.getByTestId('session-ended-signin'))).toBe(false)
  })

  it('is a labelled region, so the strip can be found again after it was announced', () => {
    render(<MemoryRouter><SessionEndedBanner returnTo="/datasets/abc" /></MemoryRouter>)
    const banner = screen.getByTestId('session-ended-banner')
    expect(banner).toHaveAttribute('role', 'region')
    expect(banner).toHaveAccessibleName('Session ended')
    // The sentence that matters is announced when the strip appears.
    expect(within(banner).getByRole('alert').textContent).toContain('nothing more can be saved until you sign in')
  })
})
