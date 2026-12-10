import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DatasetOverviewTab } from './DatasetOverviewTab'
import type { AggregatedDataset } from './types'

/**
 * The Overview's source schema is the design system's Table (V92(c)): it keeps the order the
 * schema is read in until a heading is pressed, and a property's IRI is on that property's hover.
 */

const DATASET: AggregatedDataset = {
  id: 'ds-1', repositoryId: 'repo-1', name: 'acm', description: '', snapshotId: 'snap-1',
  bootstrapStatus: 'READY',
  idx: '01', projectName: 'P', projectColor: '#000', repoName: 'files', repoType: 'FILE_SYSTEM', projectId: 'p-1',
}

function renderSchema() {
  render(<DatasetOverviewTab dataset={DATASET} schema={{
    datasetId: 'ds-1', status: 'ready', columns: [
      { className: 'acm', property: 'title', datatype: 'xsd:string', iri: 'x:title' },
      { className: 'acm', property: 'year', datatype: 'xsd:long', iri: 'x:year' },
      { className: 'author', property: 'name', datatype: null, iri: 'x:name' },
    ],
  }} />)
  return screen.getByRole('table', { name: 'Source schema properties' })
}

const properties = (table: HTMLElement) =>
  within(table).getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[1].textContent)

describe('the Overview’s source schema on the shared Table', () => {
  it('keeps the schema’s order until a heading is pressed, then sorts by property or type', async () => {
    const user = userEvent.setup()
    const table = renderSchema()
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Class', 'Property', 'Recorded type'])
    expect(properties(table)).toEqual(['title', 'year', 'name'])
    // Which of the column's types queries use, beside the one the Profile tab shows.
    expect(screen.getByTestId('dataset-schema-types-note')).toHaveTextContent(
      'Queries read each column as its recorded type. The Profile tab shows the type detected in the data, which can differ.')
    await user.click(within(table).getByRole('button', { name: /Property/ }))
    expect(within(table).getByRole('columnheader', { name: /Property/ })).toHaveAttribute('aria-sort', 'ascending')
    expect(properties(table)).toEqual(['name', 'title', 'year'])
    // A type not recorded sorts last, whichever way.
    await user.click(within(table).getByRole('button', { name: /Recorded type/ }))
    expect(properties(table)).toEqual(['year', 'title', 'name'])
    await user.click(within(table).getByRole('button', { name: /Recorded type/ }))
    expect(properties(table)).toEqual(['title', 'year', 'name'])
    await user.click(within(table).getByRole('button', { name: /Class/ }))
    await user.click(within(table).getByRole('button', { name: /Class/ }))
    expect(properties(table)).toEqual(['name', 'title', 'year'])
  })

  it('puts a property’s IRI on the property, not on the whole row', () => {
    const table = renderSchema()
    const row = within(table).getAllByRole('row')[1]
    expect(row).not.toHaveAttribute('title')
    expect(within(row).getByText('title')).toHaveAttribute('title', 'x:title')
    expect(within(table).getByText('type not recorded')).toBeInTheDocument()
  })
})
