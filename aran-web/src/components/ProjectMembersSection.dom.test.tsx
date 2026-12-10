import { beforeEach, describe, expect, it } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '@/test/server'
import { renderAt } from '@/test/routing'
import { signIn } from '@/test/owner'
import { useProjectsStore } from '@/stores/projectsStore'
import { useAuthStore } from '@/stores/authStore'
import { ProjectListView } from '@/views/ProjectListView'
import type { Project, ProjectMember, ProjectRole, TenantMember, TenantMembership } from '@/services/types'

/**
 * The project drawer's members as an organization owner manages them: what the drawer says after
 * a change is the change, without a reload of the page.
 */

const ME = 'u-me'
const ANA = 'u-ana'
const TENANT: TenantMember[] = [
  { userId: ME, email: 'me@upc.edu', displayName: 'Me', role: 'OWNER', joinedAt: '' },
  { userId: ANA, email: 'ana@upc.edu', displayName: 'Ana', role: 'MEMBER', joinedAt: '' },
]
const project = (myRole: Project['myRole']): Project => ({
  id: 'p1', tenantId: 't', name: 'papers', description: '', createdBy: ANA, createdAt: '2026-11-01T10:00:00Z',
  color: '#123456', privacy: 'PRIVATE', status: 'ACTIVE', progress: 0, myRole, handle: 'papers',
})

let members: ProjectMember[]
let myRole: Project['myRole']

beforeEach(() => {
  signIn({ tenantId: 't', userId: ME })
  useAuthStore.setState({
    activeTenant: { tenantId: 't', slug: 'org', name: 'Org', role: 'OWNER', joinedAt: '' } as TenantMembership,
  })
  members = [{ userId: ANA, role: 'ADMIN', addedAt: '' }]
  myRole = 'OWNER_NOT_MEMBER'
  useProjectsStore.setState({ projects: [project(myRole)], status: 'ready', activeProjectId: null, loadError: null, error: null })
  server.use(
    http.get('/api/projects', () => HttpResponse.json([project(myRole)])),
    http.get('/api/projects/p1/members', () => HttpResponse.json(members)),
    http.get('/api/tenant/members', () => HttpResponse.json(TENANT)),
    http.get('/api/repositories', () => HttpResponse.json([])),
    http.get('/api/datasets', () => HttpResponse.json([])),
    http.post('/api/projects/p1/members', async ({ request }) => {
      const body = await request.json() as { userId: string; role: ProjectRole }
      members = [...members, { userId: body.userId, role: body.role, addedAt: '' }]
      if (body.userId === ME) myRole = body.role
      return HttpResponse.json(members.at(-1))
    }),
    http.patch('/api/projects/p1/members/:userId', async ({ params, request }) => {
      const body = await request.json() as { role: ProjectRole }
      members = members.map((m) => (m.userId === params.userId ? { ...m, role: body.role } : m))
      return HttpResponse.json(members.find((m) => m.userId === params.userId))
    }),
  )
})

const openDrawer = () => renderAt('/projects?project=p1', [['/projects', <ProjectListView />]])

describe('the project drawer\'s members', () => {
  it('shows your new role as soon as you add yourself, not "Not a member" until a reload', async () => {
    const user = userEvent.setup()
    openDrawer()
    expect(await screen.findByTestId('project-detail-role')).toHaveTextContent('Not a member')
    await user.selectOptions(await screen.findByLabelText('Add a member to papers'), ME)
    await user.selectOptions(screen.getByLabelText('Role for the new member of papers'), 'ADMIN')
    await user.click(screen.getByRole('button', { name: 'Add' }))

    await waitFor(() => expect(screen.getByTestId('project-detail-role')).toHaveTextContent('Admin'))
  })

  it('asks before making someone an admin, and says what a change did', async () => {
    members = [{ userId: ANA, role: 'VIEWER', addedAt: '' }, { userId: 'u-x', role: 'ADMIN', addedAt: '' }]
    const user = userEvent.setup()
    openDrawer()
    const select = await screen.findByLabelText('Role of Ana in papers')

    await user.selectOptions(select, 'ADMIN')
    const dialog = await screen.findByRole('alertdialog', { name: 'Make Ana an admin of papers?' })
    await user.click(within(dialog).getByRole('button', { name: 'Make admin' }))
    expect(await screen.findByText('Ana is now an admin of papers.')).toHaveAttribute('role', 'status')

    await user.selectOptions(screen.getByLabelText('Role of Ana in papers'), 'EDITOR')
    expect(await screen.findByText('Ana is now an editor of papers.')).toBeInTheDocument()
  })

  it('keeps the status line in the accessibility tree while it is empty, so a change is announced', async () => {
    // A screen reader announces a live region only when it was already in the tree before its
    // text arrived; display:none while empty means the first sentence goes unheard.
    openDrawer()
    const region = await screen.findByTestId('project-members-status')
    expect(region).toHaveTextContent('')
    expect(region).toHaveAttribute('role', 'status')
    expect(region.className).not.toMatch(/(^|\s)(empty:hidden|hidden)(\s|$)/)
    expect(region).toHaveClass('sr-only')
  })

  it('names the only admin in a sentence the disabled controls point at', async () => {
    openDrawer()
    const select = await screen.findByLabelText('Role of Ana in papers')
    expect(select).toBeDisabled()
    const note = document.getElementById(select.getAttribute('aria-describedby') ?? '')
    expect(note).toHaveTextContent('Ana is the only admin: make another member an admin before you change their role or remove them.')
    expect(screen.getByRole('button', { name: 'Remove Ana from papers' })).toHaveAttribute('aria-describedby', note?.id)
  })

  it('tells an admin removing an organization owner that the owner still sees the project', async () => {
    members = [{ userId: ANA, role: 'ADMIN', addedAt: '' }, { userId: ME, role: 'EDITOR', addedAt: '' }]
    myRole = 'EDITOR'
    useProjectsStore.setState({ projects: [project(myRole)] })
    const user = userEvent.setup()
    openDrawer()
    await user.click(await screen.findByRole('button', { name: 'Remove Me from papers' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('You are an organization owner: you still see this project and manage its members')
    expect(dialog).toHaveTextContent('can add you back at any time.')
  })
})

describe('the project drawer\'s facts', () => {
  it('names the creator, not their id, and gives the handle clients use', async () => {
    openDrawer()
    // A member who did not create the project saw "0000000e-…": nothing to find the person by.
    await waitFor(() => expect(screen.getByTestId('project-detail-creator')).toHaveTextContent('Ana'))
    expect(screen.getByTestId('project-detail-creator')).not.toHaveTextContent(ANA)
    expect(screen.getByTestId('project-detail-handle')).toHaveTextContent('papers')
    expect(screen.getByText('Its name over JDBC, the Python client and agents.')).toBeInTheDocument()
  })
})
