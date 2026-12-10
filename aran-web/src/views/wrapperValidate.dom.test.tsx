import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { server } from '@/test/server'
import { demoWorld } from '@/test/handlers'
import { withQueryClient } from '@/test/withQueryClient'
import { Address } from '@/test/Address'
import { DatasetsListView } from './DatasetsListView'
import { DEMO_DATASET, DEMO_DATASETS, DEMO_PROJECT_ID, DEMO_REPO } from '@/services/demo/demoWorld'
import { useJobsStore } from '@/stores/jobsStore'
import type { IntegrationModelBundle, WrapperCheck } from '@/services/types'
import { resolveDemoRequest } from '@/services/demo/demoInterceptor'

/**
 * The Wrapper tab's Validate (UI Tier C1, audit J4-F13): "Validate & Preview" showed rows, then
 * Save refused the same text for a dropped alias, in a toast that faded. Validate now runs Save's
 * own checks dry beside the rows, both pinned to the text they ran on; a refused save stays
 * pinned too; and a dataset read live — no copy to preview — is checked, not previewed.
 */

const checkPath = `/api/projects/${DEMO_PROJECT_ID}/model/sources/${DEMO_DATASET.acm}/wrappers/check`
const policiesPath = `/api/projects/${DEMO_PROJECT_ID}/repositories/${DEMO_REPO.acm}/datasets/refresh-policies`
const DROPPED = 'the wrapper no longer outputs 1 column(s) its class reads: http://src/acm/title — keep each one aliased exactly as the generated wrapper does (AS "<property IRI>").'

function openWrapperTab() {
  return render(withQueryClient(
    <MemoryRouter initialEntries={[`/datasets/${DEMO_DATASET.acm}?tab=wrapper`]}>
      <Routes>
        <Route path="/datasets/:datasetId" element={<DatasetsListView />} />
      </Routes>
    </MemoryRouter>,
  ))
}

let previews: number
let checks: Array<{ classIri: string; sql: string }>

function answers(check: WrapperCheck, extra: Parameters<typeof server.use> = []) {
  previews = 0
  checks = []
  server.use(
    ...extra,
    http.get(policiesPath, () => HttpResponse.json([])),
    http.post(checkPath, async ({ request }) => {
      checks.push((await request.json()) as { classIri: string; sql: string })
      return HttpResponse.json(check)
    }),
    http.post('/api/projects/:p/repositories/:r/datasets/:d/preview-wrapper', () => {
      previews += 1
      return HttpResponse.json({ headers: ['title'], rows: [['RDF']] })
    }),
    demoWorld(),
  )
}

beforeEach(() => useJobsStore.setState({ jobs: {}, loadedAt: Date.now() } as never))

async function validate(user: ReturnType<typeof userEvent.setup>, sql: string) {
  const editor = await screen.findByTestId('dataset-wrapper-editor', {}, { timeout: 5000 })
  await within(document.body).findByDisplayValue(/SELECT "paper_id"/, {}, { timeout: 5000 })
  await user.clear(editor)
  await user.click(editor)
  await user.paste(sql)
  await user.click(screen.getByTestId('dataset-wrapper-preview'))
}

describe('Validate on the Wrapper tab', () => {
  it('pins Save\'s refusal, in Save\'s words, beside the rows it still shows', async () => {
    answers({ saves: false, refusals: [DROPPED], expansionStatus: 'OPAQUE', expansionReason: null })
    const user = userEvent.setup()
    openWrapperTab()
    await validate(user, 'SELECT title AS renamed FROM ${SNAPSHOT}')

    const refusals = await screen.findByTestId('dataset-wrapper-refusals', {}, { timeout: 5000 })
    expect(refusals).toHaveTextContent('Save would refuse this wrapper:')
    expect(within(refusals).getByTestId('dataset-wrapper-refusal')).toHaveTextContent(DROPPED)
    expect(screen.getByTestId('dataset-wrapper-preview-table')).toHaveTextContent('RDF')
    expect(checks).toEqual([{ classIri: expect.any(String), sql: 'SELECT title AS renamed FROM ${SNAPSHOT}' }])

    // Edited, the finding no longer describes the text, and goes.
    await user.type(screen.getByTestId('dataset-wrapper-editor'), ' ')
    expect(screen.queryByTestId('dataset-wrapper-refusals')).toBeNull()
  })

  it('says what Save would store when it would accept the text', async () => {
    answers({ saves: true, refusals: [], expansionStatus: 'EXPANDED', expansionReason: null })
    const user = userEvent.setup()
    openWrapperTab()
    await validate(user, 'SELECT * FROM ${SNAPSHOT}')
    expect(await screen.findByTestId('dataset-wrapper-check-ok', {}, { timeout: 5000 }))
      .toHaveTextContent('Save would accept it — verified round-trip')
  })

  it('a refused Save stays pinned beside the editor, not only in a toast', async () => {
    answers({ saves: true, refusals: [], expansionStatus: null, expansionReason: null }, [
      http.put(`/api/projects/${DEMO_PROJECT_ID}/model/sources/${DEMO_DATASET.acm}/wrappers`, () =>
        HttpResponse.json({ title: 'Bad Request', status: 400, detail: DROPPED }, { status: 400 })),
    ])
    const user = userEvent.setup()
    openWrapperTab()
    const editor = await screen.findByTestId('dataset-wrapper-editor', {}, { timeout: 5000 })
    await within(document.body).findByDisplayValue(/SELECT "paper_id"/, {}, { timeout: 5000 })
    await user.clear(editor)
    await user.click(editor)
    await user.paste('SELECT title AS renamed FROM ${SNAPSHOT}')
    await user.click(screen.getByTestId('dataset-wrapper-save'))

    const refusals = await screen.findByTestId('dataset-wrapper-refusals', {}, { timeout: 5000 })
    expect(refusals).toHaveTextContent('Save refused this wrapper:')
    expect(refusals).toHaveTextContent('no longer outputs 1 column(s)')
  })

  it('shows the rows as soon as the preview answers, and says the check is still running (review of C1)', async () => {
    // verify-wrapper hashes every row; the preview is a LIMIT read. The rows must not wait for it.
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    answers({ saves: true, refusals: [], expansionStatus: 'EXPANDED', expansionReason: null }, [
      http.post(checkPath, async () => {
        await held
        return HttpResponse.json({ saves: true, refusals: [], expansionStatus: 'EXPANDED', expansionReason: null })
      }),
    ])
    const user = userEvent.setup()
    openWrapperTab()
    await validate(user, 'SELECT * FROM ${SNAPSHOT}')

    expect(await screen.findByTestId('dataset-wrapper-preview-table', {}, { timeout: 5000 })).toHaveTextContent('RDF')
    expect(screen.getByTestId('dataset-wrapper-checking'))
      .toHaveTextContent('Checking it against Save’s rules — this counts and hashes every row of the copy')
    expect(screen.queryByTestId('dataset-wrapper-check-ok')).toBeNull()
    // Busy until the check answers too, so a second click does not start a second verify.
    expect(screen.getByTestId('dataset-wrapper-preview')).toHaveAttribute('aria-busy', 'true')

    release()
    expect(await screen.findByTestId('dataset-wrapper-check-ok', {}, { timeout: 5000 }))
      .toHaveTextContent('Save would accept it — verified round-trip')
    expect(screen.queryByTestId('dataset-wrapper-checking')).toBeNull()
    expect(screen.getByTestId('dataset-wrapper-preview-table')).toHaveTextContent('RDF')
    expect(screen.getByTestId('dataset-wrapper-preview')).not.toHaveAttribute('aria-busy')
  })

  it('a dataset read live is checked, not previewed, and the tab says why there are no rows', async () => {
    answers({ saves: true, refusals: [], expansionStatus: 'OPAQUE', expansionReason: 'not a shape-preserving projection' }, [
      http.get('/api/datasets', () => HttpResponse.json(Object.values(DEMO_DATASETS).map((d) =>
        d.id === DEMO_DATASET.acm ? { ...d, snapshotId: null, accessMode: 'LIVE' } : d))),
    ])
    const user = userEvent.setup()
    openWrapperTab()
    const unavailable = await screen.findByTestId('dataset-wrapper-preview-unavailable', {}, { timeout: 5000 })
    expect(unavailable).toHaveTextContent('read live and has no copy')
    // Said before the click: Validate on a live dataset is a full read of the remote table (review of C1).
    expect(unavailable).toHaveTextContent('it reads the whole source table')
    await validate(user, 'SELECT * FROM ${SNAPSHOT}')
    expect(screen.getByTestId('dataset-wrapper-preview')).toHaveTextContent(/^Validate$/)
    expect(await screen.findByTestId('dataset-wrapper-check-ok', {}, { timeout: 5000 }))
      .toHaveTextContent('mark it Opaque: not a shape-preserving projection')
    expect(previews).toBe(0)
  })
})

describe('A link to one class\'s wrapper', () => {
  it('opens the Wrapper tab on the class the link names', async () => {
    const second = 'http://www.essi.upc.edu/DTIM/NextiaDI/source/acm/venue'
    answers({ saves: true, refusals: [], expansionStatus: 'OPAQUE', expansionReason: null }, [
      http.get(`/api/projects/${DEMO_PROJECT_ID}/model`, () => {
        const model = resolveDemoRequest(`/projects/${DEMO_PROJECT_ID}/model`, { method: 'GET' }) as IntegrationModelBundle
        return HttpResponse.json({ ...model, sources: [...model.sources,
          { id: 'msrc-acm-venue', datasetId: DEMO_DATASET.acm, classIri: second, wrapperSql: 'SELECT 1 FROM ${SNAPSHOT}' }] })
      }),
    ])
    render(withQueryClient(
      <MemoryRouter initialEntries={[`/datasets/${DEMO_DATASET.acm}?tab=wrapper&class=${encodeURIComponent(second)}`]}>
        <Routes>
          <Route path="/datasets/:datasetId" element={<><DatasetsListView /><Address /></>} />
        </Routes>
      </MemoryRouter>,
    ))
    const select = await screen.findByTestId('dataset-wrapper-class-select', {}, { timeout: 5000 })
    await waitFor(() => expect(select).toHaveValue(second), { timeout: 5000 })
    // Applied once: a reload keeps the class the person picks next, not the link's.
    await waitFor(() => expect(screen.getByTestId('address')).not.toHaveTextContent('class='))
    expect(screen.getByTestId('address')).toHaveTextContent('tab=wrapper')
  })
})
