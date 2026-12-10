import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { MemoryRouter } from 'react-router-dom'
import { server } from '@/test/server'
import { activityPage } from '@/test/handlers'
import { withQueryClient } from '@/test/withQueryClient'
import { useAuthStore } from '@/stores/authStore'
import useProjectsStore from '@/stores/projectsStore'
import type { ActivityLine, TenantMembership } from '@/services/types'
import { AdminScreen } from './AdminView'

/**
 * The administration area's Activity section is the workspace's feed (UI audit J7-F9, C5): the same
 * sentences, filters and paging, an owner's view of the whole organization — and the J7-F1 statement
 * of what is and is not recorded above it. One implementation of what a line says.
 */

// Held in a value: a literal `role` attribute reads to jsx-a11y as an ARIA role.
const OWNER = 'OWNER' as const

const added: ActivityLine = {
  id: 'e2', ts: '2026-09-30T14:02:11Z', actorId: 'u-alice', actorName: 'Alice Owner', action: 'tenant.member.added',
  targetType: 'tenant', targetId: 't1', targetLabel: null, subjectUserId: 'u-bo', subjectName: 'Bo Member',
  projectId: null, projectName: null, detail: { role: 'MEMBER' },
}

beforeEach(() => {
  useAuthStore.setState({ activeTenant: { tenantId: 't1', slug: 't', name: 'T', role: 'OWNER', joinedAt: '' } as TenantMembership })
  useProjectsStore.setState({ projects: [], status: 'ready' } as never)
  server.use(
    http.get('/api/tenant/members', () => HttpResponse.json([])),
    http.get('/api/tenants/t1/license', () => HttpResponse.json({
      tenantId: 't1', plan: 'PRO', status: 'ACTIVE', mutationsAllowed: true, maxUsers: 10, currentUsers: 1,
      maxProjects: 10, currentProjects: 0, features: ['AUDIT_LOG_EXPORT'], expiresAt: null,
    })),
  )
})

afterEach(() => {
  useAuthStore.setState({ activeTenant: null })
})

describe('administration — Activity', () => {
  it('shows the organization\'s lines as sentences, under the statement of what is recorded', async () => {
    server.use(http.get('/api/activity', () => HttpResponse.json(activityPage([added]))))
    render(withQueryClient(
      <MemoryRouter initialEntries={['/admin/activity']}>
        <AdminScreen section="activity" role={OWNER} />
      </MemoryRouter>,
    ))

    expect(await screen.findByTestId('activity-row')).toHaveTextContent(
      'Alice Owner added Bo Member to the organization as a member',
    )
    // The raw identifier the table used to print is still there, on hover over the sentence.
    expect(screen.getByTestId('activity-row').querySelector('[title="tenant.member.added"]')).not.toBeNull()
    expect(screen.getByTestId('admin-activity-recorded')).toHaveTextContent('does not mean it did not happen')
    expect(screen.getByTestId('activity-export')).toBeInTheDocument()
    // An owner's person link goes to the administration page that manages them.
    expect(screen.getByRole('link', { name: 'Bo Member' })).toHaveAttribute('href', '/admin/users')
  })

  it('a failed read in this section is its own card with Retry, and the rest of the area still renders', async () => {
    server.use(http.get('/api/activity', () => HttpResponse.json({ title: 'Bad Gateway', detail: 'the log is down' }, { status: 502 })))
    render(withQueryClient(
      <MemoryRouter initialEntries={['/admin/activity']}>
        <AdminScreen section="activity" role={OWNER} />
      </MemoryRouter>,
    ))

    expect(await screen.findByTestId('activity-error')).toHaveTextContent('the log is down')
    expect(screen.getByRole('navigation', { name: 'Administration' })).toBeInTheDocument()
  })
})
