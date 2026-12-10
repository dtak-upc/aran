import { describe, expect, it } from 'vitest'
import { NO_PROJECT_CHOSEN_NOTE, orientation as orientationOf } from './orientation'
import type { DashboardSummary } from '@/services/types'
import { summaryFixture } from '@/test/summary'

const summary = (over: Partial<DashboardSummary>): DashboardSummary => summaryFixture(over)
/** The project the person works in; each project numbers its own versions. */
const P = 'p1'
const schemas = (active: number | null, draft: number | null) => ({ projectSchemas: [{ projectId: P, activeSchemaVersion: active, draftSchemaVersion: draft }] })
const orientation = (s: DashboardSummary) => orientationOf(s, s.projects > 0 ? P : null)

describe('first-run orientation (UI audit J1-F2, J1-F3)', () => {
  it('an empty tenant starts at something it can do: create a project', () => {
    const o = orientation(summary({}))
    expect(o.show).toBe(true)
    expect(o.current).toBe(0)
    expect(o.primary).toEqual({ label: 'Create project', to: '/projects', state: { create: true } })
    expect(o.steps.map((s) => s.key)).toEqual(['project', 'repository', 'dataset', 'enrol', 'align', 'compile', 'promote', 'query'])
  })

  it('ticks each step off a real count and moves the one primary action along', () => {
    expect(orientation(summary({ projects: 1 })).primary?.label).toBe('Register a repository')
    // One empty repository used to make the whole panel vanish with no next step.
    expect(orientation(summary({ projects: 1, repositories: 1 })).primary?.label).toBe('Add datasets')
    expect(orientation(summary({ projects: 1, repositories: 1, datasets: 2, readyDatasets: 2 })).primary?.label)
      .toBe('Open Alignments')
  })

  it('J1-F2 in full: enrol, align and compile are three steps, each ticked from what the server counts', () => {
    const base = { projects: 1, repositories: 1, datasets: 2, readyDatasets: 2 }
    const at = (over: Partial<DashboardSummary>) => {
      const o = orientation(summary({ ...base, ...over }))
      return o.steps[o.current].key
    }
    expect(at({})).toBe('enrol')
    expect(at({ enrolledDatasets: 2 })).toBe('align')
    expect(at({ enrolledDatasets: 2, acceptedAlignments: 3 })).toBe('compile')
    expect(at({ enrolledDatasets: 2, acceptedAlignments: 3, ...schemas(null, 1) })).toBe('promote')
    // The counts show on the steps they tick.
    const done = orientation(summary({ ...base, enrolledDatasets: 1, acceptedAlignments: 3 }))
    expect(done.steps.find((s) => s.key === 'enrol')?.detail).toBe('1 of 2 enrolled in the integration model.')
    expect(done.steps.find((s) => s.key === 'align')?.detail).toBe('3 accepted so far.')
  })

  it('the enrol step names the gesture Alignments really has, and opens that stage (review of C5)', () => {
    const enrol = orientation(summary({ projects: 1, repositories: 1, datasets: 2, readyDatasets: 2 })).steps.find((s) => s.key === 'enrol')
    expect(enrol?.detail).toBe('Choose which datasets feed the integrated schema: in Alignments › Enroll, press “Enroll” on a dataset’s row.')
    expect(enrol?.link).toEqual({ label: 'Open Alignments', to: '/alignments?stage=sources' })
  })

  it('the dataset step counts ready datasets in the word their status uses, not "bootstrapped"', () => {
    const step = orientation(summary({ projects: 1, repositories: 1, datasets: 2, readyDatasets: 1 })).steps.find((s) => s.key === 'dataset')
    expect(step?.detail).toBe('1 of 2 ready: Aran reads its schema when it lands.')
  })

  it('the review, compile and promote steps open the Alignments stage that does each', () => {
    const links = Object.fromEntries(orientation(summary({ projects: 1, repositories: 1, datasets: 2, readyDatasets: 2 })).steps.map((s) => [s.key, s.link.to]))
    expect(links.align).toBe('/alignments?stage=review')
    expect(links.compile).toBe('/alignments?stage=compile')
    expect(links.promote).toBe('/alignments?stage=compile')
  })

  it('a compiled schema needs no accepted alignment: a single source never gets stuck at "Review alignments"', () => {
    const o = orientation(summary({ projects: 1, repositories: 1, datasets: 1, readyDatasets: 1, ...schemas(null, 1) }))
    expect(o.steps.filter((s) => s.done).map((s) => s.key)).toEqual(['project', 'repository', 'dataset', 'enrol', 'align', 'compile'])
    expect(o.steps[o.current].key).toBe('promote')
  })

  it('every step inside a project says so, so the page it opens has that project selected; creating the first one is not', () => {
    const o = orientation(summary({}))
    expect(o.steps.filter((s) => !s.inProject).map((s) => s.key)).toEqual(['project'])
  })

  it('a compiled draft makes the next step "Promote vN", and its button says it only opens the page', () => {
    const o = orientation(summary({ projects: 1, repositories: 1, datasets: 2, readyDatasets: 2, ...schemas(null, 4) }))
    expect(o.steps[o.current].key).toBe('promote')
    expect(o.steps[o.current].title).toBe('Promote v4')
    // The button navigates; promoting is a tenant-wide act it must not appear to perform (J4-F1).
    expect(o.primary).toEqual({ label: 'Open Alignments to promote v4', to: '/alignments?stage=compile' })
  })

  it('once the project\'s schema is promoted the setup list is gone', () => {
    expect(orientation(summary({ projects: 2, repositories: 1, datasets: 3, ...schemas(3, null) })).show).toBe(false)
  })

  it('reads the project the person works in, never another project\'s versions', () => {
    // p2 has v5 promoted and v6 waiting; p1, the one worked in, has nothing compiled.
    const s = summary({
      projects: 2, repositories: 1, datasets: 2, readyDatasets: 2,
      projectSchemas: [
        { projectId: 'p2', activeSchemaVersion: 5, draftSchemaVersion: 6 },
        { projectId: P, activeSchemaVersion: null, draftSchemaVersion: null },
      ],
    })
    const o = orientationOf(s, P)
    expect(o.show).toBe(true)
    expect(o.steps.find((step) => step.key === 'compile')?.done).toBe(false)
    expect(o.steps.find((step) => step.key === 'promote')?.title).toBe('Promote the schema')
    expect(orientationOf(s, 'p2').show).toBe(false)
  })

  it('with projects and none chosen, the list stays and says why it cannot tell', () => {
    const o = orientationOf(summary({ projects: 2, repositories: 1, datasets: 2, ...schemas(3, null) }), null)
    expect(o.show).toBe(true)
    expect(o.note).toBe(NO_PROJECT_CHOSEN_NOTE)
    expect(JSON.stringify(o)).not.toMatch(/unlocks/)
  })

  it('a person with no project starts at creating one, with no note', () => {
    const o = orientationOf(summary({}), null)
    expect(o.steps[o.current].key).toBe('project')
    expect(o.note).toBeNull()
  })
})
