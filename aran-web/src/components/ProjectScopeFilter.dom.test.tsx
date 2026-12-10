import { beforeEach, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { useProjectsStore } from '@/stores/projectsStore'
import type { Project } from '@/services/types'
import { useProjectScope } from '@/hooks/useProjectScope'
import { ProjectScopeFilter } from './ProjectScopeFilter'

const PROJECTS = [
  { id: 'p-1', name: 'papers', handle: 'papers' },
  { id: 'p-2', name: 'sales', handle: 'sales' },
] as Project[]

function Probe() {
  return <span data-testid="kept">{useProjectScope().projectId ?? 'every project'}</span>
}

function show(at = '/datasets') {
  render(<MemoryRouter initialEntries={[at]}><ProjectScopeFilter noun="datasets" testIdPrefix="datasets" /><Probe /></MemoryRouter>)
}

beforeEach(() => {
  useProjectsStore.setState({ projects: PROJECTS, status: 'ready', activeProjectId: 'p-1' })
})

it('a list keeps the working project\'s rows by default, and every project\'s on "All projects"', async () => {
  show()
  expect(screen.getByTestId('kept').textContent).toBe('p-1')
  expect(screen.getByRole('button', { name: 'papers' }).getAttribute('aria-pressed')).toBe('true')

  await userEvent.click(screen.getByRole('button', { name: 'All projects' }))
  expect(screen.getByTestId('kept').textContent).toBe('every project')
})

it('the address keeps the choice: ?scope=all is every project', () => {
  show('/datasets?scope=all')
  expect(screen.getByTestId('kept').textContent).toBe('every project')
})

it('with no working project the list is every project\'s and there is nothing to switch', () => {
  useProjectsStore.setState({ activeProjectId: null })
  show()
  expect(screen.getByTestId('kept').textContent).toBe('every project')
  expect(screen.queryByRole('group')).toBeNull()
})
