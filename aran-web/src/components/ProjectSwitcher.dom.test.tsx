import { beforeEach, expect, it } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { server } from '@/test/server'
import { queryClient } from '@/services/queryClient'
import { useProjectsStore } from '@/stores/projectsStore'
import type { Project } from '@/services/types'
import { ProjectSwitcher } from './ProjectSwitcher'

const project = (id: string, name: string, myRole: Project['myRole'], handle = name): Project => ({
  id, name, handle, myRole, tenantId: 't', description: '', createdBy: 'u',
  createdAt: '2026-12-01T00:00:00Z', color: '#000', privacy: 'PRIVATE', status: 'ACTIVE', progress: 0,
} as Project)

const PAPERS = project('p-1', 'papers', 'ADMIN')
const SALES = project('p-2', 'sales', 'OWNER_NOT_MEMBER')

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>
}

function show(projects: Project[]) {
  server.use(http.get('/api/projects', () => HttpResponse.json(projects)))
  render(<MemoryRouter initialEntries={['/versions']}><ProjectSwitcher /><Where /></MemoryRouter>)
}

beforeEach(() => {
  queryClient.clear()
  useProjectsStore.setState({ projects: [], status: 'idle', loading: false, activeProjectId: null })
})

it('with several projects and none chosen it asks for one, and choosing keeps the page', async () => {
  show([PAPERS, SALES])
  const trigger = await screen.findByRole('button', { name: 'Choose a working project' })
  await userEvent.click(trigger)
  await userEvent.click(screen.getByRole('menuitem', { name: /sales/ }))

  expect(useProjectsStore.getState().activeProjectId).toBe('p-2')
  expect(screen.getByRole('button', { name: 'Working project: sales. Change project' })).toBeTruthy()
  expect(screen.getByTestId('where').textContent).toBe('/versions')
})

it('names the working project and marks it, with each project\'s standing, in the menu', async () => {
  useProjectsStore.setState({ activeProjectId: 'p-1' })
  show([PAPERS, SALES])
  await userEvent.click(await screen.findByRole('button', { name: 'Working project: papers. Change project' }))

  expect(screen.getByTestId('project-switcher-item-p-1').textContent).toContain('Working project · Admin')
  expect(screen.getByTestId('project-switcher-item-p-2').textContent).toContain('Not a member')
})

it('two projects of one name are told apart by their handles', async () => {
  show([project('p-1', 'papers', 'ADMIN', 'papers'), project('p-3', 'papers', 'VIEWER', 'papers_2')])
  await userEvent.click(await screen.findByRole('button', { name: 'Choose a working project' }))

  expect(screen.getByRole('menuitem', { name: /papers · papers_2/ })).toBeTruthy()
})

it('"All projects…" goes to the Projects page', async () => {
  useProjectsStore.setState({ activeProjectId: 'p-1' })
  show([PAPERS])
  await userEvent.click(await screen.findByTestId('project-switcher'))
  await userEvent.click(screen.getByRole('menuitem', { name: 'All projects…' }))

  await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/projects'))
})
