import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '@/test/server'
import { demoWorld } from '@/test/handlers'
import { renderAt } from '@/test/routing'
import { fillEditor, mountWorkbench } from '@/test/workbench'
import { CommandPalette } from '@/components/CommandPalette'
import { clearPaletteCache } from '@/lib/paletteSearch'
import { ClassesView } from './ClassesView'
import { VersionsView } from './VersionsView'
import { CHOOSE_PROJECT_SENTENCE, NO_PROJECT_SENTENCE, useProjectsStore } from '@/stores/projectsStore'
import { DEMO_PROJECTS, DEMO_PROJECT_ID } from '@/services/demo/demoWorld'
import type { Project } from '@/services/types'

/**
 * Every page that reads one project's schema, for a person with no project at all and for one who
 * reads several and has chosen none. No catalog is read until a project is chosen, so neither may
 * show a loading state: it would never end. No handler answers the catalog here, so a page that
 * read one anyway fails the test (an unanswered /api call fails it in domSetup).
 */

type Case = 'none' | 'unchosen'
const CASES: Case[] = ['none', 'unchosen']

/** The person's project list as the server answers it, read by the page itself. */
function holding(state: Case) {
  const projects: Project[] = state === 'none' ? [] : DEMO_PROJECTS
  server.use(http.get('/api/projects', () => HttpResponse.json(projects)))
  useProjectsStore.setState({ projects: [], status: 'idle', activeProjectId: null, loadError: null, error: null })
}

beforeEach(() => clearPaletteCache())

vi.setConfig({ testTimeout: 20_000 })

describe('the workbench', () => {
  it('with no project: the no-schema guide whose first step creates one; Run stays and answers the no-schema card', async () => {
    holding('none')
    const user = await mountWorkbench({ waitForClass: false, project: null })
    const guide = await screen.findByTestId('wb-no-schema')
    expect(within(guide).getByTestId('wb-no-schema-project')).toHaveTextContent('Create a project')
    expect(within(guide).getByRole('link', { name: 'Create a project' })).toHaveAttribute('href', '/projects')
    expect(screen.queryByTestId('wb-start-loading')).toBeNull()
    expect(screen.queryByTestId('catalog-loading')).toBeNull()
    expect(screen.getByTestId('catalog-no-project')).toHaveTextContent('you have no project yet')
    expect(screen.getByTestId('wb-schema-chip')).toHaveTextContent('no project yet')
    expect(screen.getByTestId('oql-run')).toBeEnabled()

    fillEditor('SELECT Anything.x FROM Anything')
    await user.click(screen.getByTestId('oql-run'))
    const card = await screen.findByTestId('oql-error')
    expect(card).toHaveAttribute('data-kind', 'no-schema')
    expect(card).toHaveAttribute('data-error-code', 'NO_SCHEMA')
    expect(within(card).getByTestId('oql-error-message')).toHaveTextContent(NO_PROJECT_SENTENCE)
    expect(within(card).getByRole('link', { name: 'Promote a version' })).toHaveAttribute('href', '/versions')
  })

  it('with several and none chosen: one sentence and a chooser; Run is refused with the same sentence', async () => {
    holding('unchosen')
    const user = await mountWorkbench({ waitForClass: false, project: null })
    const notice = await screen.findByTestId('wb-no-project')
    expect(notice).toHaveTextContent(CHOOSE_PROJECT_SENTENCE)
    expect(within(notice).getByRole('link', { name: 'Projects' })).toHaveAttribute('href', '/projects')
    expect(screen.queryByTestId('wb-start-loading')).toBeNull()
    expect(screen.queryByTestId('catalog-loading')).toBeNull()
    expect(screen.getByTestId('wb-schema-chip')).toHaveTextContent('no project chosen')
    expect(screen.getByTestId('oql-run')).toBeEnabled()

    fillEditor('SELECT IPaper.title FROM IPaper')
    await user.click(screen.getByTestId('oql-run'))
    const card = await screen.findByTestId('oql-error')
    expect(card).toHaveAttribute('data-kind', 'no-project')
    expect(card).not.toHaveAttribute('data-error-code')
    expect(within(card).getByTestId('oql-error-message')).toHaveTextContent(CHOOSE_PROJECT_SENTENCE)
    expect(within(card).getByRole('link', { name: 'Projects' })).toHaveAttribute('href', '/projects')
  })

  it('choosing a project in that sentence makes it the working one, and its schema is read', async () => {
    holding('unchosen')
    const user = await mountWorkbench({ waitForClass: false, project: null })
    const notice = await screen.findByTestId('wb-no-project')
    server.use(demoWorld())
    await user.selectOptions(within(notice).getByRole('combobox', { name: 'Project' }), DEMO_PROJECT_ID)
    expect(useProjectsStore.getState().activeProjectId).toBe(DEMO_PROJECT_ID)
    await screen.findByTestId('catalog-class-IPaper', {}, { timeout: 5000 })
    expect(screen.queryByTestId('wb-no-project')).toBeNull()
  })

  it.each(CASES)('the schema map says why it is empty (%s), never that it is loading', async (state) => {
    holding(state)
    const user = await mountWorkbench({ waitForClass: false, project: null })
    await screen.findByTestId('catalog-no-project')
    await user.click(screen.getByTestId('schema-view-map'))
    expect(screen.queryByTestId('catalog-loading')).toBeNull()
    expect(screen.getByTestId('catalog-no-project')).toHaveTextContent(state === 'none' ? 'no project yet' : 'no project is chosen')
  })
})

describe('the schema pages', () => {
  it.each(CASES)('Schema versions (%s)', async (state) => {
    holding(state)
    renderAt('/versions', [['/versions', <VersionsView />]])
    const notice = await screen.findByTestId('versions-no-project')
    await waitFor(() => expect(notice).toHaveAttribute('data-state', state))
    expect(notice).toHaveTextContent(state === 'none' ? 'You have no project yet' : CHOOSE_PROJECT_SENTENCE)
  })

  it.each(CASES)('Integrated classes (%s)', async (state) => {
    holding(state)
    renderAt('/classes', [['/classes', <ClassesView />]])
    const notice = await screen.findByTestId('classes-no-project')
    await waitFor(() => expect(notice).toHaveAttribute('data-state', state))
    expect(notice).toHaveTextContent(state === 'none' ? 'You have no project yet' : CHOOSE_PROJECT_SENTENCE)
  })

  it.each(CASES)('a class page (%s)', async (state) => {
    holding(state)
    renderAt('/classes/IPaper', [['/classes/:name', <ClassesView />]])
    const page = await screen.findByTestId('class-page-state')
    await waitFor(() => expect(within(page).getByTestId('classes-no-project')).toHaveAttribute('data-state', state))
    if (state === 'unchosen') {
      expect(within(page).getByRole('combobox', { name: 'Project' })).toBeVisible()
    } else {
      expect(within(page).getByRole('link', { name: 'Create a project' })).toHaveAttribute('href', '/projects')
    }
  })

  it.each(CASES)('the command palette (%s): the classes are not called loading or failed', async (state) => {
    // The demo answers every other read; the person's own project list answers over it.
    server.use(demoWorld(), http.get('/api/projects/:id/worksheets', () => HttpResponse.json([])))
    holding(state)
    renderAt('/dashboard', [['*', <CommandPalette open onClose={() => {}} />]])
    await waitFor(() => expect(screen.getByTestId('command-palette-status')).not.toHaveTextContent('Searching'), { timeout: 8000 })
    const unsearched = screen.queryByTestId('command-palette-unsearched')
    if (state === 'none') {
      expect(unsearched).toBeNull()
    } else {
      expect(unsearched).toHaveTextContent('the integrated classes (choose a project: each project has a schema of its own)')
    }
  })
})

describe('the wait for the project list ends', () => {
  it('a project list that cannot be read is said, with a way to try again', async () => {
    server.use(http.get('/api/projects', () => HttpResponse.json({ title: 'Down', status: 503, detail: 'restarting' }, { status: 503 })))
    useProjectsStore.setState({ projects: [], status: 'idle', activeProjectId: null, loadError: null, error: null })
    const user = userEvent.setup()
    renderAt('/classes', [['/classes', <ClassesView />]])
    const notice = await screen.findByTestId('classes-no-project')
    await waitFor(() => expect(notice).toHaveAttribute('data-state', 'error'), { timeout: 8000 })
    server.use(http.get('/api/projects', () => HttpResponse.json([])))
    await user.click(within(notice).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.getByTestId('classes-no-project')).toHaveAttribute('data-state', 'none'))
  })

  it('a Run while the project list cannot be read names that failure, not a choice the person may not have', async () => {
    server.use(http.get('/api/projects', () => HttpResponse.json({ title: 'Down', status: 503, detail: 'restarting' }, { status: 503 })))
    useProjectsStore.setState({ projects: [], status: 'idle', activeProjectId: null, loadError: null, error: null })
    const user = await mountWorkbench({ waitForClass: false, project: null })
    await waitFor(() => expect(screen.getByTestId('wb-no-project')).toHaveAttribute('data-state', 'error'), { timeout: 8000 })
    fillEditor('SELECT IPaper.title FROM IPaper')
    await user.click(screen.getByTestId('oql-run'))
    const card = await screen.findByTestId('oql-error', {}, { timeout: 8000 })
    expect(card).not.toHaveAttribute('data-kind', 'no-project')
    expect(within(card).getByTestId('oql-error-message')).not.toHaveTextContent(CHOOSE_PROJECT_SENTENCE)
    expect(card).toHaveTextContent('restarting')
  })
})
