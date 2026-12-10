import { describe, expect, it } from 'vitest'
import { screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { server } from '@/test/server'
import { renderAt } from '@/test/routing'
import { CompilePanel } from './CompilePanel'

const noop = () => {}

/**
 * The draft's comparison with the active schema is read when the stage shows the draft. A draft
 * another tab or member has promoted since is the active version: it is not compared with itself.
 */
describe('CompilePanel — a draft promoted elsewhere', () => {
  it('says the draft is already the active schema instead of listing changes against itself', async () => {
    server.use(http.get('/api/schema/versions', () => HttpResponse.json([
      { id: 'sv-3', projectId: 'proj-1', versionNumber: 3, status: 'ACTIVE' },
    ])))
    renderAt('/alignments', [['/alignments', (
      <CompilePanel rebuildRequired={false} onIntegrate={noop} integrating={false} compileJobId={null}
        selectedProjectId="proj-1" enrolledDatasetIds={['ds-1']} incrementalDatasetId="" setIncrementalDatasetId={noop}
        canIncrement={false} addableDatasetIds={[]} datasetName={(id) => id} onIncrementalAdd={noop} hasBaseline
        integrationResult={{ draftVersionId: 'sv-3', draftVersionNumber: '3', tripleCount: '1', unusedAlignments: '[]', turtle: '', integrationRunId: 'run-1' }}
        onCompileDone={noop} integrationError={null} promoted={false} onPromoteDraft={noop} promoting={false}
        integratedGraph={null} integratedGraphLoading={false} integratedGraphError={null} integratedSelectedNode={null}
        setIntegratedSelectedNode={noop} />
    )]])
    expect(await screen.findByText('v3 is already this project’s active schema.')).toBeInTheDocument()
    expect(screen.getByTestId('align-draft-changes')).not.toHaveTextContent('Comparing')
  })
})
