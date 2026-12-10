import { describe, expect, it } from 'vitest'
import { WORKSPACE_NAV } from './navigation'
import { routeMeta } from './routes'

/**
 * The rail and the command palette are one list of workspace pages, named by the route table so
 * a page's link, its palette entry and its own heading say the same name.
 */
describe('the workspace destinations', () => {
  it('are the pipeline in order, each named by its route title', () => {
    expect(WORKSPACE_NAV.map((d) => [d.group, d.label])).toEqual([
      [null, 'Home'], [null, 'Projects'], [null, 'Activity'],
      ['Connect', 'Repositories'], ['Connect', 'Datasets'],
      ['Integrate', 'Alignments'], ['Integrate', 'Schema versions'], ['Integrate', 'Integrated classes'],
      ['Consume', 'Data products'], ['Consume', 'Query workbench'],
    ])
    for (const d of WORKSPACE_NAV) expect(routeMeta(d.to)?.title).toBe(d.label)
  })
})
