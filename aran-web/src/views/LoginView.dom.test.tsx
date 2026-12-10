import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { delay, http, HttpResponse } from 'msw'
import { MemoryRouter } from 'react-router-dom'
import { axeViolations } from '@/test/axe'
import { stubClipboard } from '@/test/clipboard'
import { server } from '@/test/server'

/**
 * The sign-in page with the server answering (UI audit J1-F20 = J7-F13, J1-P2): the first-run
 * card appears on the server's say-so and on nothing else, and a sign-in that cannot start says
 * so instead of sitting on "redirecting…". The keycloak module is replaced per file: the shared
 * setup signs every dom test in, and this page leaves for the app when someone is.
 */

const signIn = vi.fn<(returnTo?: string) => Promise<void>>()

vi.mock('@/services/keycloak', () => ({
  isAuthenticated: () => false,
  pendingReturnTo: () => undefined,
  login: (returnTo?: string) => signIn(returnTo),
}))

const { LoginView } = await import('./LoginView')

function policy(firstRunPending: boolean | string | undefined) {
  return http.get('/api/auth/policy', () =>
    HttpResponse.json({ methods: ['oidc', 'api-token-bearer'], requireTls: false, firstRunPending }))
}

function page() {
  return render(<MemoryRouter><LoginView /></MemoryRouter>)
}

beforeEach(() => {
  signIn.mockReset()
  signIn.mockResolvedValue(undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('the first-run card', () => {
  it('appears while the server says no member of an organization has signed in, and tells the reader where the password is', async () => {
    vi.stubEnv('DEV', false)
    server.use(policy(true))
    page()
    const card = await screen.findByTestId('login-first-run')
    expect(within(card).getByRole('heading', { name: 'First time on this server?' })).toBeInTheDocument()
    // The flag counts members only: a stranger's sign-in that landed on "No organization yet" does
    // not clear it, so "Nobody has signed in" would be false then (review 3 of C6).
    expect(card).toHaveTextContent('No member of an organization has signed in yet.')
    expect(card).not.toHaveTextContent('Nobody has signed in')
    expect(screen.getByTestId('login-first-run-command').textContent).toContain('logs aran-app')
    expect(card.textContent).toContain('./aran admin reset-password <username>')
    // With ARAN_ADMIN_PASSWORD set there is no banner: the card says where the username is then.
    expect(card.textContent).toContain('Bootstrapped tenant')
    // The card is a region named by its heading — a screen reader meets it as one thing.
    expect(screen.getByRole('region', { name: 'First time on this server?' })).toBe(card)
    // And it names no account: the flag is a bare boolean and the username is configurable.
    expect(card.textContent).not.toContain('alice')
    // The way in is the button above the card, and the card says so — it once said "continue below"
    // after the card moved under the button (review 3 of C6).
    expect(card).toHaveTextContent('Then sign in with them using “continue with single sign-on” above')
    expect(card).not.toHaveTextContent(/below/)
    expect(screen.getByTestId('login-submit').compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('is not there when the server says a member has signed in', async () => {
    vi.stubEnv('DEV', false)
    server.use(policy(false))
    page()
    await screen.findByTestId('login-help')
    // Wait for the policy to have been read, then look: a late card must not appear.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByTestId('login-first-run')).toBeNull()
  })

  it.each([
    ['a server error', () => HttpResponse.json({ title: 'boom' }, { status: 503 })],
    ['a body that is not a policy', () => HttpResponse.text('<html>gateway</html>')],
  ])('is not there, and nothing blocks sign-in, when the answer is %s', async (_name, answer) => {
    vi.stubEnv('DEV', false)
    server.use(http.get('/api/auth/policy', answer))
    page()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByTestId('login-first-run')).toBeNull()
    expect(screen.getByTestId('login-submit')).toBeEnabled()
  })

  it('is raised by the boolean true only, not by the string "true"', async () => {
    vi.stubEnv('DEV', false)
    server.use(policy('true'))
    page()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByTestId('login-first-run')).toBeNull()
  })

  it('copies the log command, and says "Copied" only when the clipboard took it', async () => {
    vi.stubEnv('DEV', false)
    server.use(policy(true))
    const user = userEvent.setup()
    page()
    await screen.findByTestId('login-first-run')
    const writeText = vi.fn(async () => {})
    stubClipboard(writeText)
    await user.click(screen.getByRole('button', { name: 'Copy the log command' }))
    expect(writeText).toHaveBeenCalledWith(screen.getByTestId('login-first-run-command').textContent)
    expect(await screen.findByText('Copied')).toBeInTheDocument()

    // A clipboard that refuses (an insecure-context install) is said, with the way out.
    stubClipboard(undefined)
    await user.click(screen.getByRole('button', { name: 'Copy the log command' }))
    expect(await screen.findByText('Could not copy — select the text')).toBeInTheDocument()
  })

  // The card arrives after first paint (the policy fetch has a deadline of seconds, and a cold JVM
  // uses it). Inserted above the one button it pushed the button down under a pointer already on
  // its way (C6 round 2). jsdom has no layout, so the proof is structural: nothing is inserted
  // before the button, and the card follows it.
  it('arrives after the primary action, so the button does not move when it does', async () => {
    vi.stubEnv('DEV', false)
    server.use(http.get('/api/auth/policy', async () => {
      await delay(60)
      return HttpResponse.json({ methods: ['oidc'], requireTls: false, firstRunPending: true })
    }))
    page()
    const button = screen.getByTestId('login-submit')
    const pane = screen.getByTestId('login-pane')
    const elementsBefore = () => Array.from(pane.querySelectorAll('*')).slice(0, Array.from(pane.querySelectorAll('*')).indexOf(button))
    const beforeTheCard = elementsBefore()

    const card = await screen.findByTestId('login-first-run')

    expect(elementsBefore()).toEqual(beforeTheCard)
    expect(button.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('is never asked for, and never shown, on a demo build', async () => {
    vi.stubEnv('VITE_DEMO', 'true')
    // No handler: an /api/auth/policy request here fails the test (domSetup's unanswered check).
    page()
    expect(screen.getByTestId('login-demo')).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByTestId('login-first-run')).toBeNull()
  })
})

describe('signing in', () => {
  it('leaves for the identity provider carrying nothing but the page it was sent from', async () => {
    vi.stubEnv('DEV', false)
    server.use(policy(false))
    const user = userEvent.setup()
    page()
    await user.click(screen.getByTestId('login-submit'))
    expect(signIn).toHaveBeenCalledTimes(1)
  })

  it('says why when the sign-in could not start, and lets the person try again', async () => {
    vi.stubEnv('DEV', false)
    server.use(policy(false))
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true })
    signIn.mockRejectedValue(new TypeError("Cannot read properties of undefined (reading 'digest')"))
    const user = userEvent.setup()
    page()
    await user.click(screen.getByTestId('login-submit'))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Sign-in cannot start on this address')
    expect(alert.textContent).toContain('https://')
    // Not stuck on "redirecting to sign-in…": the button is live again.
    await waitFor(() => expect(screen.getByTestId('login-submit')).toHaveAttribute('aria-disabled', 'false'))
    expect(screen.getByTestId('login-submit').textContent).toContain('continue with single sign-on')
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
    // The insecure-context cause has its own fix in the words; it needs no services check.
    expect(within(alert).queryByRole('link')).toBeNull()
  })

  it('keeps focus on the button while the redirect starts, and ignores a second press (C6 review)', async () => {
    vi.stubEnv('DEV', false)
    server.use(policy(false))
    let release: () => void = () => {}
    signIn.mockImplementation(() => new Promise<void>((resolve) => { release = resolve }))
    const user = userEvent.setup()
    page()
    const button = screen.getByTestId('login-submit')
    button.focus()
    await user.keyboard('{Enter}')
    // aria-disabled, not disabled: a disabled button drops a keyboard user's focus to the page.
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).not.toBeDisabled()
    expect(button).toHaveFocus()
    expect(button.textContent).toContain('redirecting to sign-in…')
    await user.keyboard('{Enter}')
    await user.click(button)
    expect(signIn).toHaveBeenCalledTimes(1)
    release()
  })

  it('keeps focus on the button when the sign-in fails, and offers the services check as a link in the alert (J1-P2)', async () => {
    vi.stubEnv('DEV', false)
    server.use(policy(false))
    signIn.mockRejectedValue(new Error('NetworkError when attempting to fetch resource.'))
    const user = userEvent.setup()
    page()
    const button = screen.getByTestId('login-submit')
    button.focus()
    await user.keyboard('{Enter}')
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Sign-in could not start')
    // An action in the alert itself — not only inside the collapsed "Can't sign in?" disclosure.
    expect(within(alert).getByRole('link', { name: 'Check which services are reachable' })).toHaveAttribute('href', '/offline')
    expect(button).toHaveFocus()
    // The disclosure is still closed, so this link is the only one reachable at a glance.
    expect(screen.getByTestId('login-help')).not.toHaveAttribute('open')
  })

  it('tells a person who signed in to "No organization yet" what to hand an owner, and where the add is refused', async () => {
    vi.stubEnv('DEV', false)
    server.use(policy(false))
    const user = userEvent.setup()
    page()
    const help = await screen.findByTestId('login-help')
    await user.click(within(help).getByText("Can't sign in?"))
    const entry = within(help).getByText(/You signed in but see/).closest('div')
    expect(entry?.textContent).toContain('account ID')
    expect(entry?.textContent).toMatch(/Administration › Members cannot\s+add an account that has already signed in/)
    // The page promised an add from Administration › Members that the server refuses (J1-F8).
    expect(entry?.textContent).not.toMatch(/Give an owner the email you signed in with/)
  })

  it('opens its help on request and offers the service check', async () => {
    vi.stubEnv('DEV', false)
    server.use(policy(false))
    const user = userEvent.setup()
    page()
    const help = await screen.findByTestId('login-help')
    await user.click(within(help).getByText("Can't sign in?"))
    expect(within(help).getByRole('link', { name: 'Check which services are reachable' })).toHaveAttribute('href', '/offline')
  })
})

describe('the developer sign-in hint', () => {
  async function devPage(realm?: string) {
    vi.stubEnv('DEV', true)
    if (realm) vi.stubEnv('VITE_KEYCLOAK_REALM', realm)
    server.use(policy(false))
    vi.resetModules()
    const { LoginView: Fresh } = await import('./LoginView')
    return render(<MemoryRouter><Fresh /></MemoryRouter>)
  }

  it('names the seeded developer account on a development build of the default realm', async () => {
    await devPage()
    expect(await screen.findByText('developer instance')).toBeInTheDocument()
  })

  it('is not shown for another realm, where that account does not exist', async () => {
    // A newcomer on such a stack tried alice and failed, and the page had told them to.
    await devPage('aran-e2e')
    await screen.findByTestId('login-help')
    expect(screen.queryByText('developer instance')).not.toBeInTheDocument()
  })
})

describe('the sign-in page is keyboard- and screen-reader complete', () => {
  it('axe finds nothing with the first-run card and the help open', async () => {
    vi.stubEnv('DEV', false)
    server.use(policy(true))
    const user = userEvent.setup()
    page()
    await screen.findByTestId('login-first-run')
    await user.click(screen.getByText("Can't sign in?"))
    expect(await axeViolations()).toEqual([])
  })

  it('axe finds nothing on a demo build, nor on a failed sign-in', async () => {
    vi.stubEnv('VITE_DEMO', 'true')
    signIn.mockRejectedValue(new Error('boom'))
    const user = userEvent.setup()
    page()
    expect(await axeViolations()).toEqual([])
    await user.click(screen.getByTestId('login-submit'))
    await screen.findByRole('alert')
    expect(await axeViolations()).toEqual([])
  })

  it('has one h1 and one main landmark, and reaches the card, the button and the help by Tab alone', async () => {
    vi.stubEnv('DEV', false)
    server.use(policy(true))
    const user = userEvent.setup()
    page()
    await screen.findByTestId('login-first-run')
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(screen.getAllByRole('main')).toHaveLength(1)
    const reached: string[] = []
    for (let i = 0; i < 8; i++) {
      await user.tab()
      const focused = document.activeElement
      reached.push(focused?.getAttribute('data-testid') ?? focused?.getAttribute('aria-label') ?? focused?.tagName ?? '')
    }
    expect(reached).toContain('Copy the log command')
    expect(reached).toContain('login-submit')
    expect(reached).toContain('SUMMARY')
  })
})
