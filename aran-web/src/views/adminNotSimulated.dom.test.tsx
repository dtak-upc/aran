import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { AdminNotSimulated } from './AdminView'

/**
 * What the demo account reads at `/admin/*` (UI Tier C6, UI-OD6). Since the Tier C merge the demo
 * simulates the workspace's Activity log and a people list (DEMO_ACTIVITY, `/tenant/members`), so
 * the page names only what is really not simulated, and where the scenario's log is (merge review).
 */
describe('Administration in the demo', () => {
  it('names what is not simulated, and sends the reader to the scenario\'s own Activity log', () => {
    render(<MemoryRouter><AdminNotSimulated /></MemoryRouter>)
    const notice = screen.getByTestId('admin-not-simulated')
    expect(notice).toHaveTextContent(
      'Managing people, usage, storage, credentials and the audit export belong to a real organization, so none of them is simulated here',
    )
    expect(notice).toHaveTextContent('The workspace’s Activity page shows the scenario’s own log.')
    expect(within(notice).getByRole('link', { name: 'Activity page' })).toHaveAttribute('href', '/activity')
    // It no longer says activity, or people as such, are not simulated.
    expect(notice).not.toHaveTextContent(/People, usage, storage, credentials and activity/)
  })
})
