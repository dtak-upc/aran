import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '@/test/server'
import { demoWorld, topBarProbes } from '@/test/handlers'
import { renderAt } from '@/test/routing'
import { useProjectsStore } from '@/stores/projectsStore'
import { DEMO_PROJECT, DEMO_VIEWER_PROJECT } from '@/services/demo/demoWorld'
import type { Project } from '@/services/types'
import { ProjectListView } from './ProjectListView'
import { SchemaProjectNotice } from '@/components/SchemaProjectNotice'
import { SaveAsProductDialog } from '@/components/SaveAsProductDialog'
import { ReadOnlyProjectsNote } from '@/components/ReadOnlyNote'
import { AppLayout } from '@/layouts/AppLayout'
import { useAuthStore } from '@/stores/authStore'
import type { Me } from '@/services/types'

/**
 * A project's name is a label, and two projects of an organization may share one. Wherever a
 * person picks between projects, a shared name carries the project's handle, which is unique.
 */
const TWIN: Project = { ...DEMO_VIEWER_PROJECT, id: '00000000-0000-4000-8000-00000000aaaa', name: DEMO_PROJECT.name, handle: `${DEMO_PROJECT.handle}_2` }
const PROJECTS: Project[] = [DEMO_PROJECT, TWIN, DEMO_VIEWER_PROJECT]

function stand(activeProjectId: string | null) {
  server.use(http.get('/api/projects', () => HttpResponse.json(PROJECTS)), demoWorld())
  useProjectsStore.setState({ projects: PROJECTS, status: 'ready', activeProjectId, loadError: null, error: null })
}

describe('two projects of one name', () => {
  it('the Projects list shows the handle beside each, and beside no other name', async () => {
    stand(DEMO_PROJECT.id)
    renderAt('/projects', [['/projects', <ProjectListView />]])
    expect(await screen.findByTestId(`projects-handle-${DEMO_PROJECT.id}`)).toHaveTextContent(DEMO_PROJECT.handle!)
    expect(screen.getByTestId(`projects-handle-${TWIN.id}`)).toHaveTextContent(TWIN.handle!)
    expect(screen.queryByTestId(`projects-handle-${DEMO_VIEWER_PROJECT.id}`)).toBeNull()
  })

  it('the project picker of a schema page names each by its handle too', async () => {
    stand(null)
    renderAt('/oql', [['/oql', <SchemaProjectNotice project={{ state: 'unchosen' }} testId="notice" />]])
    const options = (await screen.findAllByRole('option')).map((o) => o.textContent)
    expect(options).toContain(`${DEMO_PROJECT.name} · ${DEMO_PROJECT.handle}`)
    expect(options).toContain(`${TWIN.name} · ${TWIN.handle} (viewer)`)
    expect(options.some((o) => o?.startsWith(DEMO_VIEWER_PROJECT.name) && !o.includes('·'))).toBe(true)
  })

  it('the create form says a name is already in the list, and still creates the project', async () => {
    stand(DEMO_PROJECT.id)
    let posted: unknown = null
    server.use(http.post('/api/projects', async ({ request }) => {
      posted = await request.json()
      return HttpResponse.json({ ...TWIN, id: '00000000-0000-4000-8000-00000000bbbb', handle: `${DEMO_PROJECT.handle}_3`, myRole: 'ADMIN' }, { status: 201 })
    }))
    const user = userEvent.setup()
    renderAt('/projects', [['/projects', <ProjectListView />]])
    await user.click(await screen.findByTestId('projects-new-button'))
    const name = screen.getByTestId('projects-name-input')
    await user.type(name, 'Something new')
    expect(screen.queryByTestId('projects-name-in-use')).toBeNull()
    await user.clear(name)
    await user.type(name, DEMO_PROJECT.name.toUpperCase())
    const note = screen.getByTestId('projects-name-in-use')
    expect(note).toHaveTextContent('You already have a project with this name.')
    expect(name).toHaveAttribute('aria-describedby', note.id)
    await user.click(screen.getByTestId('projects-submit'))
    await screen.findByTestId(`projects-handle-00000000-0000-4000-8000-00000000bbbb`)
    expect(posted).toMatchObject({ name: DEMO_PROJECT.name.toUpperCase() })
  })

  it('the top bar crumb says which of the two a schema page is about', async () => {
    stand(TWIN.id)
    server.use(...topBarProbes())
    useAuthStore.setState({ me: { userId: 'u', displayName: 'Ada Lovelace', email: 'ada@example.com' } as Me })
    render(
      <MemoryRouter initialEntries={['/versions']}>
        <Routes><Route path="/versions" element={<AppLayout><p>versions body</p></AppLayout>} /></Routes>
      </MemoryRouter>,
    )
    const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' })
    expect(within(crumbs).getByRole('link', { name: `${TWIN.name} · ${TWIN.handle}` })).toBeInTheDocument()
  })

  it('a chooser given only the projects a person may change still compares names over all they read', () => {
    stand(DEMO_PROJECT.id)
    // The twin is read-only here, so the dialog is handed the first project alone.
    render(
      <MemoryRouter>
        <SaveAsProductDialog
          projects={[DEMO_PROJECT]} projectId={DEMO_PROJECT.id} onProjectIdChange={() => {}}
          name="papers" onNameChange={() => {}} description="" onDescriptionChange={() => {}}
          accessMode="MATERIALIZED" onAccessModeChange={() => {}} schemaVersionNumber={3}
          saving={false} error={null} savedId={null} onSave={() => {}} onClose={() => {}}
          definition="SELECT Paper.title FROM Paper"
        />
      </MemoryRouter>,
    )
    expect(screen.getByRole('option', { name: `${DEMO_PROJECT.name} · ${DEMO_PROJECT.handle}` })).toBeInTheDocument()
  })

  it('a read-only note names its project with the handle', () => {
    stand(DEMO_PROJECT.id)
    render(<ReadOnlyProjectsNote idPrefix="t" projectIds={[TWIN.id]} />)
    expect(screen.getByText(new RegExp(`^${TWIN.name} · ${TWIN.handle}: `))).toBeInTheDocument()
  })
})
