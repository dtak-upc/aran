import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom'
import { server } from '@/test/server'
import { demoWorld } from '@/test/handlers'
import { withQueryClient } from '@/test/withQueryClient'
import { Address } from '@/test/Address'
import { DatasetsListView } from './DatasetsListView'
import { DEMO_DATASET, DEMO_PROJECT_ID, DEMO_REPO, DEMO_REPOSITORIES } from '@/services/demo/demoWorld'
import type { DataRepository, Dataset, DatasetRefreshPolicy } from '@/services/types'
import { resolveDemoRequest } from '@/services/demo/demoInterceptor'
import { useJobsStore } from '@/stores/jobsStore'
import { expectAnatomy } from '@/test/anatomy'

/**
 * The dataset's object page (UI Tier C1, J2-F14): the header names it, says its status and how it
 * is read, and carries the actions the page used to lack — Delete, Edit, and Refresh where there is
 * an upstream — and the sections are a real tablist whose testids stay the e2e page object's.
 */

/** An in-app navigation, as back/forward or a palette pick makes one: the same view stays mounted. */
function GoTo({ to }: { to: string }) {
  const navigate = useNavigate()
  return <button type="button" onClick={() => navigate(to)}>go {to}</button>
}

function openPage(path = `/datasets/${DEMO_DATASET.acm}`, goTo?: string) {
  const extra = <><Address />{goTo && <GoTo to={goTo} />}</>
  return render(withQueryClient(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/datasets" element={<><DatasetsListView />{extra}</>} />
        <Route path="/datasets/:datasetId" element={<><DatasetsListView />{extra}</>} />
      </Routes>
    </MemoryRouter>,
  ))
}

const policiesPath = `/api/projects/${DEMO_PROJECT_ID}/repositories/${DEMO_REPO.acm}/datasets/refresh-policies`

function policy(): DatasetRefreshPolicy {
  return {
    datasetId: DEMO_DATASET.acm, sourceTable: 'papers', policy: 'MANUAL', intervalSeconds: null,
    lastRefreshAt: null, nextRunAt: null, stalenessSeconds: null, lastError: null,
  }
}

beforeEach(() => useJobsStore.setState({ jobs: {}, loadedAt: null, loadState: 'idle', loadError: null } as never))

describe('the dataset page', () => {
  it('names the dataset in its header with its status and access, and its sections are a tablist', async () => {
    server.use(http.get(policiesPath, () => HttpResponse.json([])), demoWorld())
    openPage()
    const page = await screen.findByTestId('dataset-detail', {}, { timeout: 5000 })
    expect(within(page).getByRole('heading', { name: /acm_papers\.csv/ })).toBeVisible()
    expect(within(page).getByTestId('dataset-status')).toHaveTextContent('Ready')
    expect(within(page).getByTestId('dataset-header-access')).toBeVisible()
    // Where it lives, as links.
    expect(within(page).getByRole('link', { name: 'ACM Digital Library' })).toBeVisible()

    const tabs = within(page).getByRole('tablist', { name: 'Dataset sections' })
    // `metadata` is the Overview's id, kept for the `?tab=` links that already carry it.
    expectAnatomy(tabs, { metadata: 'overview' })
    expect(within(tabs).getAllByRole('tab').map((t) => t.textContent)).toEqual(
      expect.arrayContaining(['Overview', 'Preview', 'Profile', 'Constraints', 'Wrapper']),
    )
    // The page objects' contracts are kept.
    for (const id of ['dataset-tab-preview', 'dataset-tab-profile', 'dataset-tab-constraints', 'dataset-tab-wrapper']) {
      expect(within(tabs).getByTestId(id)).toHaveAttribute('role', 'tab')
    }
    expect(within(tabs).getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true')
  })

  it('arrows move between sections and the open one goes in the address', async () => {
    server.use(http.get(policiesPath, () => HttpResponse.json([])), demoWorld())
    const user = userEvent.setup()
    openPage()
    const overview = await screen.findByRole('tab', { name: 'Overview' }, { timeout: 5000 })
    overview.focus()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByTestId('dataset-tab-preview')).toHaveFocus()
    expect(screen.getByTestId('address')).toHaveTextContent(/\?tab=preview$/)
    expect(screen.getByRole('tabpanel')).toHaveAccessibleName('Preview')
  })

  it('Delete in the header asks, naming the dataset, and a confirmed delete returns to the list', async () => {
    let deleted = ''
    server.use(
      http.get(policiesPath, () => HttpResponse.json([])),
      http.delete('/api/projects/:p/repositories/:r/datasets/:d', ({ params }) => {
        deleted = String(params.d)
        return new HttpResponse(null, { status: 204 })
      }),
      demoWorld(),
    )
    const user = userEvent.setup()
    openPage()
    await user.click(await screen.findByTestId('dataset-header-delete', {}, { timeout: 5000 }))
    const dialog = screen.getByRole('alertdialog', { name: 'Delete dataset acm_papers.csv?' })
    // It reaches a model, so its name is asked for before Delete is live.
    const typed = await within(dialog).findByTestId('dataset-delete-typed', {}, { timeout: 5000 })
    await user.type(typed, 'acm_papers.csv')
    await user.click(within(dialog).getByTestId('dataset-delete-confirm'))
    await screen.findByText(/removed successfully/)
    expect(deleted).toBe(DEMO_DATASET.acm)
    await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent(/^\/datasets$/))
  })

  it('Used by names the classes it feeds, the products that read it and the model it is in, each a link (J2-F14)', async () => {
    server.use(http.get(policiesPath, () => HttpResponse.json([])), demoWorld())
    const user = userEvent.setup()
    openPage()
    await user.click(await screen.findByTestId('dataset-tab-used-by', {}, { timeout: 5000 }))
    const usedBy = await screen.findByTestId('dataset-used-by', {}, { timeout: 5000 })
    const classes = within(usedBy).getByTestId('dataset-used-by-classes')
    expect(within(classes).getByRole('link', { name: 'IPaper' })).toHaveAttribute('href', '/classes/IPaper')
    // acm is one of IPaper's two sources in the demo scenario.
    expect(classes).toHaveTextContent('one of its 2 sources')
    const products = within(usedBy).getByTestId('dataset-used-by-products')
    expect(within(products).getByRole('link', { name: 'High-impact papers by country' }))
      .toHaveAttribute('href', '/products/prod-demo-1')
    expect(usedBy).toHaveTextContent('Enrolled in the model of')
    expect(screen.getByTestId('address')).toHaveTextContent(/\?tab=used-by$/)
  })

  it('the delete names the products it reaches — the same reading as Used by (J2-F14)', async () => {
    server.use(http.get(policiesPath, () => HttpResponse.json([])), demoWorld())
    const user = userEvent.setup()
    openPage()
    await user.click(await screen.findByTestId('dataset-header-delete', {}, { timeout: 5000 }))
    const impact = within(screen.getByRole('alertdialog')).getByTestId('dataset-delete-impact')
    expect(await within(impact).findByText(/^Data products that read it \(2\)$/, {}, { timeout: 5000 })).toBeVisible()
  })

  it('History lists its jobs with their outcome, a failure with its reason', async () => {
    server.use(http.get(policiesPath, () => HttpResponse.json([])), demoWorld())
    useJobsStore.setState({
      loadedAt: Date.now(),
      jobs: {
        j1: {
          id: 'j1', projectId: DEMO_PROJECT_ID, jobType: 'dataset:refresh', status: 'FAILED',
          parameters: { datasetId: DEMO_DATASET.acm }, progressStage: null, progressPercent: null, result: null,
          errorCode: 'X', errorMessage: 'the source refused the connection', createdBy: null,
          createdAt: '2026-09-30T10:00:00Z', startedAt: '2026-09-30T10:00:01Z', finishedAt: '2026-09-30T10:00:05Z',
        },
      },
    } as never)
    const user = userEvent.setup()
    openPage(`/datasets/${DEMO_DATASET.acm}?tab=history`)
    const history = await screen.findByTestId('dataset-history', {}, { timeout: 5000 })
    const job = within(history).getByTestId('dataset-history-job')
    expect(job).toHaveTextContent('Refresh (copy taken again)')
    expect(job).toHaveTextContent('failed')
    expect(job).toHaveTextContent('the source refused the connection')
    await user.click(screen.getByRole('tab', { name: 'Overview' }))
  })

  it('History says a failed jobs read, with Retry — never "Reading…" for ever (review 2 of C1)', async () => {
    let jobsReads = 0
    server.use(
      http.get(policiesPath, () => HttpResponse.json([])),
      http.get('/api/jobs', () => {
        jobsReads += 1
        return HttpResponse.json([])
      }),
      demoWorld(),
    )
    // The first GET /api/jobs answered 500: the store says so and has never loaded.
    useJobsStore.setState({ loadState: 'error', loadError: 'Internal Server Error', loadedAt: null } as never)
    const user = userEvent.setup()
    openPage(`/datasets/${DEMO_DATASET.acm}?tab=history`)
    const banner = await screen.findByTestId('dataset-history-jobs-error', {}, { timeout: 5000 })
    expect(banner).toHaveTextContent('Couldn’t read the workspace’s jobs')
    expect(banner).toHaveTextContent('Internal Server Error')
    expect(screen.getByTestId('dataset-history')).not.toHaveTextContent('Reading the workspace’s jobs')

    await user.click(within(banner).getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText(/No job of this dataset is among the workspace’s recent jobs/, {}, { timeout: 5000 })).toBeVisible()
    expect(jobsReads).toBe(1)
    expect(screen.queryByTestId('dataset-history-jobs-error')).toBeNull()
  }, 15_000)

  it('a preview answering after another dataset was opened is not shown as that one\'s (review 3 of C1)', async () => {
    let releaseA: () => void = () => {}
    const aHeld = new Promise<void>((resolve) => { releaseA = resolve })
    const asked: string[] = []
    server.use(
      http.get('/api/projects/:p/repositories/:r/datasets/refresh-policies', () => HttpResponse.json([])),
      http.get('/api/projects/:p/repositories/:r/datasets/:d/preview', async ({ params }) => {
        const id = String(params.d)
        asked.push(id)
        if (id === DEMO_DATASET.acm) await aHeld
        return HttpResponse.json({ headers: ['row'], rows: [[id === DEMO_DATASET.acm ? 'ROW-OF-A' : 'ROW-OF-B']] })
      }),
      demoWorld(),
    )
    const user = userEvent.setup()
    openPage(`/datasets/${DEMO_DATASET.acm}?tab=preview`, `/datasets/${DEMO_DATASET.researchers}?tab=preview`)
    await waitFor(() => expect(asked).toEqual([DEMO_DATASET.acm]), { timeout: 5000 })

    // A's preview is still out when B opens in the same view.
    await user.click(screen.getByRole('button', { name: /^go / }))
    await waitFor(() => expect(screen.getByTestId('dataset-detail-name')).toHaveTextContent('researchers'), { timeout: 5000 })
    releaseA()

    // B asks for its own rows, and A's answer never lands under B's name.
    expect(await screen.findByText('ROW-OF-B', {}, { timeout: 5000 })).toBeVisible()
    expect(asked).toEqual([DEMO_DATASET.acm, DEMO_DATASET.researchers])
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByText('ROW-OF-A')).toBeNull()
  }, 15_000)

  it('offers Refresh only for a dataset with an upstream to read again', async () => {
    server.use(http.get(policiesPath, () => HttpResponse.json([])), demoWorld())
    const first = openPage()
    await screen.findByTestId('dataset-detail', {}, { timeout: 5000 })
    expect(screen.getByTestId('dataset-header-edit')).toBeVisible()
    expect(screen.queryByTestId('dataset-header-refresh')).toBeNull()
    first.unmount()

    server.use(http.get(policiesPath, () => HttpResponse.json([policy()])))
    openPage()
    expect(await screen.findByTestId('dataset-header-refresh', {}, { timeout: 5000 })).toHaveTextContent('Refresh')
  })

  // An uploaded file has no source to change, so the check could only ever answer "not changed".
  it('offers Check for schema changes only for a dataset with an upstream to read', async () => {
    server.use(http.get(policiesPath, () => HttpResponse.json([])), demoWorld())
    const first = openPage()
    await screen.findByTestId('dataset-detail', {}, { timeout: 5000 })
    await waitFor(() => expect(screen.queryByTestId('dataset-review-drift')).toBeNull())
    first.unmount()

    server.use(http.get(policiesPath, () => HttpResponse.json([policy()])))
    openPage()
    expect(await screen.findByTestId('dataset-header-refresh', {}, { timeout: 5000 })).toBeVisible()
    expect(screen.getByTestId('dataset-review-drift')).toHaveTextContent('Check for schema changes')
  })

  it('a labelled dataset: the header shows the label over the identifier, and a refused Refresh names the label (C3 composed with C1, UI-OD8)', async () => {
    const label = 'ACM papers (quarterly export)'
    server.use(
      http.get(policiesPath, () => HttpResponse.json([policy()])),
      http.get('/api/datasets', () => HttpResponse.json(
        (resolveDemoRequest('/datasets', { method: 'GET' }) as Dataset[]).map((d) =>
          d.id === DEMO_DATASET.acm ? { ...d, displayLabel: label } : d),
      )),
      http.post(`/api/projects/${DEMO_PROJECT_ID}/repositories/${DEMO_REPO.acm}/datasets/${DEMO_DATASET.acm}/refresh`, () =>
        HttpResponse.json({ title: 'Conflict', detail: 'a refresh is already running' }, { status: 409 })),
      demoWorld(),
    )
    const user = userEvent.setup()
    openPage()
    const page = await screen.findByTestId('dataset-detail', {}, { timeout: 5000 })
    // One name test id, on the identifier the e2e page object reads; the label is the title above.
    expect(within(page).getAllByTestId('dataset-detail-name')).toHaveLength(1)
    expect(within(page).getByTestId('dataset-detail-name')).toHaveTextContent(/^acm_papers\.csv$/)
    expect(within(page).getByTestId('dataset-detail-label')).toHaveTextContent(label)

    await user.click(await within(page).findByTestId('dataset-header-refresh', {}, { timeout: 5000 }))
    expect(await screen.findByTestId('datasets-toast', {}, { timeout: 5000 })).toHaveTextContent(`Refresh of ${label} could not start`)
  }, 15_000)
})

/**
 * A schedule saved while a settling job re-reads the policy (J2-F11) must stand. The reads the
 * settle issues are sequenced AFTER the write when the user is quick, yet they can reach the server
 * BEFORE it and carry the old policy — and the newest read used to win over the write (a6-refresh
 * on UI Tier D's gate: "on request only" after "every hour" was saved, and no next run). The write
 * now settles it with a read of its own, newest of all.
 */
/** The job events stream a live job opens: jsdom has no EventSource, and the test needs none. */
class SilentEventSource {
  onmessage: unknown = null
  onerror: unknown = null
  addEventListener() {}
  removeEventListener() {}
  close() {}
}

describe('a schedule saved while a settling job re-reads the policy', () => {
  beforeEach(() => vi.stubGlobal('EventSource', SilentEventSource))
  afterEach(() => vi.unstubAllGlobals())

  it('stands: the write wins over a read that reached the server first', async () => {
    let current = policy()
    let release: () => void = () => {}
    const held = new Promise<void>((r) => { release = r })
    let releaseList: () => void = () => {}
    const listHeld = new Promise<void>((r) => { releaseList = r })
    let hold = false
    let readsSinceHold = 0
    let written = false
    server.use(
      http.get(policiesPath, async () => {
        // What the server holds when the read ARRIVES: the settle's reads arrive before the write.
        const answer = [{ ...current }]
        if (hold) {
          readsSinceHold += 1
          await held
        }
        return HttpResponse.json(answer)
      }),
      // The settle re-reads the row first and the policy after it: the row read is held so that
      // second policy read is issued after the write — sequenced newer, yet served with the old policy.
      http.get(`/api/projects/${DEMO_PROJECT_ID}/repositories/${DEMO_REPO.acm}/datasets`, async () => {
        if (hold) await listHeld
        return undefined
      }),
      http.put(`/api/projects/${DEMO_PROJECT_ID}/repositories/${DEMO_REPO.acm}/datasets/${DEMO_DATASET.acm}/refresh-policy`, async () => {
        // The write lands only once both of the settle's reads have reached the server.
        while (readsSinceHold < 2) await new Promise((r) => setTimeout(r, 5))
        current = { ...current, policy: 'EVERY', intervalSeconds: 3600, nextRunAt: '2026-10-02T08:02:30Z' }
        written = true
        return HttpResponse.json(current)
      }),
      demoWorld(),
    )
    useJobsStore.setState({
      loadedAt: Date.now(),
      jobs: {
        j1: {
          id: 'j1', projectId: DEMO_PROJECT_ID, jobType: 'dataset:refresh', status: 'RUNNING',
          parameters: { datasetId: DEMO_DATASET.acm }, progressStage: null, progressPercent: null, result: null,
          errorCode: null, errorMessage: null, createdBy: null,
          createdAt: '2026-10-02T07:00:00Z', startedAt: '2026-10-02T07:00:01Z', finishedAt: null,
        },
      },
    } as never)
    const user = userEvent.setup()
    openPage()
    const select = await screen.findByTestId('dataset-refresh-policy-select', {}, { timeout: 5000 })
    expect(select).toHaveValue('MANUAL')

    // The job settles: the page re-reads the row and the policy (J2-F11).
    hold = true
    act(() => useJobsStore.setState((s) => ({
      jobs: { ...s.jobs, j1: { ...s.jobs.j1, status: 'SUCCEEDED', finishedAt: '2026-10-02T07:00:09Z' } },
    }) as never))
    await waitFor(() => expect(readsSinceHold).toBe(1))
    // The person saves a schedule; the settle's second read goes out after it.
    await user.selectOptions(select, '3600')
    releaseList()
    await waitFor(() => expect(written).toBe(true), { timeout: 5000 })
    // The write has answered; the reads held with the old policy now answer too.
    await new Promise((r) => setTimeout(r, 50))
    release()

    expect(await screen.findByTestId('dataset-refresh-next', {}, { timeout: 5000 })).toHaveTextContent('next run')
    await waitFor(() => expect(screen.getByTestId('dataset-refresh-policy-select')).toHaveValue('3600'))
  }, 15_000)
})

/**
 * The page decides whether a dataset is read live and tells the Profile tab: a dataset read live
 * has no copy by design, so the tab must not show the error a missing copy deserves.
 */
describe('the Profile tab of a dataset with no stored copy', () => {
  function withoutCopy(repository: Partial<DataRepository>) {
    server.use(
      http.get(policiesPath, () => HttpResponse.json([])),
      http.get('/api/repositories', () => HttpResponse.json(
        DEMO_REPOSITORIES.map((r) => (r.id === DEMO_REPO.acm ? { ...r, ...repository } : r)),
      )),
      http.get('/api/datasets', () => HttpResponse.json(
        (resolveDemoRequest('/datasets', { method: 'GET' }) as Dataset[]).map((d) =>
          d.id === DEMO_DATASET.acm ? { ...d, snapshotId: undefined } : d),
      )),
      http.get(`/api/projects/${DEMO_PROJECT_ID}/repositories/${DEMO_REPO.acm}/datasets/${DEMO_DATASET.acm}/profiles`,
        () => HttpResponse.json({ datasetId: DEMO_DATASET.acm, groups: [] })),
      demoWorld(),
    )
    openPage(`/datasets/${DEMO_DATASET.acm}?tab=profile`)
  }

  it('says, without the error line, that a dataset read live has no copy to profile', async () => {
    withoutCopy({ type: 'RELATIONAL_DB', engine: 'POSTGRESQL', federated: true } as Partial<DataRepository>)
    expect(await screen.findByTestId('dataset-profile-live', {}, { timeout: 5000 }))
      .toHaveTextContent('This dataset is read live from its source. There is no stored copy to profile.')
    expect(screen.queryByTestId('dataset-profile-no-copy')).toBeNull()
  })

  it('keeps the error line for an upload that should have a copy and has none', async () => {
    withoutCopy({})
    expect(await screen.findByTestId('dataset-profile-no-copy', {}, { timeout: 5000 }))
      .toHaveTextContent('This dataset has no stored copy yet, so there is nothing to profile.')
    expect(screen.queryByTestId('dataset-profile-live')).toBeNull()
  })
})
