import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '@/test/server'
import { demoWorld } from '@/test/handlers'
import { renderAt } from '@/test/routing'
import { fillEditor, mountWorkbench } from '@/test/workbench'
import { useProjectsStore } from '@/stores/projectsStore'
import { useAuthStore } from '@/stores/authStore'
import { useJobsStore } from '@/stores/jobsStore'
import {
  DEMO_DATASET, DEMO_PROJECT, DEMO_PROJECT_ID, DEMO_REPO, DEMO_VIEWER_PROJECT, DEMO_VIEWER_PROJECT_ID,
} from '@/services/demo/demoWorld'
import { OWNER_OUTSIDE_REASON, VIEWER_REASON } from '@/lib/projectAccess'
import type { DriftReport, Project, TenantMembership } from '@/services/types'
import { RepositoriesListView } from './RepositoriesListView'
import { DatasetsListView } from './DatasetsListView'
import { AlignmentsView } from './AlignmentsView'
import { VersionsView } from './VersionsView'
import { ProductsView } from './ProductsView'
import { ProjectListView } from './ProjectListView'

/** A breaking rename with one accepted alignment on it: the review offers Apply and Repair. */
const BREAKING_RENAME: DriftReport = {
  datasetId: DEMO_DATASET.trials,
  baselineHash: 'before',
  candidateHash: 'after',
  impacts: [{
    change: {
      kind: 'COLUMN_RENAMED', classIri: 'urn:trials', propertyIri: 'urn:trials/phase',
      replacementIri: 'urn:trials/trial_phase', before: 'phase', after: 'trial_phase', confidence: 0.9,
      detail: 'phase renamed to trial_phase',
    },
    severity: 'BREAKING',
    affected: [{ mappingId: 'm1', kind: 'datatype', status: 'ACCEPTED', matchedIri: 'urn:i/phase' }],
    reason: 'An accepted alignment points at phase.',
  }],
}

/**
 * The project boundary as each page family shows it, over the demo world: one project the person
 * runs, and a second whose role each case sets — an editor changes it like their own, a viewer and
 * an organization owner outside it see every page with each change disabled and one sentence
 * saying why, and the reads (previews, queries) stay theirs.
 */

type Standing = Project['myRole']
const CASES: Array<{ standing: Standing; owner: boolean; reason: string | null }> = [
  { standing: 'EDITOR', owner: false, reason: null },
  { standing: 'VIEWER', owner: false, reason: VIEWER_REASON },
  { standing: 'OWNER_NOT_MEMBER', owner: true, reason: OWNER_OUTSIDE_REASON },
]

/** The demo's two projects, the second (or, with `first`, the first) held with `standing`. */
function projectsWith(standing: Standing, first = false): Project[] {
  return first
    ? [{ ...DEMO_PROJECT, myRole: standing }, DEMO_VIEWER_PROJECT]
    : [DEMO_PROJECT, { ...DEMO_VIEWER_PROJECT, myRole: standing }]
}

function stand(standing: Standing, owner: boolean, { first = false, active = DEMO_VIEWER_PROJECT_ID } = {}) {
  const projects = projectsWith(standing, first)
  server.use(http.get('/api/projects', () => HttpResponse.json(projects)), demoWorld())
  useProjectsStore.setState({ projects, status: 'ready', activeProjectId: active, loadError: null, error: null })
  useAuthStore.setState({
    activeTenant: owner ? { tenantId: 't', slug: 'demo-org', name: 'Demo', role: 'OWNER', joinedAt: '' } as TenantMembership : null,
  })
}

/** A control is refused with the visible sentence, and points at it; or it is simply enabled. */
function expectRefused(control: HTMLElement, reason: string | null) {
  if (reason === null) {
    expect(control).toBeEnabled()
    expect(screen.queryByText(reason ?? '\u0000', { exact: false })).toBeNull()
    return
  }
  expect(control).toBeDisabled()
  const noteId = control.getAttribute('aria-describedby')
  expect(noteId, 'the disabled control names the sentence that explains it').toBeTruthy()
  expect(document.getElementById(noteId!)).toHaveTextContent(reason)
  expect(document.getElementById(noteId!)).toBeVisible()
}

// Each case mounts a whole page over the demo world; on a loaded machine that outruns 5 s.
vi.setConfig({ testTimeout: 20_000 })

beforeEach(() => {
  useJobsStore.setState({ jobs: {}, loadedAt: Date.now() } as never)
})
afterEach(() => {
  useAuthStore.setState({ activeTenant: null })
})

describe.each(CASES)('as $standing of the second project', ({ standing, owner, reason }) => {
  it('Repositories: its repository\'s edit and delete follow the role; the other project\'s stay', async () => {
    stand(standing, owner)
    renderAt('/repositories', [['/repositories', <RepositoriesListView />]])
    const remove = await screen.findByTestId('repos-delete-Trial Registry', {}, { timeout: 5000 })
    expectRefused(remove, reason)
    expectRefused(screen.getByRole('button', { name: 'Edit Trial Registry' }), reason)
    // Adding datasets is a link where the person may change the project, a disabled button where not.
    const add = screen.getByTestId('repos-add-datasets-Trial Registry')
    expect(add.tagName).toBe(reason === null ? 'A' : 'BUTTON')
    if (reason !== null) expectRefused(add, reason)
    expect(screen.getByTestId('repos-delete-ACM Digital Library')).toBeEnabled()
  })

  it('Datasets: its dataset\'s edit and remove follow the role; the other project\'s stay', async () => {
    stand(standing, owner)
    renderAt('/datasets', [['/datasets', <DatasetsListView />]])
    const edit = await screen.findByTestId('datasets-edit-trials.csv', {}, { timeout: 5000 })
    expectRefused(edit, reason)
    expectRefused(screen.getByTestId('datasets-delete-trials.csv'), reason)
    expect(screen.getByTestId('datasets-edit-acm_papers.csv')).toBeEnabled()
  })

  it('Datasets: a link that adds to its repository opens the sheet, or says why it cannot', async () => {
    stand(standing, owner)
    renderAt(`/datasets?add=${DEMO_REPO.trials}`, [['/datasets', <DatasetsListView />]])
    if (reason === null) {
      expect(await screen.findByRole('dialog', {}, { timeout: 5000 })).toBeVisible()
      expect(screen.queryByTestId('datasets-add-read-only')).toBeNull()
    } else {
      const notice = await screen.findByTestId('datasets-add-read-only', {}, { timeout: 5000 })
      expect(notice).toHaveTextContent(`Datasets cannot be added to Trial Registry here. ${reason}`)
      expect(screen.queryByRole('dialog')).toBeNull()
    }
  })

  it('Alignments: the stage opens, and removing an enrolled source follows the role', async () => {
    stand(standing, owner)
    renderAt('/alignments?stage=sources', [['/alignments', <AlignmentsView />]])
    const remove = await screen.findByTestId('align-sources-remove-trials.csv', {}, { timeout: 5000 })
    expectRefused(remove, reason)
    // Only an owner outside the project can add themself, so only they are sent to its members.
    const members = screen.queryByRole('link', { name: /^Open its members/ })
    if (reason === OWNER_OUTSIDE_REASON) expect(members).toHaveAttribute('href', `/projects?project=${DEMO_VIEWER_PROJECT_ID}`)
    else expect(members).toBeNull()
  })

  it('Versions: Promote of its draft follows the role', async () => {
    stand(standing, owner)
    renderAt('/versions', [['/versions', <VersionsView />]])
    const promote = await screen.findByRole('button', { name: 'Promote v2 (this project)' }, { timeout: 5000 })
    expectRefused(promote, reason)
  })

  it('Products: refresh follows the role; reading a product through the agents panel stays', async () => {
    stand(standing, owner, { first: true, active: DEMO_PROJECT_ID })
    renderAt('/products', [['/products', <ProductsView cubesEnabled={false} />]])
    const refresh = await screen.findByTestId('materialize-High-impact papers by country', {}, { timeout: 5000 })
    expectRefused(refresh, reason)
    expect(screen.getByTestId('use-with-agents-High-impact papers by country')).toBeEnabled()
  })

  it('Workbench: a query runs; saving it as a product follows the role', async () => {
    stand(standing, owner)
    const user = await mountWorkbench({ waitForClass: 'IPaper', project: null })
    fillEditor('SELECT IPaper.title FROM IPaper')
    await user.click(screen.getByTestId('oql-run'))
    await screen.findByTestId('oql-results', {}, { timeout: 5000 })
    // The workbench's project switcher says the standing in a project the person only reads.
    const label = { EDITOR: '', VIEWER: ' (viewer)', OWNER_NOT_MEMBER: ' (not a member)' }[standing as string]
    const options = Array.from(screen.getByTestId('wb-ws-project').querySelectorAll('option')).map((o) => o.textContent)
    expect(options).toContain(`${DEMO_VIEWER_PROJECT.name}${label}`)
    const save = screen.getByTestId('oql-save-product')
    if (reason === null) {
      expect(save).toBeEnabled()
    } else {
      expect(save).toBeDisabled()
      expect(screen.getByTestId('oql-save-product-reason')).toHaveTextContent(reason)
      expect(save).toHaveAttribute('aria-describedby', 'oql-save-product-reason')
    }
  })

  it('Dataset page: reviewing drift is a read; the decisions in the review follow the role', async () => {
    stand(standing, owner)
    server.use(http.get(
      `/api/projects/${DEMO_VIEWER_PROJECT_ID}/repositories/${DEMO_REPO.trials}/datasets/${DEMO_DATASET.trials}/drift`,
      () => HttpResponse.json(BREAKING_RENAME),
    ), http.get(
      // An upstream to read: an uploaded file has none, and is offered no check.
      `/api/projects/${DEMO_VIEWER_PROJECT_ID}/repositories/${DEMO_REPO.trials}/datasets/refresh-policies`,
      () => HttpResponse.json([{
        datasetId: DEMO_DATASET.trials, sourceTable: 'trials', policy: 'MANUAL', intervalSeconds: null,
        lastRefreshAt: null, nextRunAt: null, stalenessSeconds: null, lastError: null,
      }]),
    ))
    const user = userEvent.setup()
    renderAt(`/datasets/${DEMO_DATASET.trials}`, [['/datasets/:datasetId', <DatasetsListView />]])
    const review = await screen.findByTestId('dataset-review-drift', {}, { timeout: 5000 })
    expectRefused(screen.getByTestId('dataset-header-edit'), reason)
    expectRefused(screen.getByTestId('dataset-header-delete'), reason)
    // The server answers this read to anyone who reads the project.
    expect(review).toBeEnabled()
    await user.click(review)
    await screen.findByTestId('drift-panel', {}, { timeout: 5000 })
    expectRefused(screen.getByTestId('drift-force'), reason)
    expectRefused(screen.getByTestId('drift-repair'), reason)
    expect(screen.getByTestId('drift-cancel')).toBeEnabled()
  })

  it.each([
    ['profile', ['dataset-refresh-profile', 'dataset-run-profiling']],
    ['wrapper', ['dataset-wrapper-save']],
  ])('Dataset page, %s tab: its change follows the role', async (tab, testIds) => {
    stand(standing, owner)
    renderAt(`/datasets/${DEMO_DATASET.trials}?tab=${tab}`, [['/datasets/:datasetId', <DatasetsListView />]])
    const control = await waitFor(() => {
      const found = testIds.map((id) => screen.queryByTestId(id)).find((el) => el !== null)
      expect(found, `one of ${testIds.join(', ')}`).toBeTruthy()
      return found!
    }, { timeout: 5000 })
    if (reason === null) await waitFor(() => expect(control).toBeEnabled())
    expectRefused(control, reason)
  })

  it('Product page: refresh and delete follow the role; the agents panel stays', async () => {
    stand(standing, owner, { first: true, active: DEMO_PROJECT_ID })
    renderAt('/products/prod-demo-1', [['/products/:productId', <ProductsView cubesEnabled={false} />]])
    const remove = await screen.findByTestId('product-delete', {}, { timeout: 5000 })
    expectRefused(remove, reason)
    expectRefused(screen.getByTestId('product-header-refresh'), reason)
    expect(screen.getByTestId('product-header-agents')).toBeEnabled()
  })

  it('Alignments: rebuilding the draft follows the role', async () => {
    stand(standing, owner)
    renderAt('/alignments?stage=compile', [['/alignments', <AlignmentsView />]])
    const integrate = await screen.findByTestId('align-integrate', {}, { timeout: 5000 })
    await waitFor(() => expect(integrate).toHaveTextContent('(1 sources)'))
    expectRefused(integrate, reason)
  })

  it('Projects: the list says the person\'s role in each project', async () => {
    stand(standing, owner)
    useProjectsStore.setState({ status: 'idle' })
    renderAt('/projects', [['/projects', <ProjectListView />]])
    const role = await screen.findByTestId(`projects-role-${DEMO_VIEWER_PROJECT.name}`, {}, { timeout: 5000 })
    expect(role).toHaveTextContent({ EDITOR: 'Editor', VIEWER: 'Viewer', OWNER_NOT_MEMBER: 'Not a member' }[standing as string]!)
    expect(screen.getByTestId(`projects-role-${DEMO_PROJECT.name}`)).toHaveTextContent('Admin')
  })
})

describe('a change the server refuses for want of a role', () => {
  it('shows the server\'s sentence, re-reads the projects, and then disables what it refused', async () => {
    const sentence = 'You are a viewer of this project now. Ask one of its admins for the editor role.'
    let projectReads = 0
    let demoted = false
    stand('EDITOR', false, { first: true, active: DEMO_PROJECT_ID })
    server.use(
      http.get('/api/projects', () => {
        projectReads += 1
        return HttpResponse.json(projectsWith(demoted ? 'VIEWER' : 'EDITOR', true))
      }),
      http.post(`/api/projects/${DEMO_PROJECT_ID}/products/:productId/materialize`, () => {
        demoted = true
        return HttpResponse.json(
          { status: 403, title: 'Forbidden', detail: sentence, errorCode: 'PROJECT_ROLE_REQUIRED' },
          { status: 403, headers: { 'Content-Type': 'application/problem+json' } },
        )
      }),
    )
    const user = userEvent.setup()
    renderAt('/products', [['/products', <ProductsView cubesEnabled={false} />]])
    const refresh = await screen.findByTestId('materialize-High-impact papers by country', {}, { timeout: 5000 })
    expect(refresh).toBeEnabled()
    await user.click(refresh)
    expect(await screen.findByText(sentence)).toBeVisible()
    await waitFor(() => expect(projectReads).toBeGreaterThan(0))
    await waitFor(() => expect(screen.getByTestId('materialize-High-impact papers by country')).toBeDisabled())
    expect(within(document.body).getAllByText(VIEWER_REASON, { exact: false }).length).toBeGreaterThan(0)
  })
})

// Two sentences saying one thing read as two warnings: a viewer of every project sees the reason
// once, in the note that names the project, and the page's disabled buttons point at it.
describe('a viewer of every project', () => {
  function viewEverything() {
    const projects: Project[] = [{ ...DEMO_PROJECT, myRole: 'VIEWER' }, { ...DEMO_VIEWER_PROJECT, myRole: 'VIEWER' }]
    server.use(http.get('/api/projects', () => HttpResponse.json(projects)), demoWorld())
    useProjectsStore.setState({ projects, status: 'ready', activeProjectId: DEMO_PROJECT_ID, loadError: null, error: null })
  }

  it('Repositories: Register and Test all point at the project note, and the reason is not said twice', async () => {
    viewEverything()
    renderAt('/repositories', [['/repositories', <RepositoriesListView />]])
    await screen.findByTestId('repos-delete-Trial Registry', {}, { timeout: 5000 })
    expectRefused(screen.getByTestId('repos-new-button'), VIEWER_REASON)
    expect(document.getElementById('repos-register-reason')).toBeEmptyDOMElement()
    // Test all reaches every project's repositories, so it names every project's note.
    const testAll = screen.getByTestId('repos-test-all')
    expect(testAll).toBeDisabled()
    const notes = (testAll.getAttribute('aria-describedby') ?? '').split(' ')
    expect(notes).toHaveLength(2)
    for (const id of notes) expect(document.getElementById(id)).toHaveTextContent(VIEWER_REASON)
  })

  it('Datasets: Add datasets points at the project note, and the reason is not said twice', async () => {
    viewEverything()
    renderAt('/datasets', [['/datasets', <DatasetsListView />]])
    await screen.findByTestId('datasets-edit-trials.csv', {}, { timeout: 5000 })
    expectRefused(screen.getByTestId('datasets-register-button'), VIEWER_REASON)
    expect(document.getElementById('datasets-register-reason')).toBeEmptyDOMElement()
  })
})
