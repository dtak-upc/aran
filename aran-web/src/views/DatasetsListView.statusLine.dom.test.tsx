import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { http, HttpResponse } from 'msw'
import { server } from '@/test/server'
import { demoWorld } from '@/test/handlers'
import { withQueryClient } from '@/test/withQueryClient'
import { DEMO_DATASET, DEMO_DATASETS, DEMO_PROJECT_ID } from '@/services/demo/demoWorld'
import type { Job } from '@/services/types'
import { useJobsStore } from '@/stores/jobsStore'
import { DatasetsListView } from './DatasetsListView'

/**
 * A row's status is read from the name cell, on a line of its own (J8-F15, D1). On a phone the
 * name cell is the only place a status, a failure reason, its Retry and "Review changes" can be
 * reached: two pinned columns covered the end of it at every scroll position, so a FAILED dataset
 * read the same as a READY one. jsdom has no layout; what it can hold is the structure the layout
 * stands on — each of those controls is inside the name's own cell, in a group apart from the name
 * link (which is what the CSS drops onto a second line below 768 px). The pixels are
 * `e2e/demo/d1-responsive.spec.ts`'s, in Chromium at 320 and 390 px.
 */

const failedBootstrap: Job = {
  id: 'job-fail', projectId: DEMO_PROJECT_ID, jobType: 'dataset:bootstrap', status: 'FAILED',
  parameters: { datasetId: DEMO_DATASET.acm }, progressStage: null, progressPercent: null, result: null,
  errorCode: 'BOOTSTRAP_FAILED', errorMessage: 'two arrays of primitives: tags, ids', createdBy: null,
  createdAt: '2026-10-01T09:00:00Z', startedAt: '2026-10-01T09:00:01Z', finishedAt: '2026-10-01T09:00:05Z',
}

class SilentEventSource {
  onerror: (() => void) | null = null
  constructor(readonly url: string) {}
  addEventListener() {}
  close() {}
}

beforeEach(() => vi.stubGlobal('EventSource', SilentEventSource))
afterEach(() => {
  vi.unstubAllGlobals()
  useJobsStore.setState({ jobs: {}, dismissed: {} })
})

function world() {
  server.use(demoWorld())
  server.use(
    http.get('/api/datasets', () => HttpResponse.json(Object.values(DEMO_DATASETS).map((d) => {
      if (d.id === DEMO_DATASET.acm) return { ...d, bootstrapStatus: 'FAILED' }
      if (d.id === DEMO_DATASET.semantic) {
        return { ...d, bootstrapStatus: 'DRIFTED', pendingVersion: { filename: 'semantic_v2.json', uploadedAt: '2026-10-01T09:00:00Z', uploadedBy: null } }
      }
      return d
    }))),
    http.get('/api/jobs', () => HttpResponse.json([failedBootstrap])),
  )
}

const renderList = () => render(withQueryClient(
  <MemoryRouter initialEntries={['/datasets']}>
    <Routes><Route path="/datasets" element={<DatasetsListView />} /></Routes>
  </MemoryRouter>,
))

describe('the datasets list: a row\'s status is read from the name cell (J8-F15)', () => {
  it('a failed dataset shows Failed, its reason and its Retry inside the name cell, apart from the name link', async () => {
    useJobsStore.getState().upsert(failedBootstrap)
    world()
    renderList()
    const row = await screen.findByTestId('datasets-row-acm_papers.csv', {}, { timeout: 5000 })
    const link = within(row).getByTestId('datasets-open-acm_papers.csv')
    const nameCell = link.closest('td')!
    for (const id of ['datasets-status-acm_papers.csv', 'datasets-failure-acm_papers.csv', 'datasets-retry-acm_papers.csv']) {
      const control = within(row).getByTestId(id)
      expect(nameCell, `${id} lives in the name cell`).toContainElement(control)
      expect(control.parentElement, `${id} is not on the name's own line`).not.toBe(link.parentElement)
    }
    expect(within(row).getByTestId('datasets-status-acm_papers.csv')).toHaveTextContent('Failed')
    expect(within(row).getByTestId('datasets-failure-acm_papers.csv')).toHaveTextContent('two arrays of primitives: tags, ids')
    expect(within(row).getByTestId('datasets-retry-acm_papers.csv')).toHaveTextContent('Retry bootstrap')
    // The status, the reason and the Retry share one group, so they wrap together under the name.
    const group = within(row).getByTestId('datasets-status-acm_papers.csv').parentElement
    expect(group).toContainElement(within(row).getByTestId('datasets-retry-acm_papers.csv'))
  })

  // The pinned name cell is bounded by Table (22 rem from 1024 px); what keeps it from widening
  // past that is a name that can be cut, with the whole of it on hover, and groups that wrap.
  it('cuts a long name with its whole text on hover, and lets the status group wrap under it', async () => {
    world()
    renderList()
    const row = await screen.findByTestId('datasets-row-acm_papers.csv', {}, { timeout: 5000 })
    const link = within(row).getByTestId('datasets-open-acm_papers.csv')
    expect(link).toHaveClass('flex', 'min-w-0', 'overflow-hidden')
    // No label: the identifier is the name, and it is what is cut.
    expect(within(link).getByText('acm_papers.csv')).toHaveClass('min-w-0', 'truncate')
    expect(link).toHaveAttribute('title', 'acm_papers.csv')
    const identity = link.parentElement!
    expect(identity).toHaveClass('min-w-0', 'max-w-full')
    // Both groups sit in one wrapping flex container, so the status goes under the name when the pair does not fit.
    expect(identity.parentElement).toHaveClass('md:flex-wrap')
    expect(within(row).getByTestId('datasets-status-acm_papers.csv').parentElement!.parentElement).toBe(identity.parentElement)
  })

  // UI-OD8 with D1 (Tier D review): the link was one truncating line holding the label and the
  // identifier, so a label long enough to fill the 22 rem cell pushed the identifier out of sight —
  // and two datasets labelled alike read the same. The label is cut on its own; the identifier
  // keeps its width, and the hover text keeps both whole.
  it('a long display label is cut on its own and never hides the identifier', async () => {
    const label = 'Quarterly publication records from every partner institution, deduplicated'
    server.use(demoWorld())
    server.use(
      http.get('/api/datasets', () => HttpResponse.json(Object.values(DEMO_DATASETS).map((d) =>
        d.id === DEMO_DATASET.acm ? { ...d, displayLabel: label } : d))),
      http.get('/api/jobs', () => HttpResponse.json([])),
    )
    renderList()
    const row = await screen.findByTestId('datasets-row-acm_papers.csv', {}, { timeout: 5000 })
    const link = within(row).getByTestId('datasets-open-acm_papers.csv')
    expect(link).toHaveAttribute('title', `${label} (acm_papers.csv)`)
    // The link is a flex row that clips — it does not cut its text as one line.
    expect(link).toHaveClass('flex', 'min-w-0', 'overflow-hidden')
    expect(link).not.toHaveClass('truncate')
    const shownLabel = within(link).getByText(label)
    const identifier = within(link).getByText('acm_papers.csv')
    expect(shownLabel).toHaveClass('min-w-0', 'truncate')
    expect(identifier).toHaveClass('shrink-0')
    expect(identifier).not.toHaveClass('min-w-0')
    // Siblings in the link's own row, so the label's ellipsis cannot swallow the identifier.
    expect(shownLabel.parentElement).toBe(link)
    expect(identifier.parentElement).toBe(link)
    // The cell's 22 rem bound is the box they share (Table, from 1024 px).
    expect(link.closest('td')!.firstElementChild).toHaveClass('lg:max-w-[22rem]')
  })

  it('a drifted dataset shows SCHEMA DRIFT and Review changes in the same cell and the same group', async () => {
    world()
    renderList()
    const row = await screen.findByTestId('datasets-row-semantic_papers.json', {}, { timeout: 5000 })
    const link = within(row).getByTestId('datasets-open-semantic_papers.json')
    const status = within(row).getByTestId('datasets-status-semantic_papers.json')
    const review = within(row).getByTestId('datasets-review-drift-semantic_papers.json')
    expect(link.closest('td')).toContainElement(status)
    expect(link.closest('td')).toContainElement(review)
    expect(status.parentElement).toBe(review.parentElement)
    expect(status.parentElement).not.toBe(link.parentElement)
    expect(status).toHaveTextContent('SCHEMA DRIFT')
  })
})
