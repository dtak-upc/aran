import { describe, expect, it } from 'vitest'
import { screen } from '@testing-library/react'
import { renderAt } from '@/test/routing'
import { signIn } from '@/test/owner'
import AdminView from './AdminView'
import { NotFoundView } from './NotFoundView'

/** A mistyped or moved address says so, instead of landing on another page without a word. */
describe('an address that names no page', () => {
  it('says there is no page there, names the address, and offers Home', () => {
    renderAt('/nosuchpage?x=1', [['*', <NotFoundView />]])

    expect(screen.getByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument()
    expect(screen.getByTestId('not-found')).toHaveTextContent('There is no page at /nosuchpage. It may have moved.')
    expect(screen.getByRole('link', { name: 'Go to Home' })).toHaveAttribute('href', '/dashboard')
    expect(screen.getByTestId('address')).toHaveTextContent('/nosuchpage')
  })

  it('an unknown administration section says the same, with the way back to administration', () => {
    signIn()
    renderAt('/admin/deployment', [['/admin/:section', <AdminView />]])

    expect(screen.getByTestId('not-found')).toHaveTextContent('There is no page at /admin/deployment. It may have moved.')
    expect(screen.getByRole('link', { name: 'Go to Administration' })).toHaveAttribute('href', '/admin/users')
    expect(screen.getByTestId('address')).toHaveTextContent('/admin/deployment')
    expect(screen.getByTestId('admin-shell')).toBeInTheDocument()
    expect(document.title).toBe('Page not found · Administration · Aran')
  })
})
