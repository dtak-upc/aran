import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { http, HttpResponse } from 'msw'
import { onlineManager } from '@tanstack/react-query'
import { DatasetsListView } from './DatasetsListView'
import { server } from '@/test/server'
import { withQueryClient } from '@/test/withQueryClient'
import useProjectsStore from '@/stores/projectsStore'

/**
 * Review of C7 (MAJOR): a browser that has once reported itself offline — Wi-Fi dropped, a laptop
 * woke from sleep — must not leave every list on its spinner. TanStack's default network mode
 * PAUSES a query while `navigator.onLine` is false, so `http.ts` never ran and its network error
 * and each list's Retry never appeared; the base, which fetched in effects, showed the error.
 * `http.ts` is the one authority on whether the server can be reached.
 */

beforeEach(() => {
  useProjectsStore.setState({ projects: [], status: 'idle', loading: false, loadError: null, error: null })
})

afterEach(() => {
  onlineManager.setOnline(true)
})

describe('a browser that reports itself offline', () => {
  it('still asks, and the Datasets list shows the network error with Retry rather than a spinner', async () => {
    onlineManager.setOnline(false)
    server.use(
      http.get('/api/projects', () => HttpResponse.error()),
      http.get('/api/repositories', () => HttpResponse.error()),
      http.get('/api/datasets', () => HttpResponse.error()),
    )
    render(withQueryClient(<MemoryRouter initialEntries={['/datasets']}><DatasetsListView /></MemoryRouter>))

    const failure = await screen.findByTestId('datasets-load-error')
    expect(failure).toHaveTextContent(/Could not reach Aran/)
    expect(within(failure).getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    expect(screen.queryByText('Aggregating schemas...')).not.toBeInTheDocument()
    expect(useProjectsStore.getState().status, 'the project list settled rather than stayed loading').toBe('error')
  })
})
