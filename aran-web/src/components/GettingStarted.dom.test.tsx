import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { GettingStarted } from './GettingStarted'
import { orientation } from '@/lib/orientation'
import useProjectsStore from '@/stores/projectsStore'
import { summaryFixture } from '@/test/summary'
import { Address } from '@/test/Address'

/**
 * Following a setup step opens its page with the person's project preselected (UI audit J1-F2:
 * "each step deep-linked with the project preselected"): the repository, dataset and Alignments
 * pages read the working project from the shared store, so the step makes it the working one before
 * it navigates. Creating the first project is not inside a project, so it leaves the choice alone.
 */

const guide = (over: Parameters<typeof summaryFixture>[0]) => orientation(summaryFixture(over), 'p-papers')

function renderPanel(over: Parameters<typeof summaryFixture>[0], projectId: string | null) {
  return render(
    <MemoryRouter initialEntries={['/dashboard']}>
      <Routes>
        <Route path="*" element={<><GettingStarted guide={guide(over)} projectId={projectId} /><Address /></>} />
      </Routes>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  localStorage.clear()
  useProjectsStore.setState({ activeProjectId: null })
})

describe('GettingStarted — the project is preselected', () => {
  it('the primary action of a step in a project makes the project the working one, then opens its page', async () => {
    const user = userEvent.setup()
    renderPanel({ projects: 2 }, 'p-papers')

    await user.click(screen.getByRole('button', { name: 'Register a repository' }))

    expect(useProjectsStore.getState().activeProjectId).toBe('p-papers')
    expect(screen.getByTestId('address')).toHaveTextContent('/repositories')
  })

  it('so does the quiet link of a later step', async () => {
    const user = userEvent.setup()
    renderPanel({ projects: 1, repositories: 1, datasets: 1, readyDatasets: 1 }, 'p-papers')

    await user.click(screen.getByRole('link', { name: 'Open the workbench' }))

    expect(useProjectsStore.getState().activeProjectId).toBe('p-papers')
    expect(screen.getByTestId('address')).toHaveTextContent('/oql')
  })

  it('creating the first project selects nothing: there is none to select', async () => {
    const user = userEvent.setup()
    renderPanel({}, null)

    await user.click(screen.getByRole('button', { name: 'Create project' }))

    expect(useProjectsStore.getState().activeProjectId).toBeNull()
    expect(screen.getByTestId('address')).toHaveTextContent('/projects')
  })

  it('a step that is not in a project does not overwrite the choice with another project', async () => {
    const user = userEvent.setup()
    useProjectsStore.setState({ activeProjectId: 'p-finance' })
    renderPanel({}, 'p-papers')

    await user.click(screen.getByRole('button', { name: 'Create project' }))

    expect(useProjectsStore.getState().activeProjectId).toBe('p-finance')
  })

  it('the checklist says how many steps there are, ticked from the server counts', () => {
    renderPanel({ projects: 1, repositories: 1, datasets: 2, readyDatasets: 2, enrolledDatasets: 2 }, 'p')

    expect(screen.getByText('step 5 of 8')).toBeInTheDocument()
    expect(screen.getByText('2 of 2 enrolled in the integration model.')).toBeInTheDocument()
  })
})
