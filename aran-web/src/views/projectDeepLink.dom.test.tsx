import { beforeEach, expect, it } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '@/test/server'
import { renderAt } from '@/test/routing'
import { useProjectsStore } from '@/stores/projectsStore'
import { ProjectListView } from './ProjectListView'
import type { Project } from '@/services/types'

/**
 * A link to a project the person cannot read (removed from it, or never in it) showed the plain
 * list and nothing else: they took their work for deleted, or started a new project.
 */

const OTHER: Project = {
  id: 'p-other', tenantId: 't', name: 'papers', description: '', createdBy: 'u', createdAt: '2026-11-01T10:00:00Z',
  color: '#123456', privacy: 'PRIVATE', status: 'ACTIVE', progress: 0, myRole: 'EDITOR', handle: 'papers',
}

beforeEach(() => {
  useProjectsStore.setState({ projects: [OTHER], status: 'ready', activeProjectId: null, loadError: null, error: null })
  server.use(
    http.get('/api/projects', () => HttpResponse.json([OTHER])),
    http.get('/api/projects/p-other/members', () => HttpResponse.json([])),
    http.get('/api/tenant/members', () => HttpResponse.json([])),
    http.get('/api/repositories', () => HttpResponse.json([])),
    http.get('/api/datasets', () => HttpResponse.json([])),
  )
})

it('says the project cannot be opened and whom to ask, and lets the person put it aside', async () => {
  const user = userEvent.setup()
  renderAt('/projects?project=p-gone', [['/projects', <ProjectListView />]])

  const note = await screen.findByTestId('projects-not-openable')
  expect(note).toHaveTextContent(
    'You cannot open this project. It may not exist, or you are not a member of it. Ask one of its admins or an organization owner to add you.')
  await user.click(screen.getByRole('button', { name: 'Show my projects' }))
  expect(screen.queryByTestId('projects-not-openable')).toBeNull()
  expect(screen.getByTestId('address')).not.toHaveTextContent('p-gone')
})

it('says nothing about a project that is in the list', async () => {
  renderAt('/projects?project=p-other', [['/projects', <ProjectListView />]])
  await screen.findByTestId('project-members')
  expect(screen.queryByTestId('projects-not-openable')).toBeNull()
})
