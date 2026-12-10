import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { GettingStarted } from './GettingStarted'
import { orientation } from '@/lib/orientation'
import type { DashboardSummary } from '@/services/types'
import { summaryFixture } from '@/test/summary'

const summary = (over: Partial<DashboardSummary>): DashboardSummary => summaryFixture(over)
const render = (s: DashboardSummary) =>
  renderToStaticMarkup(<MemoryRouter><GettingStarted guide={orientation(s, s.projects > 0 ? 'p1' : null)} /></MemoryRouter>)

/** The rendered panel — the `ui1-soft-ui` spec clicks its one primary button by name. */
describe('GettingStarted (J1-F2, J1-F3)', () => {
  it('an empty tenant\'s one primary button is "Create project" — not "Register a repository"', () => {
    const html = render(summary({}))
    const buttons = html.match(/<button[^>]*>[^<]*<\/button>/g) ?? []
    expect(buttons).toHaveLength(1)
    expect(buttons[0]).toContain('Create project')
    expect(html).toContain('step 1 of 8')
    expect(html).toContain('data-testid="dashboard-getting-started"')
  })

  it('is gone once the project\'s schema is promoted', () => {
    expect(render(summary({ projects: 1, projectSchemas: [{ projectId: 'p1', activeSchemaVersion: 2, draftSchemaVersion: null }] }))).toBe('')
  })

  it('with no project chosen, says so above the steps', () => {
    const html = renderToStaticMarkup(<MemoryRouter><GettingStarted guide={orientation(summary({ projects: 2 }), null)} /></MemoryRouter>)
    expect(html).toContain('data-testid="dashboard-getting-started-note"')
    expect(html).toContain('No project is chosen: each project has a schema of its own.')
  })
})
