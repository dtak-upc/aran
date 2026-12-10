import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { http, HttpResponse } from 'msw'
import { server } from '@/test/server'
import { demoWorld } from '@/test/handlers'
import { withQueryClient } from '@/test/withQueryClient'
import { DEMO_DATASET, DEMO_DATASETS, DEMO_PROJECT_ID, DEMO_REPO } from '@/services/demo/demoWorld'
import type { DriftReport, Job } from '@/services/types'
import { useJobsStore } from '@/stores/jobsStore'
import { DatasetsListView } from './DatasetsListView'

// The Local Graph's D3 canvas measures an SVG jsdom never lays out; these tests read its buttons.
vi.mock('@/components/SchemaGraphCanvas', () => ({ SchemaGraphCanvas: () => null }))

/**
 * J2-F23: a new version held for review is reviewed from the dataset's row — the panel says it is
 * about that version, and its actions apply or discard THAT version (not a forced re-bootstrap of
 * the copy the dataset already serves). Against the demo scenario served as MSW handlers, with
 * the dataset list and the drift check answering for a held version.
 */

const base = `/api/projects/${DEMO_PROJECT_ID}/repositories/${DEMO_REPO.acm}/datasets/${DEMO_DATASET.acm}`
const CLS = 'http://example.org/source/acm'

const report: DriftReport = {
  datasetId: DEMO_DATASET.acm,
  baselineHash: 'old',
  candidateHash: 'new',
  impacts: [{
    severity: 'BREAKING',
    reason: 'An accepted join uses this column.',
    affected: [{ mappingId: 'm1', kind: 'join', status: 'ACCEPTED', matchedIri: `${CLS}/author_ref` }],
    change: {
      kind: 'COLUMN_RENAMED', classIri: CLS, propertyIri: `${CLS}/author_ref`, replacementIri: `${CLS}/author_id`,
      before: 'author_ref', after: 'author_id', confidence: 0.85, detail: "column 'author_ref' renamed to 'author_id'",
    },
  }],
}

function heldWorld(calls: string[]) {
  server.use(demoWorld())
  server.use(
    http.get('/api/datasets', () => HttpResponse.json(Object.values(DEMO_DATASETS).map((d) => d.id === DEMO_DATASET.acm
      ? { ...d, bootstrapStatus: 'DRIFTED', pendingVersion: { filename: 'acm_v2.csv', uploadedAt: '2026-10-01T09:00:00Z', uploadedBy: null } }
      : d))),
    http.get(`${base}/drift`, () => HttpResponse.json(report)),
    http.post(`${base}/versions/pending/apply`, () => { calls.push('apply'); return HttpResponse.json({ jobId: 'job-apply' }, { status: 202 }) }),
    http.delete(`${base}/versions/pending`, () => { calls.push('discard'); return new HttpResponse(null, { status: 204 }) }),
    http.post(`/api/datasets/${DEMO_DATASET.acm}/bootstrap`, () => { calls.push('force-bootstrap'); return HttpResponse.json({ jobId: 'x' }) }),
    http.post(`/api/datasets/${DEMO_DATASET.acm}/bootstrap/force`, () => { calls.push('force-bootstrap'); return HttpResponse.json({ jobId: 'x' }) }),
    http.get('/api/jobs/job-apply', () => HttpResponse.json({
      id: 'job-apply', tenantId: 't', projectId: DEMO_PROJECT_ID, jobType: 'dataset:version-apply', status: 'RUNNING',
      parameters: { datasetId: DEMO_DATASET.acm }, createdAt: '2026-10-01T09:01:00Z',
    })),
  )
}

function renderDatasets(path = '/datasets') {
  return render(withQueryClient(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/datasets" element={<DatasetsListView />} />
        <Route path="/datasets/:datasetId" element={<DatasetsListView />} />
      </Routes>
    </MemoryRouter>,
  ))
}

/** The apply job's event stream: jsdom has none, and this test reads no job events. */
class SilentEventSource {
  onerror: (() => void) | null = null
  constructor(readonly url: string) {}
  addEventListener() {}
  close() {}
}

beforeEach(() => vi.stubGlobal('EventSource', SilentEventSource))
afterEach(() => {
  server.events.removeAllListeners()
  vi.unstubAllGlobals()
  useJobsStore.setState({ jobs: {}, dismissed: {} })
})

/** The upload's job as the server ends it when the version is held: SUCCEEDED, `held=true`. */
const heldUploadJob: Job = {
  id: 'job-upload', projectId: DEMO_PROJECT_ID, jobType: 'dataset:version', status: 'SUCCEEDED',
  parameters: { datasetId: DEMO_DATASET.acm, filename: 'acm_v2.csv' }, progressStage: 'held for review',
  progressPercent: null,
  result: { held: 'true', applied: 'false', driftVerdict: 'BREAKING',
    message: 'The new version was not applied: its schema would break alignments in the active schema.',
    driftSummary: "1 change(s): [BREAKING] column 'author_ref' renamed to 'author_id'" },
  errorCode: null, errorMessage: null, createdBy: null, createdAt: '2026-10-01T09:00:00Z',
  startedAt: '2026-10-01T09:00:01Z', finishedAt: '2026-10-01T09:00:05Z',
}

describe('a new version held for review', () => {
  it('reads SCHEMA DRIFT with a held version on the row, and its review is about that version', async () => {
    heldWorld([])
    const user = userEvent.setup()
    renderDatasets()
    const row = await screen.findByTestId('datasets-row-acm_papers.csv', {}, { timeout: 5000 })
    expect(within(row).getByTestId('datasets-status-acm_papers.csv')).toHaveTextContent('SCHEMA DRIFT')
    expect(within(row).getByTestId('datasets-freshness-acm_papers.csv')).toHaveTextContent('new version held')

    await user.click(within(row).getByTestId('datasets-review-drift-acm_papers.csv'))
    const panel = await screen.findByTestId('drift-panel', {}, { timeout: 5000 })
    expect(within(panel).getByTestId('drift-pending-version')).toHaveTextContent(/New version acm_v2\.csv, uploaded .* is held/)
    expect(within(panel).getByTestId('drift-cancel')).toHaveTextContent('Decide later')
    expect(within(panel).getByTestId('drift-force')).toHaveTextContent('Apply new version anyway')
  })

  it('"Apply new version anyway" applies the held version — never a forced re-bootstrap of the current copy', async () => {
    const calls: string[] = []
    heldWorld(calls)
    const user = userEvent.setup()
    renderDatasets()
    const row = await screen.findByTestId('datasets-row-acm_papers.csv', {}, { timeout: 5000 })
    await user.click(within(row).getByTestId('datasets-review-drift-acm_papers.csv'))
    await user.click(await screen.findByTestId('drift-force', {}, { timeout: 5000 }))
    await waitFor(() => expect(calls).toContain('apply'))
    expect(calls).not.toContain('force-bootstrap')
  })

  it('"Discard new version" asks first, naming the file and that it must be uploaded again; Cancel discards nothing', async () => {
    const calls: string[] = []
    heldWorld(calls)
    const user = userEvent.setup()
    renderDatasets()
    const row = await screen.findByTestId('datasets-row-acm_papers.csv', {}, { timeout: 5000 })
    await user.click(within(row).getByTestId('datasets-review-drift-acm_papers.csv'))
    await user.click(await screen.findByTestId('drift-discard-version', {}, { timeout: 5000 }))

    // The owner's rule: nothing destructive without a confirmation that names its impact.
    const confirm = await screen.findByTestId('drift-discard')
    expect(within(confirm).getByRole('heading')).toHaveTextContent('Discard acm_v2.csv?')
    expect(confirm).toHaveTextContent('keeps serving its current version')
    expect(confirm).toHaveTextContent('to apply acm_v2.csv later you will have to upload it again')
    // The safe choice takes the focus, so Enter cannot discard.
    expect(within(confirm).getByTestId('drift-discard-cancel')).toHaveFocus()

    await user.click(within(confirm).getByTestId('drift-discard-cancel'))
    expect(screen.queryByTestId('drift-discard')).toBeNull()
    expect(calls).toEqual([])
    expect(screen.getByTestId('drift-panel')).toBeVisible()
  })

  it('"Discard new version", once confirmed, discards it and closes the review', async () => {
    const calls: string[] = []
    heldWorld(calls)
    const user = userEvent.setup()
    renderDatasets()
    const row = await screen.findByTestId('datasets-row-acm_papers.csv', {}, { timeout: 5000 })
    await user.click(within(row).getByTestId('datasets-review-drift-acm_papers.csv'))
    await user.click(await screen.findByTestId('drift-discard-version', {}, { timeout: 5000 }))
    expect(calls).toEqual([])
    await user.click(await screen.findByTestId('drift-discard-confirm'))
    await waitFor(() => expect(calls).toEqual(['discard']))
    await waitFor(() => expect(screen.queryByTestId('drift-panel')).toBeNull())
  })

  it('"Re-read source schema" on a dataset with a held version opens its review, never a bootstrap of the copy it serves (C3 review)', async () => {
    // The drift check reads the HELD version's bytes; a clean verdict on those is no licence to
    // bootstrap the CURRENT copy — the check and the write would be about two different files, and
    // the held version would be left on a row with no way to reach it.
    const calls: string[] = []
    heldWorld(calls)
    const clean: DriftReport = { datasetId: DEMO_DATASET.acm, baselineHash: 'old', candidateHash: 'old', impacts: [] }
    server.use(
      http.get(`${base}/drift`, () => { calls.push('drift'); return HttpResponse.json(clean) }),
      http.post('/api/operators/bootstrapping/submit', async ({ request }) => {
        calls.push(`bootstrap:${JSON.stringify(await request.json())}`)
        return HttpResponse.json({ jobId: 'job-plain' }, { status: 202 })
      }),
    )
    const user = userEvent.setup()
    renderDatasets()
    const row = await screen.findByTestId('datasets-row-acm_papers.csv', {}, { timeout: 5000 })
    await user.click(within(row).getByTestId('datasets-graph-acm_papers.csv'))
    await user.click(await screen.findByTestId('local-graph-rebootstrap', {}, { timeout: 5000 }))

    // The clean branch of the review: the held version is still the decision that waits.
    const panel = await screen.findByTestId('drift-review', {}, { timeout: 5000 })
    expect(within(panel).getByTestId('drift-panel-clean')).toBeVisible()
    expect(within(panel).getByTestId('drift-pending-version')).toHaveTextContent(/acm_v2\.csv/)
    expect(calls).toEqual(['drift'])
    // From here the held version is applied — through its own route, not a plain bootstrap.
    await user.click(within(panel).getByTestId('drift-force'))
    await waitFor(() => expect(calls).toContain('apply'))
    expect(calls.some((c) => c.startsWith('bootstrap:'))).toBe(false)
  }, 20_000)

  it('a held version is reviewable from its row even when the row reads Ready (C3 review)', async () => {
    // However the row came to read READY (a plain bootstrap through the operator API before the
    // server kept it DRIFTED), the decision that waits must stay reachable from the row.
    heldWorld([])
    server.use(
      http.get('/api/datasets', () => HttpResponse.json(Object.values(DEMO_DATASETS).map((d) => d.id === DEMO_DATASET.acm
        ? { ...d, bootstrapStatus: 'READY', pendingVersion: { filename: 'acm_v2.csv', uploadedAt: '2026-10-01T09:00:00Z', uploadedBy: null } }
        : d))),
    )
    const user = userEvent.setup()
    renderDatasets()
    const row = await screen.findByTestId('datasets-row-acm_papers.csv', {}, { timeout: 5000 })
    await user.click(within(row).getByTestId('datasets-review-drift-acm_papers.csv'))
    const panel = await screen.findByTestId('drift-panel', {}, { timeout: 5000 })
    expect(within(panel).getByTestId('drift-pending-version')).toHaveTextContent(/acm_v2\.csv/)
  })

  it('the review is titled with the dataset’s display label, the name people read in the list (UI-OD8, C3 review)', async () => {
    heldWorld([])
    server.use(
      http.get('/api/datasets', () => HttpResponse.json(Object.values(DEMO_DATASETS).map((d) => d.id === DEMO_DATASET.acm
        ? { ...d, displayLabel: 'ACM papers (quarterly export)', bootstrapStatus: 'DRIFTED',
            pendingVersion: { filename: 'acm_v2.csv', uploadedAt: '2026-10-01T09:00:00Z', uploadedBy: null } }
        : d))),
    )
    const user = userEvent.setup()
    renderDatasets()
    const row = await screen.findByTestId('datasets-row-acm_papers.csv', {}, { timeout: 5000 })
    await user.click(within(row).getByTestId('datasets-review-drift-acm_papers.csv'))
    expect(await screen.findByRole('dialog', { name: 'Schema drift — ACM papers (quarterly export)' }, { timeout: 5000 }))
      .toBeVisible()

    // The apply's progress names it the same way, not by its identifier (C3 review 3).
    await user.click(screen.getByTestId('drift-force'))
    expect(await screen.findByRole('dialog', { name: 'Bootstrapping ACM papers (quarterly export)' }, { timeout: 5000 }))
      .toBeInTheDocument()
  })

  it('the upload held for review is said as a decision waiting, not as a failure, and leads to the review (C3 review)', async () => {
    heldWorld([])
    server.use(http.get('/api/jobs/job-upload', () => HttpResponse.json(heldUploadJob)))
    useJobsStore.getState().upsert(heldUploadJob)
    const user = userEvent.setup()
    renderDatasets(`/datasets/${DEMO_DATASET.acm}`)

    const card = await within(await screen.findByTestId('dataset-job', {}, { timeout: 5000 })).findByTestId('job-card')
    expect(card).toHaveAttribute('data-job-status', 'SUCCEEDED')
    const held = within(card).getByTestId('job-card-held')
    expect(held).toHaveAttribute('role', 'status')
    expect(held).toHaveTextContent('held for review')
    expect(held).toHaveTextContent("column 'author_ref' renamed")
    expect(within(card).queryByRole('alert')).toBeNull()
    expect(within(card).queryByText('failed')).toBeNull()

    await user.click(within(card).getByTestId('job-card-review'))
    expect(await screen.findByTestId('drift-panel', {}, { timeout: 5000 })).toBeVisible()
  })
})
