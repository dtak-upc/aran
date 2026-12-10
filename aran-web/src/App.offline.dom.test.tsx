import { afterEach, describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { server } from '@/test/server'
import { BACKEND_HEALTH_PATH, IDENTITY_CONFIG_PATH } from '@/lib/backendHealth'
import App from './App'

/**
 * The outage page is reached when the backend may be down, and in the standalone image the backend
 * is what serves the app's code chunks. A lazily loaded page would fetch its chunk from the dead
 * backend, the import would reject outside any error boundary, and the whole app would go blank at
 * the moment the person asks what is wrong. So the page is in the main bundle: it is on screen in
 * the very first render, with no loading placeholder in front of it.
 */
describe('the /offline route', () => {
  afterEach(() => {
    window.history.pushState({}, '', '/')
  })

  it('renders in the first pass, without waiting for a code chunk', async () => {
    server.use(
      http.get(BACKEND_HEALTH_PATH, () => HttpResponse.json({ status: 'DOWN' }, { status: 503 })),
      http.get(IDENTITY_CONFIG_PATH, () => HttpResponse.error()),
    )
    window.history.pushState({}, '', '/offline')

    render(<App />)

    // Synchronous on purpose: a lazy route would still be showing its "Loading..." fallback here.
    expect(screen.queryByText('Loading...')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent("Checking Aran's services.")

    // Let the page's probes answer, so nothing settles after the test has ended.
    expect(await screen.findByRole('heading', { level: 1, name: 'Aran does not answer.' })).toBeInTheDocument()
  })
})
