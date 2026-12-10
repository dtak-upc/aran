import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { MemoryRouter } from 'react-router-dom'
import { server } from '@/test/server'
import { AdminScreen } from './AdminView'

/** Administration titles its own tab per section (UI audit J8-F10: every route said "Aran"). */
describe('administration', () => {
  it('names the section in the browser tab, whoever is looking', async () => {
    server.use(http.get('/api/tenant/members', () => HttpResponse.json([])))
    // The role is held in a value: a literal `role` attribute reads to jsx-a11y as an ARIA role.
    const member = 'MEMBER' as const
    render(<MemoryRouter><AdminScreen section="credentials" role={member} /></MemoryRouter>)
    expect(await screen.findByTestId('admin-not-owner')).toBeVisible()
    expect(document.title).toBe('Credentials · Administration · Aran')
  })

  it('calls the people section Members in the browser tab', async () => {
    server.use(http.get('/api/tenant/members', () => HttpResponse.json([])))
    const member = 'MEMBER' as const
    render(<MemoryRouter><AdminScreen section="users" role={member} /></MemoryRouter>)
    expect(await screen.findByTestId('admin-not-owner')).toBeVisible()
    expect(document.title).toBe('Members · Administration · Aran')
  })
})
