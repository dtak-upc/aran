import { describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SourcesStage } from './SourcesStage'
import { ReadOnlyContext } from '@/hooks/useProjectPermissions'

/**
 * The Enroll list is the design system's Table: its rows are walked from each row's Browse,
 * its datasets sort by name, and the order it is given — the project's datasets, then the enrolled
 * ones the project's list does not show — is the order it shows until a heading is pressed.
 */

const datasets = [
  { id: 'd1', repositoryId: 'r1', name: 'researchers', repoName: 'uploads' },
  { id: 'd2', repositoryId: 'r1', name: 'acm', repoName: 'uploads' },
  { id: 'd3', repositoryId: 'r2', name: 'orders', repoName: 'warehouse' },
] as Parameters<typeof SourcesStage>[0]['datasets']

function renderStage(onBrowse = vi.fn()) {
  render(
    <SourcesStage datasets={datasets}
      sources={[
        { id: 's1', datasetId: 'd2', classIri: 'http://x/c', wrapperSql: 'SELECT 1', wrapperEdited: false },
        // Enrolled from another project: listed after the project's own, under its id.
        { id: 's2', datasetId: 'zz-other-project', classIri: 'http://x/o', wrapperSql: 'SELECT 1', wrapperEdited: false },
      ]}
      enrolling={new Set()} onEnrol={() => {}} onRemove={() => {}} onBrowse={onBrowse}
      modelError={null} modelRead actionError={null} listState="pick"
      selected={new Set()} onSelectedChange={() => {}} enrolRun={null} enrollingMany={false}
      onEnrolSelected={() => {}} onOpenCompile={() => {}} />,
  )
  return within(screen.getByRole('table', { name: /whether this model compiles them/ }))
}

const order = (table: ReturnType<typeof renderStage>) =>
  table.getAllByRole('row').slice(1).map((r) => r.getAttribute('data-testid'))

describe('Enroll — the datasets list on the shared Table', () => {
  it('keeps the order it is given until a heading is pressed, then sorts by dataset name', async () => {
    const user = userEvent.setup()
    const table = renderStage()
    expect(order(table)).toEqual([
      'align-sources-row-researchers', 'align-sources-row-acm', 'align-sources-row-orders', 'align-sources-row-zz-other',
    ])
    await user.click(table.getByRole('button', { name: /Dataset/ }))
    expect(table.getByRole('columnheader', { name: /Dataset/ })).toHaveAttribute('aria-sort', 'ascending')
    expect(order(table)).toEqual([
      'align-sources-row-acm', 'align-sources-row-orders', 'align-sources-row-researchers', 'align-sources-row-zz-other',
    ])
  })

  it('walks the rows from each row\'s Browse with the arrow keys, Home and End', async () => {
    const user = userEvent.setup()
    const onBrowse = vi.fn()
    const table = renderStage(onBrowse)
    const browse = (name: string) => table.getByRole('button', { name: `Browse ${name} in Align` })
    browse('researchers').focus()
    await user.keyboard('{ArrowDown}')
    expect(browse('acm')).toHaveFocus()
    // From the row's other action too.
    table.getByRole('button', { name: 'Remove acm from this model' }).focus()
    await user.keyboard('{ArrowDown}')
    expect(browse('orders')).toHaveFocus()
    await user.keyboard('{End}')
    expect(browse('zz-other')).toHaveFocus()
    await user.keyboard('{Home}')
    expect(browse('researchers')).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(onBrowse).toHaveBeenCalledWith('d1')
  })

  it('keeps the actions in view: the actions column is pinned and named for a screen reader', () => {
    const table = renderStage()
    expect(table.getByRole('columnheader', { name: 'Actions' })).toHaveClass('sticky', 'right-0')
    expect(table.getByTestId('align-sources-row-acm')).toHaveAttribute('data-enrolled', 'true')
    expect(table.getByTestId('align-sources-row-orders')).not.toHaveAttribute('data-enrolled')
  })
})

describe('Enroll — ticking several datasets', () => {
  const many = [
    { id: 'd1', repositoryId: 'r1', name: 'researchers', repoName: 'uploads', bootstrapStatus: 'READY' },
    { id: 'd2', repositoryId: 'r1', name: 'acm', repoName: 'uploads', bootstrapStatus: 'READY' },
    { id: 'd3', repositoryId: 'r2', name: 'orders', repoName: 'warehouse', bootstrapStatus: 'DRIFTED' },
    { id: 'd4', repositoryId: 'r2', name: 'items', repoName: 'warehouse', bootstrapStatus: 'RUNNING' },
  ] as Parameters<typeof SourcesStage>[0]['datasets']

  /** The stage with its selection held as the view holds it. */
  function Held({ onEnrolSelected = vi.fn(), ...extra }: Partial<Parameters<typeof SourcesStage>[0]>) {
    const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
    return (
      <SourcesStage datasets={many}
        sources={[{ id: 's1', datasetId: 'd2', classIri: 'http://x/c', wrapperSql: 'SELECT 1', wrapperEdited: false }]}
        enrolling={new Set()} onEnrol={() => {}} onRemove={() => {}} onBrowse={() => {}}
        modelError={null} modelRead actionError={null} listState="pick"
        selected={selected} onSelectedChange={setSelected} enrolRun={null} enrollingMany={false}
        onEnrolSelected={onEnrolSelected} onOpenCompile={() => {}} {...extra} />
    )
  }

  const box = (name: string) => screen.getByRole('checkbox', { name: `Select ${name}` })

  it('ticks nothing for the person, and enrolls what was ticked, in the list\'s order', async () => {
    const user = userEvent.setup()
    const onEnrolSelected = vi.fn()
    render(<Held onEnrolSelected={onEnrolSelected} />)

    expect(screen.getAllByRole('checkbox').filter((b) => (b as HTMLInputElement).checked)).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Enroll selected (0)' })).toBeDisabled()

    await user.click(box('orders'))
    await user.click(box('researchers'))
    await user.click(screen.getByRole('button', { name: 'Enroll selected (2)' }))
    expect(onEnrolSelected).toHaveBeenCalledWith(['d1', 'd3'])
  })

  it('a box is offered only for a dataset not enrolled whose bootstrap left a schema, and a refused one says why', () => {
    render(<Held />)
    expect(box('researchers')).toBeEnabled()
    expect(box('orders')).toBeEnabled()
    expect(box('acm')).toBeDisabled()
    expect(box('acm')).toHaveAccessibleDescription('Already enrolled in this model.')
    expect(box('items')).toBeDisabled()
    expect(box('items')).toHaveAccessibleDescription('No schema yet: its bootstrap has not finished or failed.')
  })

  it('select all ticks every dataset ready to enroll, and a second press clears them', async () => {
    const user = userEvent.setup()
    render(<Held />)
    const all = screen.getByRole('checkbox', { name: 'All 2 ready to enroll' })

    await user.click(box('orders'))
    expect(all).toHaveProperty('indeterminate', true)
    await user.click(all)
    expect(box('researchers')).toBeChecked()
    expect(box('orders')).toBeChecked()
    expect(box('items')).not.toBeChecked()
    expect(screen.getByRole('button', { name: 'Enroll selected (2)' })).toBeEnabled()
    await user.click(all)
    expect(screen.getByRole('button', { name: 'Enroll selected (0)' })).toBeDisabled()
  })

  it('a read-only project shows the boxes and the button disabled, pointing at the sentence that says why', () => {
    render(
      <ReadOnlyContext.Provider value={{ reason: 'You can read this project but not change it.', noteId: 'note' }}>
        <p id="note">You can read this project but not change it.</p>
        <Held />
      </ReadOnlyContext.Provider>,
    )
    for (const control of [box('researchers'), screen.getByRole('checkbox', { name: /^All 2/ }),
      screen.getByRole('button', { name: /Enroll selected/ })]) {
      expect(control).toBeDisabled()
      expect(control).toHaveAccessibleDescription('You can read this project but not change it.')
    }
  })

  it('a model that could not be read offers no selection: an unread model is not "not enrolled"', () => {
    render(<Held modelError="model store down" />)
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByRole('button', { name: /Enroll selected/ })).toBeNull()
  })

  it('shows one line per dataset of a run, and the next step once one is enrolled', async () => {
    const user = userEvent.setup()
    const onOpenCompile = vi.fn()
    render(<Held onOpenCompile={onOpenCompile} enrolRun={[
      { datasetId: 'd1', name: 'researchers', status: 'enrolled', classes: 2 },
      { datasetId: 'd3', name: 'orders', status: 'failed', message: 'has no schema yet: its bootstrap has not finished or failed.' },
    ]} />)

    const results = screen.getByTestId('align-enrol-results')
    expect(within(results).getByTestId('align-enrol-result-researchers')).toHaveTextContent('researchers— enrolled, 2 source classes')
    expect(within(results).getByTestId('align-enrol-result-orders'))
      .toHaveTextContent('orders— has no schema yet: its bootstrap has not finished or failed.')
    expect(within(results).getByRole('status'))
      .toHaveTextContent('1 enrolled, 1 failed. A rebuild compiles the enrolled ones: open Compile · Promote.')
    await user.click(within(results).getByRole('button', { name: 'Compile · Promote' }))
    expect(onOpenCompile).toHaveBeenCalled()
  })
})

describe('Enroll — whether the active schema holds each dataset yet', () => {
  it('appends the version that reads it, or that the active schema does not hold it yet, to the enrolment', () => {
    const reach = (state: string, versionNumber: number | null = null) =>
      ({ state, versionNumber, draftVersionNumber: null, classes: [] })
    render(
      <SourcesStage
        datasets={[
          { id: 'd1', repositoryId: 'r1', name: 'researchers', repoName: 'uploads', reach: reach('LIVE', 3) },
          { id: 'd2', repositoryId: 'r1', name: 'acm', repoName: 'uploads', reach: reach('NOT_COMPILED') },
          { id: 'd3', repositoryId: 'r1', name: 'orders', repoName: 'uploads', reach: reach('UNKNOWN') },
          { id: 'd4', repositoryId: 'r1', name: 'trials', repoName: 'uploads' },
        ] as Parameters<typeof SourcesStage>[0]['datasets']}
        sources={[
          { id: 's1', datasetId: 'd1', classIri: 'http://x/r', wrapperSql: 'SELECT 1', wrapperEdited: false },
          { id: 's2', datasetId: 'd2', classIri: 'http://x/a', wrapperSql: 'SELECT 1', wrapperEdited: false },
        ]}
        enrolling={new Set()} onEnrol={() => {}} onRemove={() => {}} onBrowse={() => {}}
        modelError={null} modelRead actionError={null} listState="pick"
        selected={new Set()} onSelectedChange={() => {}} enrolRun={null} enrollingMany={false}
        onEnrolSelected={() => {}} onOpenCompile={() => {}} />,
    )
    const row = (name: string) => screen.getByTestId(`align-sources-row-${name}`)
    expect(row('researchers')).toHaveTextContent('Enrolled — 1 source class · in v3')
    // Enrolling changes nothing queries read until a rebuild is promoted.
    expect(row('acm')).toHaveTextContent('Enrolled — 1 source class · not in the active schema yet')
    // Not checked, or not said by the server: nothing is claimed.
    expect(within(row('orders')).queryByTestId('align-sources-active-orders')).toBeNull()
    expect(within(row('trials')).queryByTestId('align-sources-active-trials')).toBeNull()
    expect(row('trials')).toHaveTextContent('Not enrolled')
  })
})
