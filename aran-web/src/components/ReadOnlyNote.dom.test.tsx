import { expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { useProjectsStore } from '@/stores/projectsStore'
import { useAuthStore } from '@/stores/authStore'
import { OWNER_OUTSIDE_REASON, VIEWER_REASON } from '@/lib/projectAccess'
import { ReadOnlyProjectsNote } from './ReadOnlyNote'
import type { Project, TenantMembership } from '@/services/types'

const project = (id: string, name: string, myRole: Project['myRole']): Project => ({
  id, tenantId: 't', name, description: '', createdBy: 'u', createdAt: '', color: '', privacy: 'PRIVATE',
  status: 'ACTIVE', progress: 0, myRole, handle: name,
})

function stand(owner: boolean) {
  useProjectsStore.setState({
    projects: [project('p-out', 'outside', owner ? 'OWNER_NOT_MEMBER' : 'VIEWER')],
    status: 'ready', activeProjectId: null, loadError: null, error: null,
  })
  useAuthStore.setState({
    activeTenant: { tenantId: 't', slug: 'o', name: 'O', role: owner ? 'OWNER' : 'MEMBER', joinedAt: '' } as TenantMembership,
  })
  render(<MemoryRouter><ReadOnlyProjectsNote idPrefix="t" projectIds={['p-out']} /></MemoryRouter>)
}

it('an owner outside a project is taken to its members, where the sentence says to go', () => {
  stand(true)
  expect(document.getElementById('t-read-only-p-out')).toHaveTextContent(`outside: ${OWNER_OUTSIDE_REASON}`)
  expect(screen.getByRole('link', { name: /^Open its members/ })).toHaveAttribute('href', '/projects?project=p-out')
})

it('a viewer, who cannot add themself, is sent to an admin and given no link', () => {
  stand(false)
  expect(document.getElementById('t-read-only-p-out')).toHaveTextContent(VIEWER_REASON)
  expect(screen.queryByRole('link')).toBeNull()
})
