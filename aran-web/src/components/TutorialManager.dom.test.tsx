import { beforeEach, describe, expect, it, vi } from 'vitest'
import { waitFor } from '@testing-library/react'
import type { Config } from 'driver.js'
import { renderAt } from '@/test/routing'
import { signIn } from '@/test/owner'
import { useProjectsStore } from '@/stores/projectsStore'
import { useTutorialStore } from '@/stores/useTutorialStore'
import { TutorialManager } from './TutorialManager'
import type { Project } from '@/services/types'

/**
 * Which of Home's tours a person gets is decided by the projects store at start: the five steps
 * about the demo world make no sense to someone with no project, who gets the one step pointing at
 * the setup checklist. driver.js is replaced so the test reads the steps it was handed.
 */

const driven = vi.hoisted(() => [] as Config[])
vi.mock('driver.js', () => ({
  driver: (config: Config) => {
    driven.push(config)
    return { drive: () => {}, destroy: () => {} }
  },
}))
vi.mock('driver.js/dist/driver.css', () => ({}))

const PROJECT: Project = {
  id: 'p1', tenantId: 't', name: 'papers', description: '', createdBy: 'u', createdAt: '',
  color: '#123456', privacy: 'PRIVATE', status: 'ACTIVE', progress: 0, myRole: 'ADMIN', handle: 'papers',
}

const replayHomeTour = () => {
  useTutorialStore.setState({ manualTrigger: 'dashboard' })
  renderAt('/dashboard', [['/dashboard', <><div id="tour-dashboard-setup" /><TutorialManager /></>]])
}

const titles = () => (driven.at(-1)?.steps ?? []).map((s) => s.popover?.title)

beforeEach(() => {
  driven.length = 0
  signIn()
})

describe('Home\'s tour', () => {
  it('is the one step to the setup checklist when the workspace has no project', async () => {
    useProjectsStore.setState({ projects: [], status: 'ready' })
    replayHomeTour()
    await waitFor(() => expect(driven).toHaveLength(1))
    expect(titles()).toEqual(['Set up your workspace'])
  })

  it('narrates the worked example once a project exists', async () => {
    useProjectsStore.setState({ projects: [PROJECT], status: 'ready' })
    replayHomeTour()
    await waitFor(() => expect(driven).toHaveLength(1))
    expect(titles()).not.toContain('Set up your workspace')
    expect(titles().length).toBeGreaterThan(1)
  })
})
