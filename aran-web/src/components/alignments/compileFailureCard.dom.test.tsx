import { describe, expect, it } from 'vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderAt } from '@/test/routing'
import { SOURCE_NS } from '@/lib/iri'
import type { CompileFailure, CompileFailureNames } from '@/lib/compileFailure'
import { CompilePanel } from './CompilePanel'
import { ValidatePanel } from './ValidatePanel'

/**
 * A refused rebuild names the dataset, class and alignment it is about, from what the stage already
 * holds, and links to the fix — in the compile panel after a failed job and in the Check before one.
 */

const noop = () => {}
const VENUE = `${SOURCE_NS}d1/venue`
const NAMES: CompileFailureNames = {
  datasets: [{ id: 'd1', name: 'venues.csv', displayLabel: null }],
  mappings: [{ id: 'm1', kind: 'class', label: 'Place', sourceIri: VENUE, targetIri: `${SOURCE_NS}d2/site` }],
}

function compilePanel(failure: CompileFailure) {
  renderAt('/alignments?stage=compile', [['/alignments', (
    <CompilePanel rebuildRequired={false} onIntegrate={noop} integrating={false} compileJobId={null}
      selectedProjectId="p1" enrolledDatasetIds={['d1']} incrementalDatasetId="" setIncrementalDatasetId={noop}
      canIncrement={false} addableDatasetIds={[]} datasetName={(id) => id} onIncrementalAdd={noop} hasBaseline
      integrationResult={null} onCompileDone={noop} integrationError={failure} failureNames={NAMES}
      promoted={false} onPromoteDraft={noop} promoting={false} integratedGraph={null} integratedGraphLoading={false}
      integratedGraphError={null} integratedSelectedNode={null} setIntegratedSelectedNode={noop} />
  )], ['/datasets/:datasetId', <p>dataset page</p>]])
  return screen.getByTestId('align-compile-error')
}

describe('the compile panel after a refused rebuild', () => {
  it('names the stale wrapper’s class and dataset and opens that class’s wrapper', async () => {
    const card = compilePanel({ errorCode: 'WRAPPER_STALE', message: `Dataset d1: the edited wrapper for class ${VENUE} …`,
      detail: { datasetId: 'd1', classIri: VENUE, columns: 'city' } })
    expect(card).toHaveAttribute('role', 'alert')
    expect(card).toHaveTextContent('Integration Failed')
    expect(card).toHaveTextContent('The edited wrapper of venue in venues.csv reads columns its source no longer has: city.')
    const link = within(card).getByRole('link', { name: 'Edit the wrapper' })
    expect(link).toHaveAttribute('href', `/datasets/d1?tab=wrapper&class=${encodeURIComponent(VENUE)}`)
    await userEvent.setup().click(link)
    expect(screen.getByTestId('address')).toHaveTextContent('/datasets/d1?tab=wrapper')
  })

  it('keeps the server’s own words one click away, with the facts the named sentence leaves out', async () => {
    const said = `Dataset d1: the edited wrapper for class ${VENUE} references column(s) the source no longer has: city.`
      + ' The source\'s columns are now: city_name, zip. Edit the wrapper on the Wrapper tab and compile again.'
    const card = compilePanel({ errorCode: 'WRAPPER_STALE', message: said, detail: { datasetId: 'd1', classIri: VENUE, columns: 'city' } })
    const details = within(card).getByText('Details')
    expect(details.tagName).toBe('SUMMARY')
    await userEvent.setup().click(details)
    expect(within(card).getByText(said)).toBeVisible()
  })

  it('says a failure with no detail as it always did, with no link', () => {
    const card = compilePanel({ errorCode: 'REBUILD_REQUIRED', message: 'Integrated material changed; a full rebuild is required.' })
    expect(card).toHaveTextContent('Integration FailedIntegrated material changed; a full rebuild is required.')
    expect(within(card).queryByRole('link')).toBeNull()
    expect(within(card).queryByText('Details')).toBeNull()
  })
})

describe('the Check when a rebuild would fail', () => {
  it('names the alignment and opens it in the Align stage', async () => {
    renderAt('/alignments?stage=compile', [['/alignments', (
      <ValidatePanel onCheck={noop} datasetName={(id) => id} failureNames={NAMES} state={{ status: 'ready', checkedAt: 'now', result: {
        status: 'invalid', errorCode: 'INVALID_ALIGNMENT', message: `Invalid CLASS alignment (Place): ${VENUE} is not an rdfs:Class`,
        detail: { mappingId: 'm1' }, integratedClasses: [], appliedMappingIds: [], deferred: [],
      } }} />
    )]])
    const card = screen.getByTestId('align-validate-error')
    expect(card).toHaveTextContent(`A rebuild would fail (INVALID_ALIGNMENT): The alignment “Place” cannot be compiled: ${VENUE} is not an rdfs:Class.`)
    await userEvent.setup().click(within(card).getByRole('link', { name: 'Open the alignment' }))
    expect(screen.getByTestId('address')).toHaveTextContent('/alignments?stage=align&mapping=m1')
  })

  it('says a refusal with no detail as it always did', () => {
    renderAt('/alignments?stage=compile', [['/alignments', (
      <ValidatePanel onCheck={noop} datasetName={(id) => id} state={{ status: 'ready', checkedAt: 'now', result: {
        status: 'invalid', errorCode: 'SOURCE_GRAPH_MISSING', message: 'No bootstrapped schema for datasets: d1.',
        integratedClasses: [], appliedMappingIds: [], deferred: [],
      } }} />
    )]])
    const card = screen.getByTestId('align-validate-error')
    expect(card).toHaveTextContent('A rebuild would fail (SOURCE_GRAPH_MISSING): No bootstrapped schema for datasets: d1.')
    expect(within(card).queryByRole('link')).toBeNull()
  })
})
