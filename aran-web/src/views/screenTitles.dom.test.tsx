import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { server } from '@/test/server'
import { IDENTITY_CONFIG_PATH } from '@/lib/backendHealth'
import { OfflineView } from './OfflineView'
import { LoginView } from './LoginView'

/**
 * The screens outside the workspace shell title their own tab (UI audit J8-F10). Reached by an
 * in-app redirect — a session failure to /offline, a sign-out to /login — they used to keep the
 * title of the page before them: "Datasets · Aran" over an outage (C4 review).
 */
beforeEach(() => {
  document.title = 'Datasets · Aran'
})

describe('screen titles outside the shell', () => {
  it('the Offline page names the condition in the tab', async () => {
    server.use(
      http.get('/api/health', () => HttpResponse.json({ status: 'UP', components: { db: { status: 'UP' } } })),
      http.get(IDENTITY_CONFIG_PATH, () => HttpResponse.json({}, { status: 503 })),
    )
    render(
      <MemoryRouter initialEntries={[{ pathname: '/offline', state: { reason: 'identity' } }]}>
        <Routes><Route path="/offline" element={<OfflineView />} /></Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent("Can't reach the sign-in service.")
    expect(document.title).toBe('Sign-in unavailable · Aran')
    // Let the probes settle inside the test.
    await waitFor(() => expect(screen.getByRole('button', { name: /retry/i })).toBeEnabled())
  })

  it('the sign-in page says so in the tab', async () => {
    // The page asks the server whether this is a first run; the test answers it and lets it settle.
    let asked = false
    server.use(http.get('/api/auth/policy', () => {
      asked = true
      return HttpResponse.json({ methods: ['oidc'], requireTls: false, firstRunPending: false })
    }))
    render(
      <MemoryRouter initialEntries={['/login']}>
        <Routes>
          <Route path="/login" element={<LoginView />} />
          <Route path="*" element={<p>elsewhere</p>} />
        </Routes>
      </MemoryRouter>,
    )
    expect(document.title).toBe('Sign in · Aran')
    await waitFor(() => expect(asked).toBe(true))
  })
})
