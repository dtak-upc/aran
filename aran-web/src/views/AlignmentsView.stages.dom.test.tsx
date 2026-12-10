import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { AlignmentsView } from './AlignmentsView'
import { server } from '@/test/server'
import { renderAt } from '@/test/routing'
import useProjectsStore from '@/stores/projectsStore'
import { useJobsStore } from '@/stores/jobsStore'
import { api } from '@/services/api'
import { SOURCE_NS } from '@/lib/iri'
import { axeViolations } from '@/test/axe'
import type { IntegrationModelBundle, Job, ModelMapping, ModelValidation } from '@/services/types'
import type { QueryClient } from '@tanstack/react-query'
import { createQueryClient, wireCacheInvalidation } from '@/services/queryClient'
import { announceServerChange, onServerChange } from '@/services/serverChanges'

/**
 * The Alignments stage layout (UI Tier C2) in the DOM, over MSW answering the real `api.ts`: what
 * each finding promised, observed as requests sent and words on screen — never as component state.
 */

const ACM = `${SOURCE_NS}d1/acm`
const RES = `${SOURCE_NS}d2/researchers`

function graph(datasetId: string, cls: string, props: string[]) {
  return {
    datasetId, graphUri: `urn:aran:source:${datasetId}`, tripleCount: 1, empty: false,
    nodes: [
      { id: cls, iri: cls, label: cls.split('/').pop(), type: 'class' },
      ...props.map((p) => ({ id: `${cls}/${p}`, iri: `${cls}/${p}`, label: p, type: 'datatype' })),
    ],
    edges: props.map((p) => ({ source: `${cls}/${p}`, target: cls, label: 'domain' })),
  }
}

interface World {
  model: IntegrationModelBundle
  enrolled: string[]
  added: Array<Record<string, unknown>>
  patched: Array<{ id: string; body: Record<string, unknown> }>
  kept: Array<Record<string, unknown>>
  validations: number
  refuse: Record<string, string>
  validation: ModelValidation
}

let world: World

function emptyModel(): IntegrationModelBundle {
  return {
    model: { id: 'm1', projectId: 'p1', createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z',
      activeIntegrationRunId: null, rebuildRequired: false },
    sources: [], mappings: [], constraints: [], integratedDatasetIds: [],
    latestDraftRun: null, baselineVersionId: null, activeVersion: null,
  } as IntegrationModelBundle
}

function answer() {
  server.use(
    http.get('/api/projects', () => HttpResponse.json([{ id: 'p1', name: 'papers', color: '#123456' }])),
    http.get('/api/repositories', () => HttpResponse.json([{ id: 'r1', projectId: 'p1', tenantId: 't', name: 'uploads', type: 'FILE_SYSTEM', description: '' }])),
    http.get('/api/datasets', () => HttpResponse.json([
      { id: 'd1', repositoryId: 'r1', name: 'acm.csv', description: '', snapshotId: 's1', bootstrapStatus: 'READY', accessMode: 'SNAPSHOT' },
      { id: 'd2', repositoryId: 'r1', name: 'researchers.csv', description: '', snapshotId: 's2', bootstrapStatus: 'READY', accessMode: 'SNAPSHOT' },
    ])),
    http.get('/api/projects/p1/model', () => HttpResponse.json(world.model)),
    http.post('/api/projects/p1/model/sources', async ({ request }) => {
      const { datasetId } = (await request.json()) as { datasetId: string }
      world.enrolled.push(datasetId)
      world.model = { ...world.model, sources: [...world.model.sources,
        { id: `s-${datasetId}`, datasetId, classIri: datasetId === 'd1' ? ACM : RES, wrapperSql: null }] }
      return HttpResponse.json([])
    }),
    http.post('/api/projects/p1/model/mappings', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>
      world.added.push(body)
      const m = { id: `m${world.added.length}`, status: 'ACCEPTED', evidence: null, author: null, comment: null,
        createdAt: '2026-09-02T00:00:00Z', label: null, ...body } as ModelMapping
      world.model = { ...world.model, mappings: [...world.model.mappings, m] }
      return HttpResponse.json(m, { status: 201 })
    }),
    http.patch('/api/projects/p1/model/mappings/:id', async ({ params, request }) => {
      const id = String(params.id)
      const body = (await request.json()) as Record<string, unknown>
      world.patched.push({ id, body })
      if (world.refuse[id]) {
        return HttpResponse.json({ title: 'Bad Request', status: 400, detail: world.refuse[id] }, { status: 400 })
      }
      // As IntegrationModelService.reviewMapping: an absent comment keeps the stored one, a sent one
      // (even empty) replaces it.
      world.model = { ...world.model, mappings: world.model.mappings.map((m) => (m.id === id
        ? { ...m, status: body.status as ModelMapping['status'], ...(body.label ? { label: String(body.label) } : {}),
          ...(typeof body.comment === 'string' ? { comment: body.comment.trim() } : {}) }
        : m)) }
      return new HttpResponse(null, { status: 204 })
    }),
    http.post('/api/projects/p1/model/suggestions/joins', async ({ request }) => {
      const { candidates } = (await request.json()) as { candidates: Array<Record<string, unknown>> }
      world.kept.push(...candidates)
      const rows = candidates.map((c, i) => ({
        id: `k${i}`, kind: 'join', sourceIri: c.iriA, targetIri: c.iriB, label: c.label, status: 'SUGGESTED',
        evidence: c.evidence, author: null, comment: null, createdAt: '2026-09-03T00:00:00Z',
      })) as ModelMapping[]
      world.model = { ...world.model, mappings: [...world.model.mappings, ...rows] }
      return HttpResponse.json(rows)
    }),
    http.post('/api/projects/p1/model/validate', () => {
      world.validations += 1
      return HttpResponse.json(world.validation)
    }),
    http.post('/api/operators/query-engine/invoke', () =>
      HttpResponse.json({ success: true, data: { evidence: JSON.stringify({ classes: [], edges: [] }) } })),
    http.get('/api/graph/source/d1', () => HttpResponse.json(graph('d1', ACM, ['title', 'author_ref']))),
    http.get('/api/graph/source/d2', () => HttpResponse.json(graph('d2', RES, ['name', 'rid']))),
  )
}

function renderView(entry = '/alignments', client?: QueryClient) {
  return renderAt(entry, [['/alignments', <AlignmentsView />]], client)
}

/** Pick a dataset on one side and wait for its schema to be on screen. */
async function choose(user: ReturnType<typeof userEvent.setup>, side: 'left' | 'right', datasetId: string) {
  const select = await screen.findByTestId(`align-${side}-select`)
  await waitFor(() => expect(within(select).getAllByRole('option').length).toBeGreaterThan(2))
  await user.selectOptions(select, datasetId)
  await screen.findByTestId(`align-${side}-view-list`)
}

beforeEach(() => {
  useProjectsStore.setState({ projects: [], status: 'idle', activeProjectId: null } as never)
  world = {
    model: emptyModel(), enrolled: [], added: [], patched: [], kept: [], validations: 0, refuse: {},
    validation: { status: 'ok', errorCode: null, message: null, integratedClasses: [], appliedMappingIds: [], deferred: [] },
  }
  answer()
})

const followJob = useJobsStore.getState().follow

afterEach(() => {
  vi.restoreAllMocks()
  useJobsStore.setState({ follow: followJob, jobs: {} })
})

describe('Align: browsing a schema does not enrol it (J4-F15)', () => {
  it('picks a dataset without enrolling it, and enrols it only when asked', async () => {
    const user = userEvent.setup()
    renderView()
    await choose(user, 'left', 'd1')

    expect(world.enrolled).toEqual([])
    expect(screen.getByText(/Browsing only — acm.csv is not in this model/)).toBeInTheDocument()

    await user.click(screen.getByTestId('align-left-enrol'))
    await screen.findByTestId('align-left-enrolled')
    expect(world.enrolled).toEqual(['d1'])
  })

  it('while the model is unread, or failed, a side panel says so — never "not in this model" (review 2 of C2)', async () => {
    let releaseModel: () => void = () => {}
    const held = new Promise<void>((resolve) => { releaseModel = resolve })
    let failModel = false
    server.use(http.get('/api/projects/p1/model', async () => {
      await held
      return failModel
        ? HttpResponse.json({ title: 'boom', status: 500, detail: 'model store down' }, { status: 500 })
        : HttpResponse.json(world.model)
    }))
    const user = userEvent.setup()
    renderView()
    await choose(user, 'left', 'd1')

    // Still reading: enrolment is being checked, and no Enrol is offered over a guess.
    expect(screen.getByTestId('align-left-enrolment-unknown')).toHaveTextContent('Checking whether acm.csv is in this model…')
    expect(screen.queryByText(/Browsing only/)).toBeNull()
    expect(screen.queryByTestId('align-left-enrol')).toBeNull()

    failModel = true
    releaseModel()
    await waitFor(() => expect(screen.getByTestId('align-left-enrolment-unknown'))
      .toHaveTextContent('Enrollment unknown — the model could not be read'))
    expect(screen.queryByText(/Browsing only/)).toBeNull()
    expect(screen.queryByTestId('align-left-enrol')).toBeNull()
  })

  it('an alignment that needs a dataset enrols it, and says so', async () => {
    const user = userEvent.setup()
    renderView()
    await choose(user, 'left', 'd1')
    await choose(user, 'right', 'd2')
    await user.click(screen.getByTestId('align-left-view-list'))
    await user.click(screen.getByTestId('align-right-view-list'))
    await user.click(screen.getByTestId('align-left-node-acm'))
    await user.click(screen.getByTestId('align-right-node-researchers'))
    await user.click(screen.getByTestId('align-add'))

    await waitFor(() => expect(world.added).toHaveLength(1))
    expect(world.enrolled).toEqual(['d1', 'd2'])
    expect(world.added[0]).toMatchObject({ kind: 'class', sourceIri: ACM, targetIri: RES })
    expect(await screen.findByTestId('align-add-note')).toHaveTextContent('Enrolled acm.csv and researchers.csv in this model')
  })
})

describe('Enroll: a failed read is said, never shown as an empty project or "Not enrolled" (J4-F24)', () => {
  it('a dataset list that failed reads as unread, not as "no datasets yet"', async () => {
    server.use(http.get('/api/datasets', () => HttpResponse.json({ title: 'boom', status: 500 }, { status: 500 })))
    renderView('/alignments?stage=sources')

    await screen.findByTestId('align-datasets-load-error')
    const stage = await screen.findByTestId('align-sources')
    expect(stage).not.toHaveTextContent('no datasets yet')
    expect(stage).not.toHaveTextContent('0 in the project')
    expect(within(stage).getByTestId('align-sources-empty')).toHaveAttribute('data-state', 'error')
  })

  it('an enrolled dataset the failed list could not name is "name unknown", never "not in this project\'s list" (review 2 of C2)', async () => {
    server.use(http.get('/api/datasets', () => HttpResponse.json({ title: 'boom', status: 500 }, { status: 500 })))
    world.model = { ...world.model, sources: [
      { id: 's-d1', datasetId: 'd1', classIri: ACM, wrapperSql: null },
      { id: 's-d2', datasetId: 'd2', classIri: RES, wrapperSql: null },
    ] as IntegrationModelBundle['sources'] }
    renderView('/alignments?stage=sources')

    await screen.findByTestId('align-datasets-load-error')
    const stage = await screen.findByTestId('align-sources')
    await waitFor(() => expect(within(stage).getAllByText('name unknown — the dataset list could not be read')).toHaveLength(2))
    expect(stage).not.toHaveTextContent('not in this project’s list')
  })

  it('a model that could not be read leaves each row\'s enrolment unknown', async () => {
    server.use(http.get('/api/projects/p1/model', () => HttpResponse.json({ title: 'boom', status: 500 }, { status: 500 })))
    renderView('/alignments?stage=sources')

    const row = await screen.findByTestId('align-sources-row-acm.csv')
    await within(row).findByText('Unknown — the model could not be read')
    expect(row).not.toHaveTextContent('Not enrolled')
  })
})

describe('Enroll: several datasets in one gesture', () => {
  it('enrolls the ticked datasets one request each, says what became of each, and reads the model once at the end', async () => {
    let modelReads = 0
    server.use(
      http.get('/api/projects/p1/model', () => { modelReads += 1; return HttpResponse.json(world.model) }),
      http.post('/api/projects/p1/model/sources', async ({ request }) => {
        const { datasetId } = (await request.json()) as { datasetId: string }
        world.enrolled.push(datasetId)
        if (datasetId === 'd2') {
          return HttpResponse.json({ title: 'Not Found', status: 404, detail: 'No bootstrapped source graph for dataset d2.' }, { status: 404 })
        }
        const row = { id: `s-${datasetId}`, datasetId, classIri: ACM, wrapperSql: null }
        world.model = { ...world.model, sources: [...world.model.sources, row] }
        return HttpResponse.json([row], { status: 201 })
      }),
    )
    const user = userEvent.setup()
    renderView('/alignments?stage=sources')

    const all = await screen.findByRole('checkbox', { name: 'All 2 ready to enroll' })
    await user.click(all)
    const readsBefore = modelReads
    await user.click(screen.getByRole('button', { name: 'Enroll selected (2)' }))

    const results = await screen.findByTestId('align-enrol-results')
    await waitFor(() => expect(within(results).getByRole('status'))
      .toHaveTextContent('1 enrolled, 1 failed. A rebuild compiles the enrolled ones: open Compile · Promote.'))
    expect(world.enrolled).toEqual(['d1', 'd2'])
    expect(within(results).getByTestId('align-enrol-result-acm.csv')).toHaveTextContent('— enrolled, 1 source class')
    expect(within(results).getByTestId('align-enrol-result-researchers.csv'))
      .toHaveTextContent('— has no schema yet: its bootstrap has not finished or failed.')
    await waitFor(() => expect(modelReads).toBe(readsBefore + 1))

    // The enrolled one loses its box's tick; the failed one keeps it, so a retry is one press.
    expect(await screen.findByTestId('align-sources-row-acm.csv')).toHaveAttribute('data-enrolled', 'true')
    expect(screen.getByRole('checkbox', { name: 'Select acm.csv' })).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Select researchers.csv' })).toBeChecked()
    expect(screen.getByRole('button', { name: 'Enroll selected (1)' })).toBeEnabled()

    await user.click(within(results).getByRole('button', { name: 'Compile · Promote' }))
    expect(screen.getByTestId('address')).toHaveTextContent('stage=compile')
  })

  it('tells the cache once, at the end of the run, not once per dataset: each re-read of the list costs a graph read per project', async () => {
    const heard: string[] = []
    const stop = onServerChange((change) => heard.push(change))
    try {
      const user = userEvent.setup()
      renderView('/alignments?stage=sources')
      await user.click(await screen.findByRole('checkbox', { name: 'All 2 ready to enroll' }))
      await user.click(screen.getByRole('button', { name: 'Enroll selected (2)' }))
      const results = await screen.findByTestId('align-enrol-results')
      await waitFor(() => expect(within(results).getByRole('status')).toHaveTextContent('2 enrolled.'))
      expect(world.enrolled).toEqual(['d1', 'd2'])
      expect(heard).toEqual(['sources'])
    } finally {
      stop()
    }
  })

  it('stops a run when the person leaves the project: nothing more is sent, and its selection is gone', async () => {
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    server.use(
      http.get('/api/projects', () => HttpResponse.json([
        { id: 'p1', name: 'papers', color: '#123456' }, { id: 'p2', name: 'orders', color: '#654321' },
      ])),
      http.get('/api/projects/p2/model', () => HttpResponse.json({ ...emptyModel(), model: { ...emptyModel().model, projectId: 'p2' } })),
      http.post('/api/projects/p1/model/sources', async ({ request }) => {
        const { datasetId } = (await request.json()) as { datasetId: string }
        world.enrolled.push(datasetId)
        await held
        return HttpResponse.json([], { status: 201 })
      }),
    )
    useProjectsStore.setState({ activeProjectId: 'p1' } as never)
    const user = userEvent.setup()
    renderView('/alignments?stage=sources')

    await user.click(await screen.findByRole('checkbox', { name: 'All 2 ready to enroll' }))
    await user.click(screen.getByRole('button', { name: 'Enroll selected (2)' }))
    await waitFor(() => expect(world.enrolled).toEqual(['d1']))

    // The top bar's switcher moves the working project; the page follows it.
    act(() => useProjectsStore.getState().setActiveProject('p2'))
    release()

    await waitFor(() => expect(screen.queryByTestId('align-enrol-results')).toBeNull())
    // Give a run that did not stop the time to send its next request.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(world.enrolled).toEqual(['d1'])
    expect(screen.queryByRole('checkbox', { checked: true })).toBeNull()
  })
})

describe('Enroll: which version holds each dataset follows the schema, not the project switch', () => {
  it('a promote made after the page loaded moves a row from "not in the active schema yet" to "in v2"', async () => {
    let promoted = false
    server.use(http.get('/api/datasets', () => HttpResponse.json([
      { id: 'd1', repositoryId: 'r1', name: 'acm.csv', description: '', snapshotId: 's1', bootstrapStatus: 'READY',
        accessMode: 'SNAPSHOT', reach: promoted
          ? { state: 'LIVE', versionNumber: 2, draftVersionNumber: null, classes: ['Acm'] }
          : { state: 'IN_DRAFT', versionNumber: 1, draftVersionNumber: 2, classes: [] } },
    ])))
    world.model = { ...world.model, sources: [{ id: 's-d1', datasetId: 'd1', classIri: ACM, wrapperSql: null }] as IntegrationModelBundle['sources'] }
    const client = createQueryClient()
    const unwire = wireCacheInvalidation(client, { channel: null })
    try {
      renderView('/alignments?stage=sources', client)
      const row = await screen.findByTestId('align-sources-row-acm.csv')
      await within(row).findByText(/not in the active schema yet/)

      // What a promote does wherever it is made: the server's answer moves, and the change is announced.
      promoted = true
      announceServerChange('schema')
      await within(row).findByText(/· in v2/)
      expect(row).not.toHaveTextContent('not in the active schema yet')
    } finally {
      unwire()
    }
  })
})

describe('Align: the list twin (J4-F3)', () => {
  it('reaches every element from the keyboard: Tab in, arrows, Enter', async () => {
    const user = userEvent.setup()
    renderView()
    await choose(user, 'left', 'd1')
    await user.click(screen.getByTestId('align-left-view-list'))

    const list = screen.getByRole('listbox', { name: 'Elements of dataset A, acm.csv' })
    list.focus()
    await user.keyboard('{ArrowDown}{Enter}')

    expect(screen.getByRole('option', { name: 'property title' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('align-left-selected')).toHaveTextContent('title')
    expect(screen.getByTestId('align-left-node-title')).toHaveAttribute('data-iri', `${ACM}/title`)
  })

  it('filters the list by name and keeps a match with its class', async () => {
    const user = userEvent.setup()
    renderView()
    await choose(user, 'left', 'd1')
    await user.click(screen.getByTestId('align-left-view-list'))
    await user.type(screen.getByTestId('align-left-search'), 'auth')

    const options = within(screen.getByRole('listbox')).getAllByRole('option').map((o) => o.getAttribute('aria-label'))
    expect(options).toEqual(['class acm', 'property author_ref'])
  })
})

describe('Align: what the alignment will be queried as (J4-F7)', () => {
  it('says before Add that two unaligned classes make a new class, under the name OQL uses', async () => {
    const user = userEvent.setup()
    renderView()
    await choose(user, 'left', 'd1')
    await choose(user, 'right', 'd2')
    await user.click(screen.getByTestId('align-left-view-list'))
    await user.click(screen.getByTestId('align-right-view-list'))
    await user.click(screen.getByTestId('align-left-node-acm'))
    await user.click(screen.getByTestId('align-right-node-researchers'))

    const outcome = await screen.findByTestId('align-outcome')
    expect(outcome).toHaveAttribute('data-kind', 'new')
    expect(outcome).toHaveTextContent('Will be queried as acm_researchers')

    await user.clear(screen.getByTestId('align-label-input'))
    await user.type(screen.getByTestId('align-label-input'), 'I Paper')
    expect(screen.getByTestId('align-outcome')).toHaveTextContent('Will be queried as I_Paper')
  })
})

describe('the stages are tabs, and the stage is in the address', () => {
  it('moves between stages with the arrow keys and writes the stage to the address', async () => {
    const user = userEvent.setup()
    renderView()
    const align = await screen.findByTestId('align-stage-align')
    expect(align).toHaveAttribute('aria-selected', 'true')
    align.focus()
    await user.keyboard('{ArrowRight}')

    const review = screen.getByTestId('align-stage-review')
    expect(review).toHaveFocus()
    expect(review).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('address')).toHaveTextContent('stage=review')
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', review.id)
  })
})

describe('Review: the queue with its evidence, in bulk, with reasons (J3-F15, J4-F26)', () => {
  const suggestion = (id: string, over: Partial<ModelMapping> = {}): ModelMapping => ({
    id, kind: 'datatype', sourceIri: `${ACM}/title`, targetIri: `${RES}/name`, label: 'title', status: 'SUGGESTED',
    evidence: { score: 0.35, linguisticScore: 0.6, valueScore: 0.1, columnA: 'title', columnB: 'name' },
    author: null, comment: null, createdAt: '2026-09-02T00:00:00Z', ...over,
  })

  it('while the model is read, the queue says so — never "Nothing is waiting" or "0 waiting" (review 2 of C2)', async () => {
    let releaseModel: () => void = () => {}
    const held = new Promise<void>((resolve) => { releaseModel = resolve })
    world.model = { ...world.model, mappings: [suggestion('s1')] }
    server.use(http.get('/api/projects/p1/model', async () => {
      await held
      return HttpResponse.json(world.model)
    }))
    renderView('/alignments?stage=review')

    const loading = await screen.findByTestId('align-review-loading')
    expect(loading).toHaveTextContent('Reading the model…')
    const review = screen.getByTestId('align-review')
    expect(review).not.toHaveTextContent('0 waiting')
    expect(screen.queryByTestId('align-review-empty')).toBeNull()

    releaseModel()
    expect(await screen.findByTestId('align-review-row-s1')).toBeVisible()
    expect(screen.queryByTestId('align-review-loading')).toBeNull()
  })

  it('names dataset.column on both sides and each method\'s score', async () => {
    world.model = { ...world.model, mappings: [suggestion('s1')] }
    renderView('/alignments?stage=review')

    const row = await screen.findByTestId('align-review-row-s1')
    expect(row).toHaveTextContent('acm.csv')
    expect(row).toHaveTextContent('researchers.csv')
    expect(row).toHaveTextContent('name similarity')
    expect(row).toHaveTextContent('60 %')
    expect(row).toHaveTextContent('value similarity')
  })

  it('accepts the selected rows with one reason kept on each, and keeps a refused row with its reason', async () => {
    world.model = { ...world.model, mappings: [suggestion('s1'), suggestion('s2', { sourceIri: `${ACM}/author_ref`, targetIri: `${RES}/rid`, label: 'authorKey' })] }
    world.refuse = { s2: "a datatype alignment labeled 'authorKey' already exists" }
    const user = userEvent.setup()
    renderView('/alignments?stage=review')

    await user.click(await screen.findByTestId('align-review-select-all'))
    await user.type(screen.getByTestId('align-review-reason'), 'same column, renamed')
    await user.click(screen.getByTestId('align-review-accept'))

    await waitFor(() => expect(world.patched).toHaveLength(2))
    expect(world.patched.map((p) => p.body)).toEqual([
      { status: 'ACCEPTED', comment: 'same column, renamed' },
      { status: 'ACCEPTED', comment: 'same column, renamed' },
    ])
    expect(await screen.findByTestId('align-review-status-s2')).toHaveTextContent("already exists")
    expect(screen.getByTestId('align-review-outcome')).toHaveTextContent('Accepted 1; 1 could not be')
    // The accepted row's datasets were enrolled first (J4-F15).
    expect(world.enrolled).toEqual(['d1', 'd2'])
  })
})

describe('Review: a bulk accept follows the single-row rule (review 2 of C2)', () => {
  it('skips a row whose label box is empty, says why on it, and accepts the rest', async () => {
    const suggestion = (id: string, over: Partial<ModelMapping> = {}): ModelMapping => ({
      id, kind: 'datatype', sourceIri: `${ACM}/title`, targetIri: `${RES}/name`, label: 'title', status: 'SUGGESTED',
      evidence: { score: 0.35, linguisticScore: 0.6, valueScore: 0.1 }, author: null, comment: null,
      createdAt: '2026-09-02T00:00:00Z', ...over,
    })
    world.model = { ...world.model, mappings: [suggestion('s1'), suggestion('s2', { sourceIri: `${ACM}/author_ref`, targetIri: `${RES}/rid`, label: 'authorKey' })] }
    const user = userEvent.setup()
    renderView('/alignments?stage=review')

    await user.clear(await screen.findByTestId('align-review-label-s1'))
    expect(screen.getByTestId('align-review-accept-s1')).toBeDisabled()
    await user.click(screen.getByTestId('align-review-select-all'))
    await user.click(screen.getByTestId('align-review-accept'))

    await waitFor(() => expect(screen.getByTestId('align-review-outcome')).toHaveTextContent('Accepted 1; 1 could not be'))
    expect(world.patched.map((p) => p.id)).toEqual(['s2'])
    expect(screen.getByTestId('align-review-status-s1')).toHaveTextContent('Not applied: A label is needed to accept it.')
    expect(world.model.mappings.find((m) => m.id === 's1')?.status).toBe('SUGGESTED')
  })
})

describe('Review: what a decision did stays said, and a rejection can be found and undone (C2 review)', () => {
  const suggestion = (id: string, over: Partial<ModelMapping> = {}): ModelMapping => ({
    id, kind: 'datatype', sourceIri: `${ACM}/title`, targetIri: `${RES}/name`, label: 'title', status: 'SUGGESTED',
    evidence: { score: 0.35, linguisticScore: 0.6, valueScore: 0.1 }, author: null, comment: null,
    createdAt: '2026-09-02T00:00:00Z', ...over,
  })

  it('accepting the last row says what was enrolled for it, and the summary outlives the queue', async () => {
    world.model = { ...world.model, mappings: [suggestion('s1')] }
    const user = userEvent.setup()
    renderView('/alignments?stage=review')

    await user.click(await screen.findByTestId('align-review-accept-s1'))

    await screen.findByTestId('align-review-empty')
    expect(world.enrolled).toEqual(['d1', 'd2'])
    const outcome = screen.getByTestId('align-review-outcome')
    expect(outcome).toHaveTextContent('Accepted 1.')
    expect(outcome).toHaveTextContent('Enrolled acm.csv and researchers.csv in this model')
  })

  it('a decided row leaving the queue hands focus to the next row, else the previous, else the outcome (review 2 of C2)', async () => {
    const at = (score: number) => ({ evidence: { score, linguisticScore: score, valueScore: 0 } })
    world.model = { ...world.model, mappings: [
      suggestion('s1', at(0.9)),
      suggestion('s2', { ...at(0.5), sourceIri: `${ACM}/author_ref`, targetIri: `${RES}/rid`, label: 'authorKey' }),
      suggestion('s3', { ...at(0.3), sourceIri: `${ACM}/author_ref`, targetIri: `${RES}/name`, label: 'authorName' }),
    ] }
    const user = userEvent.setup()
    renderView('/alignments?stage=review')

    await user.click(await screen.findByTestId('align-review-accept-s2'))
    await waitFor(() => expect(screen.queryByTestId('align-review-row-s2')).toBeNull())
    await waitFor(() => expect(screen.getByTestId('align-review-check-s3')).toHaveFocus())

    await user.click(screen.getByTestId('align-review-reject-s3'))
    await waitFor(() => expect(screen.queryByTestId('align-review-row-s3')).toBeNull())
    await waitFor(() => expect(screen.getByTestId('align-review-check-s1')).toHaveFocus())

    await user.click(screen.getByTestId('align-review-accept-s1'))
    await screen.findByTestId('align-review-empty')
    await waitFor(() => expect(screen.getByTestId('align-review-outcome')).toHaveFocus())
    expect(screen.getByTestId('align-review-outcome')).toHaveTextContent('Accepted 1.')
  })

  it('a bulk reject asks first, naming the count and that the pairs are not proposed again', async () => {
    world.model = { ...world.model, mappings: [suggestion('s1'), suggestion('s2', { sourceIri: `${ACM}/author_ref`, targetIri: `${RES}/rid` })] }
    const user = userEvent.setup()
    renderView('/alignments?stage=review')

    await user.click(await screen.findByTestId('align-review-select-all'))
    await user.click(screen.getByTestId('align-review-reject'))
    const dialog = await screen.findByTestId('align-review-reject-many')
    expect(dialog).toHaveTextContent('Reject 2 suggestions?')
    expect(dialog).toHaveTextContent('will not propose these pairs again')
    await user.click(screen.getByTestId('align-review-reject-many-cancel'))
    expect(world.patched).toEqual([])

    await user.click(screen.getByTestId('align-review-reject'))
    await user.click(await screen.findByTestId('align-review-reject-many-confirm'))
    await waitFor(() => expect(world.patched.map((p) => p.body.status)).toEqual(['REJECTED', 'REJECTED']))
  })

  it('lists a rejected pair with its reason under Rejected, and returns it to the queue', async () => {
    world.model = { ...world.model, mappings: [suggestion('r1', { status: 'REJECTED', comment: 'different meaning' })] }
    const user = userEvent.setup()
    renderView('/alignments?stage=review')

    await user.click(await screen.findByTestId('align-review-view-rejected'))
    expect(screen.getByTestId('align-review-rejected-reason-r1')).toHaveTextContent('different meaning')
    await user.click(screen.getByTestId('align-review-unreject-r1'))

    await waitFor(() => expect(world.patched).toEqual([{ id: 'r1', body: { status: 'SUGGESTED' } }]))
    await user.click(screen.getByTestId('align-review-view-waiting'))
    expect(await screen.findByTestId('align-review-row-r1')).toHaveTextContent('different meaning')
  })

  it('a returned pair accepted with no reason typed does not keep the rejection\'s reason as its own (review 2 of C2)', async () => {
    world.model = { ...world.model, mappings: [suggestion('r1', { comment: 'different meaning' })] }
    const user = userEvent.setup()
    renderView('/alignments?stage=review')

    // Returned from Rejected, it shows the earlier reason as such while it waits.
    expect(await screen.findByTestId('align-review-comment-r1')).toHaveTextContent('Earlier reason: different meaning')
    await user.click(screen.getByTestId('align-review-accept-r1'))
    await waitFor(() => expect(world.patched).toEqual([{ id: 'r1', body: { status: 'ACCEPTED', comment: '' } }]))

    await user.click(screen.getByRole('tab', { name: /Align/ }))
    expect(await screen.findByTestId('align-mapping-r1', {}, { timeout: 5000 })).toBeVisible()
    expect(screen.queryByTestId('align-comment-r1')).toBeNull()
  })
})

describe('Compile: the check says what a rebuild would do, and why an alignment would wait (J4-P5, J4-F8)', () => {
  it('checks on opening the stage, lists the deferred alignment with its reason, and offers its class alignment', async () => {
    world.model = { ...world.model, sources: [
      { id: 's-d1', datasetId: 'd1', classIri: ACM, wrapperSql: null },
      { id: 's-d2', datasetId: 'd2', classIri: RES, wrapperSql: null },
    ] }
    world.validation = {
      status: 'ok', errorCode: null, message: null, appliedMappingIds: [],
      integratedClasses: [{ iri: 'http://www.essi.upc.edu/DTIM/NextiaDI/integration/IPaper', name: 'IPaper', sourceClasses: [ACM] }],
      deferred: [{ mappingId: 'm9', iriA: `${ACM}/title`, iriB: `${RES}/name`, label: 'title', type: 'datatype',
        reason: 'Its classes, acm and researchers, are not aligned into one integrated class yet', classA: ACM, classB: RES }],
    }
    const user = userEvent.setup()
    renderView('/alignments?stage=compile')

    const deferred = await screen.findByTestId('align-validate-deferred')
    expect(world.validations).toBe(1)
    expect(deferred).toHaveTextContent('acm.csv · title ↔ researchers.csv · name')
    expect(deferred).toHaveTextContent('are not aligned into one integrated class yet')
    expect(screen.getByTestId('align-validate-classes')).toHaveTextContent('IPaper ← acm.csv · acm')

    await user.click(screen.getByTestId('align-validate-deferred-fix-0'))

    expect(screen.getByTestId('address')).not.toHaveTextContent('stage=compile')
    await waitFor(() => expect(screen.getByTestId('align-left-selected')).toHaveTextContent('acm'))
    await waitFor(() => expect(screen.getByTestId('align-right-selected')).toHaveTextContent('researchers'))
    expect(screen.getByTestId('align-kind-select')).toHaveValue('class')
  })
})

describe('Compile: a refused rebuild names what to fix and links to it', () => {
  it('names the alignment the Check refuses and opens it selected in the Align stage', async () => {
    const accepted = { id: 'm-acc', kind: 'class', sourceIri: ACM, targetIri: RES, label: 'Paper', status: 'ACCEPTED',
      evidence: null, author: null, comment: null, createdAt: '2026-09-02T00:00:00Z' } as ModelMapping
    world.model = { ...world.model, mappings: [accepted], sources: [
      { id: 's-d1', datasetId: 'd1', classIri: ACM, wrapperSql: null },
      { id: 's-d2', datasetId: 'd2', classIri: RES, wrapperSql: null },
    ] }
    world.validation = {
      status: 'invalid', errorCode: 'INVALID_ALIGNMENT', message: 'Invalid CLASS alignment (Paper): …',
      detail: { mappingId: 'm-acc', datasetId: 'd1', classIri: `${SOURCE_NS}d1/authors`, otherClassIri: `${SOURCE_NS}d1/reviewers` },
      integratedClasses: [], appliedMappingIds: [], deferred: [],
    }
    const scroll = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = () => {}
    try {
      const user = userEvent.setup()
      renderView('/alignments?stage=compile')

      const card = await screen.findByTestId('align-validate-error')
      expect(card).toHaveTextContent('authors and reviewers are both classes of acm.csv, and one integrated class cannot take'
        + ' two classes of one dataset. Change the alignment “Paper”, then rebuild.')
      await user.click(within(card).getByRole('link', { name: 'Open the alignment' }))

      const row = await screen.findByTestId('align-mapping-m-acc', {}, { timeout: 5000 })
      expect(row).toHaveAttribute('data-focused', 'true')
      expect(row).toHaveTextContent('Opened from the error')
      // Flagged by its id, though the refusal's sentence names no IRI of it.
      expect(row).toHaveAttribute('data-flagged', 'true')
      await waitFor(() => expect(row).toContainElement(document.activeElement as HTMLElement))
      // Taken once: a reload or a later visit does not mark the row again.
      await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent(/^\/alignments\?stage=align$/))

      // The alignment fixed, a Check that passes is a new answer: the mark goes with the error.
      world.validation = { status: 'ok', errorCode: null, message: null, integratedClasses: [], appliedMappingIds: [], deferred: [] }
      await user.click(screen.getByTestId('align-stage-compile'))
      await user.click(await screen.findByTestId('align-validate'))
      await waitFor(() => expect(screen.queryByTestId('align-validate-error')).toBeNull())
      await user.click(screen.getByTestId('align-stage-align'))
      const after = await screen.findByTestId('align-mapping-m-acc')
      expect(after).not.toHaveAttribute('data-focused')
      expect(after).not.toHaveTextContent('Opened from the error')
    } finally {
      Element.prototype.scrollIntoView = scroll
    }
  })
})

describe('Align: a link that names an alignment, opened in a new tab', () => {
  it('marks and focuses that alignment once the page has read its project', async () => {
    world.model = { ...world.model, mappings: [{ id: 'm-acc', kind: 'class', sourceIri: ACM, targetIri: RES, label: 'Paper',
      status: 'ACCEPTED', evidence: null, author: null, comment: null, createdAt: '2026-09-02T00:00:00Z' } as ModelMapping] }
    const scroll = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = () => {}
    try {
      renderView('/alignments?stage=align&mapping=m-acc')
      const row = await screen.findByTestId('align-mapping-m-acc', {}, { timeout: 5000 })
      await waitFor(() => expect(row).toContainElement(document.activeElement as HTMLElement))
      expect(row).toHaveAttribute('data-focused', 'true')
    } finally {
      Element.prototype.scrollIntoView = scroll
    }
  })
})

describe('Compile: a failed rebuild job names what to fix and links to it', () => {
  it('reads the job’s errorDetail into the compile card, and flags the alignment it names', async () => {
    const accepted = { id: 'm-acc', kind: 'class', sourceIri: ACM, targetIri: RES, label: 'Paper', status: 'ACCEPTED',
      evidence: null, author: null, comment: null, createdAt: '2026-09-02T00:00:00Z' } as ModelMapping
    world.model = { ...world.model, mappings: [accepted],
      sources: [{ id: 's-d1', datasetId: 'd1', classIri: ACM, wrapperSql: null }, { id: 's-d2', datasetId: 'd2', classIri: RES, wrapperSql: null }],
      compileJob: { jobId: 'j-fail', jobType: 'model:compile', status: 'RUNNING' } }
    // The page re-attaches to the model's compile, which has already ended refused.
    const failed: Job = {
      id: 'j-fail', projectId: 'p1', jobType: 'model:compile', status: 'FAILED', parameters: {}, progressStage: null,
      progressPercent: null, result: null, errorCode: 'INVALID_ALIGNMENT', errorMessage: 'Invalid CLASS alignment (Paper): …',
      errorDetail: { mappingId: 'm-acc', datasetId: 'd1', classIri: `${SOURCE_NS}d1/authors`, otherClassIri: `${SOURCE_NS}d1/reviewers` },
      createdBy: null, createdAt: '2026-09-02T00:00:00Z', startedAt: null, finishedAt: '2026-09-02T00:01:00Z',
    }
    useJobsStore.setState({ follow: () => () => {}, jobs: { [failed.id]: failed } })
    const user = userEvent.setup()
    renderView('/alignments?stage=compile')

    const card = await screen.findByTestId('align-compile-error', {}, { timeout: 5000 })
    expect(card).toHaveTextContent('authors and reviewers are both classes of acm.csv, and one integrated class cannot take'
      + ' two classes of one dataset. Change the alignment “Paper”, then rebuild.')
    expect(within(card).getByRole('link', { name: 'Open the alignment' })).toHaveAttribute('href', '/alignments?stage=align&mapping=m-acc')

    await user.click(screen.getByTestId('align-stage-align'))
    // Flagged by the job's mappingId: its sentence names no IRI of the alignment.
    expect(await screen.findByTestId('align-mapping-m-acc')).toHaveAttribute('data-flagged', 'true')
  })
})

describe('Compile: the Check waits for a running compile (C2 review)', () => {
  it('does not run beside the compile it would describe, and says it waits', async () => {
    world.model = { ...world.model, compileJob: { jobId: 'j1', jobType: 'model:compile', status: 'RUNNING' } }
    // The job card follows the running compile; this test is about the check, not the stream.
    useJobsStore.setState({ follow: () => () => {} } as never)
    renderView('/alignments?stage=compile')

    expect(await screen.findByTestId('align-validate-waiting')).toHaveTextContent('A compile is running')
    expect(screen.getByTestId('align-validate')).toBeDisabled()
    expect(world.validations).toBe(0)
  })
})

describe('Compile · Promote: after a promote the page stays and says the version is live', () => {
  it('reads "v1 is live now." with links to the workbench and the history, and does not leave', async () => {
    world.model = { ...world.model,
      sources: [{ id: 's-d1', datasetId: 'd1', classIri: ACM, wrapperSql: null }],
      latestDraftRun: { runId: 'run-1', draftVersionId: 'sv-1', draftVersionNumber: 1 } } as IntegrationModelBundle
    let promoted = false
    server.use(
      http.get('/api/graph/schema/sv-1', () => HttpResponse.json({ versionId: 'sv-1', graphUri: 'urn:x', tripleCount: 0, empty: true, nodes: [], edges: [] })),
      http.get('/api/schema/versions', () => HttpResponse.json([{ id: 'sv-1', projectId: 'p1', versionNumber: 1,
        status: promoted ? 'ACTIVE' : 'DRAFT', createdAt: '2026-09-02T00:00:00Z', createdBy: null, promotedAt: null, notes: null,
        canRollBack: false, canPromote: !promoted, promoteRefusal: promoted ? 'This compile run cannot be promoted: it was already promoted.' : null }])),
      http.get('/api/schema/versions/sv-1/promote-impact', () => HttpResponse.json({ versionId: 'sv-1', versionNumber: 1,
        activeVersionNumber: null, canPromote: true, promoteRefusal: null, products: [], rules: [] })),
      http.post('/api/projects/p1/model/runs/run-1/promote', () => {
        promoted = true
        // The model's re-read after a promote has no draft left to restore.
        world.model = { ...world.model, latestDraftRun: null, activeVersion: { id: 'sv-1', versionNumber: 1 }, baselineVersionId: 'sv-1' } as IntegrationModelBundle
        return HttpResponse.json({ versionId: 'sv-1', versionNumber: '1', laterModelChanges: false })
      }),
    )
    const user = userEvent.setup()
    renderView('/alignments?stage=compile')

    await user.click(await screen.findByTestId('align-promote', {}, { timeout: 5000 }))
    const confirm = await screen.findByTestId('promote-confirm-confirm')
    await waitFor(() => expect(confirm).toBeEnabled())
    await user.click(confirm)

    expect(await screen.findByTestId('align-promoted-status')).toHaveTextContent('v1 is live now.')
    const badge = screen.getByTestId('align-version-badge')
    expect(within(badge).getByRole('link', { name: 'Query it in the workbench' })).toHaveAttribute('href', '/oql')
    expect(within(badge).getByRole('link', { name: 'See v1 in Schema versions' })).toHaveAttribute('href', '/versions')
    // Still here once the model is re-read without its draft.
    await waitFor(() => expect(world.model.latestDraftRun).toBeNull())
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.getByTestId('align-version-badge')).toHaveTextContent('v1 is live now.')
    expect(screen.getByTestId('address')).toHaveTextContent('/alignments')
  })
})

describe('every stage passes axe (roles, names, the tablist owning only tabs)', () => {
  it('Align with a list twin open, Review with rows, and Compile with its check', async () => {
    world.model = { ...world.model, mappings: [{
      id: 's1', kind: 'datatype', sourceIri: `${ACM}/title`, targetIri: `${RES}/name`, label: 'title', status: 'SUGGESTED',
      evidence: { score: 0.3, linguisticScore: 0.5, valueScore: 0.1 }, author: null, comment: null, createdAt: '2026-09-02T00:00:00Z',
    }] }
    const user = userEvent.setup()
    renderView()
    await choose(user, 'left', 'd1')
    await user.click(screen.getByTestId('align-left-view-list'))
    expect(await axeViolations()).toEqual([])

    await user.click(screen.getByTestId('align-stage-review'))
    await screen.findByTestId('align-review-row-s1')
    expect(await axeViolations()).toEqual([])

    await user.click(screen.getByTestId('align-stage-compile'))
    await screen.findByTestId('align-validate-panel')
    await waitFor(() => expect(world.validations).toBe(1))
    expect(await axeViolations()).toEqual([])
  })
})

describe('Discovery keeps its candidates for review, and accepting one accepts that row (J4-F26)', () => {
  it('keeps the run\'s candidates, then accepts the kept row instead of adding a second', async () => {
    vi.spyOn(api, 'runOperatorJob').mockResolvedValue({
      success: true,
      data: {
        candidates: JSON.stringify([{ iriA: `${ACM}/author_ref`, iriB: `${RES}/rid`, label: 'join_author_ref_rid', score: 0.49, columnA: 'author_ref', columnB: 'rid' }]),
        pairsScored: '4', profiledColumnsA: '2', profiledColumnsB: '2', datasetNameA: 'acm.csv', datasetNameB: 'researchers.csv',
      },
    })
    const user = userEvent.setup()
    renderView()
    await choose(user, 'left', 'd1')
    await choose(user, 'right', 'd2')
    await user.click(screen.getByTestId('align-discovery-open'))

    await screen.findByTestId('align-candidate-check-author_ref-rid')
    expect(world.kept).toEqual([expect.objectContaining({
      iriA: `${ACM}/author_ref`, iriB: `${RES}/rid`, label: 'join_author_ref_rid',
      evidence: expect.objectContaining({ score: 0.49, method: 'exact', columnA: 'author_ref' }),
    })])

    await user.click(screen.getByTestId('align-candidate-check-author_ref-rid'))
    await user.click(screen.getByTestId('align-candidates-accept'))

    await waitFor(() => expect(world.patched).toEqual([{ id: 'k0', body: { status: 'ACCEPTED', comment: '' } }]))
    expect(world.added).toEqual([])
  })

  it('a run with more scored candidates than are kept says the cap and how many were not kept (review 2 of C2)', async () => {
    const candidates = Array.from({ length: 60 }, (_, i) => ({
      iriA: `${ACM}/a${i}`, iriB: `${RES}/b${i}`, label: `join_a${i}_b${i}`, score: 0.9 - i / 100, columnA: `a${i}`, columnB: `b${i}`,
    }))
    vi.spyOn(api, 'runOperatorJob').mockResolvedValue({
      success: true,
      data: {
        candidates: JSON.stringify(candidates),
        pairsScored: '60', profiledColumnsA: '60', profiledColumnsB: '60', datasetNameA: 'acm.csv', datasetNameB: 'researchers.csv',
      },
    })
    const user = userEvent.setup()
    renderView()
    await choose(user, 'left', 'd1')
    await choose(user, 'right', 'd2')
    await user.click(screen.getByTestId('align-discovery-open'))

    await waitFor(() => expect(world.kept).toHaveLength(50))
    expect(await screen.findByTestId('align-add-note')).toHaveTextContent(
      '50 candidates kept in Review — the strongest 50 of 60; the other 10 were not kept and are listed only here.')
  })

  it('a join aligned by hand on a kept pair accepts that row under the typed relationship, never "already exists"', async () => {
    vi.spyOn(api, 'runOperatorJob').mockResolvedValue({
      success: true,
      data: {
        candidates: JSON.stringify([{ iriA: `${ACM}/author_ref`, iriB: `${RES}/rid`, label: 'join_author_ref_rid', score: 0.49, columnA: 'author_ref', columnB: 'rid' }]),
        pairsScored: '4', profiledColumnsA: '2', profiledColumnsB: '2', datasetNameA: 'acm.csv', datasetNameB: 'researchers.csv',
      },
    })
    const user = userEvent.setup()
    renderView()
    await choose(user, 'left', 'd1')
    await choose(user, 'right', 'd2')
    await user.click(screen.getByTestId('align-discovery-open'))
    await screen.findByTestId('align-candidate-check-author_ref-rid')
    await user.click(screen.getByTestId('align-discovery-close'))

    await user.click(screen.getByTestId('align-left-view-list'))
    await user.click(screen.getByTestId('align-right-view-list'))
    await user.click(screen.getByTestId('align-left-node-author_ref'))
    await user.click(screen.getByTestId('align-right-node-rid'))
    await user.selectOptions(screen.getByTestId('align-kind-select'), 'join')
    await user.type(screen.getByTestId('align-relationship-input'), 'writtenBy')
    await user.click(screen.getByTestId('align-add'))

    await waitFor(() => expect(world.patched).toEqual([
      { id: 'k0', body: { status: 'ACCEPTED', label: 'author_ref_rid|writtenBy|forward', comment: '' } },
    ]))
    expect(world.added).toEqual([])
    expect(screen.queryByText(/already exists/)).not.toBeInTheDocument()
    expect(await screen.findByTestId('align-add-note')).toHaveTextContent('Accepted the suggestion waiting in Review')
  })

  it('a pair rejected earlier can be aligned by hand again: the rejected row is accepted', async () => {
    world.model = { ...world.model, mappings: [{
      id: 'r1', kind: 'datatype', sourceIri: `${RES}/name`, targetIri: `${ACM}/title`, label: 'title', status: 'REJECTED',
      evidence: null, author: null, comment: 'different meaning', createdAt: '2026-09-02T00:00:00Z',
    }] }
    const user = userEvent.setup()
    renderView()
    await choose(user, 'left', 'd1')
    await choose(user, 'right', 'd2')
    await user.click(screen.getByTestId('align-left-view-list'))
    await user.click(screen.getByTestId('align-right-view-list'))
    await user.click(screen.getByTestId('align-left-node-title'))
    await user.click(screen.getByTestId('align-right-node-name'))
    await user.clear(screen.getByTestId('align-label-input'))
    await user.type(screen.getByTestId('align-label-input'), 'Title')
    await user.click(screen.getByTestId('align-add'))

    // The rejection's reason is cleared: it is not why the pair is now accepted (review 2 of C2).
    await waitFor(() => expect(world.patched).toEqual([{ id: 'r1', body: { status: 'ACCEPTED', label: 'Title', comment: '' } }]))
    expect(world.added).toEqual([])
    expect(await screen.findByTestId('align-add-note')).toHaveTextContent('rejected earlier')
    expect(await screen.findByTestId('align-mapping-r1', {}, { timeout: 5000 })).toBeVisible()
    expect(screen.queryByTestId('align-comment-r1')).toBeNull()
  })
})

describe('the project the page opens on', () => {
  it('with several projects and none chosen, it asks instead of picking the first for every page', async () => {
    server.use(http.get('/api/projects', () => HttpResponse.json([
      { id: 'p1', name: 'papers', color: '#123456' }, { id: 'p2', name: 'health', color: '#654321' },
    ])))
    renderView()
    expect(await screen.findByTestId('align-choose-project')).toHaveTextContent('Choose a project: each project has a schema of its own.')
    expect(screen.getByTestId('align-no-project')).toHaveTextContent('Choose a working project in the top bar')
    expect(screen.queryByTestId('align-stepper')).toBeNull()
    expect(useProjectsStore.getState().activeProjectId).toBeNull()
  })

  it('with one project, that one is opened', async () => {
    renderView()
    await screen.findByTestId('align-stepper')
    expect(useProjectsStore.getState().activeProjectId).toBe('p1')
    expect(screen.queryByTestId('align-no-project')).toBeNull()
    expect(screen.queryByTestId('align-choose-project')).toBeNull()
  })
})

describe('the header names the work left, as the stage tabs do', () => {
  it('says "Changes to compile" for an accepted alignment no draft holds, never "Up to date"', async () => {
    world.model = { ...world.model, sources: [{ id: 's1', datasetId: 'd1', classIri: ACM, wrapperSql: null }],
      mappings: [{ id: 'm1', kind: 'class', sourceIri: ACM, targetIri: RES, label: 'Paper', status: 'ACCEPTED',
        evidence: null, author: null, comment: null, createdAt: '2026-09-02T00:00:00Z' }] } as IntegrationModelBundle
    renderView()
    await screen.findByTestId('align-stepper')
    await waitFor(() => expect(screen.getByTestId('align-stepper').parentElement!.textContent).toContain('Changes to compile'))
    expect(document.body.textContent).not.toContain('Up to date')
  })
})

describe('Compile · Promote: the rebuild mark names promote only when the draft would clear it', () => {
  const DRAFT_BUILT = 'Draft v2 is built: promote it to make it live, or rebuild again if you changed a wrapper or an enrollment since.'
  const REBUILD_FIRST = 'Alignments or sources changed since the last promote: rebuild, then promote, before a single source can be added again.'
  const inDraft = { state: 'APPLIED', versionId: 'sv-2', reason: null } as const

  function withDraft(mode: 'REBUILD' | 'INCREMENTAL', mappings: ModelMapping[]) {
    world.model = { ...world.model,
      model: { ...world.model.model, rebuildRequired: true },
      sources: [{ id: 's-d1', datasetId: 'd1', classIri: ACM, wrapperSql: null }],
      mappings,
      activeVersion: { id: 'sv-1', versionNumber: 1 }, baselineVersionId: 'sv-1',
      latestDraftRun: { runId: 'run-2', mode, draftVersionId: 'sv-2', draftVersionNumber: 2, compiledAt: '2026-09-02T00:00:00Z' } } as IntegrationModelBundle
    server.use(
      http.get('/api/graph/schema/sv-2', () => HttpResponse.json({ versionId: 'sv-2', graphUri: 'urn:x', tripleCount: 0, empty: true, nodes: [], edges: [] })),
      http.get('/api/schema/versions', () => HttpResponse.json([{ id: 'sv-2', projectId: 'p1', versionNumber: 2, status: 'DRAFT',
        createdAt: '2026-09-02T00:00:00Z', createdBy: null, promotedAt: null, notes: null, canRollBack: false, canPromote: true, promoteRefusal: null }])),
    )
  }
  const accepted = (id: string, application: ModelMapping['application']) => ({ id, kind: 'class', sourceIri: ACM, targetIri: RES,
    label: `Paper${id}`, status: 'ACCEPTED', evidence: null, author: null, comment: null, createdAt: '2026-09-02T00:00:00Z', application }) as ModelMapping

  it('a rebuilt draft that holds every accepted alignment: promote it', async () => {
    withDraft('REBUILD', [accepted('m1', inDraft)])
    renderView('/alignments?stage=compile')
    await waitFor(() => expect(document.body.textContent).toContain(DRAFT_BUILT))
    expect(document.body.textContent).not.toContain(REBUILD_FIRST)
  })

  it('an alignment accepted after the rebuild: rebuild again, since promoting the draft leaves the mark', async () => {
    withDraft('REBUILD', [accepted('m1', inDraft), accepted('m2', null)])
    renderView('/alignments?stage=compile')
    await waitFor(() => expect(document.body.textContent).toContain(REBUILD_FIRST))
    expect(document.body.textContent).not.toContain(DRAFT_BUILT)
  })

  it('an incremental draft cannot clear the mark: rebuild, then promote', async () => {
    withDraft('INCREMENTAL', [accepted('m1', inDraft)])
    renderView('/alignments?stage=compile')
    await waitFor(() => expect(document.body.textContent).toContain(REBUILD_FIRST))
    expect(document.body.textContent).not.toContain(DRAFT_BUILT)
  })
})

describe('Compile · Promote: a dataset that waits for a compile is said, and the stepper is not "up to date"', () => {
  function liveModel(enrolled: string[], integrated: string[]) {
    world.model = { ...world.model, model: { ...world.model.model, activeIntegrationRunId: 'run-1' },
      sources: enrolled.map((d) => ({ id: `s-${d}`, datasetId: d, classIri: d === 'd1' ? ACM : RES, wrapperSql: null })),
      integratedDatasetIds: integrated,
      activeVersion: { id: 'sv-1', versionNumber: 1 }, baselineVersionId: 'sv-1' } as IntegrationModelBundle
  }
  function datasetsWithReach(d1Reach: Record<string, unknown> | null) {
    server.use(http.get('/api/datasets', () => HttpResponse.json([
      { id: 'd1', repositoryId: 'r1', name: 'acm.csv', displayLabel: 'orders', description: '', snapshotId: 's1',
        bootstrapStatus: 'READY', accessMode: 'SNAPSHOT', reach: d1Reach },
      { id: 'd2', repositoryId: 'r1', name: 'suppliers.csv', description: '', snapshotId: 's2', bootstrapStatus: 'READY', accessMode: 'SNAPSHOT' },
    ])))
  }
  const compileTab = () => screen.getByTestId('align-stage-compile')

  it('a newer copy that queries do not read', async () => {
    liveModel(['d1'], ['d1'])
    datasetsWithReach({ state: 'LIVE_OLDER_COPY', versionNumber: 1, draftVersionNumber: null, classes: [] })
    renderView('/alignments?stage=compile')
    expect(await screen.findByTestId('compile-waiting'))
      .toHaveTextContent('acm.csv has a newer copy that queries do not read yet: rebuild and promote to read it.')
    expect(compileTab()).toHaveTextContent('changes to compile')
    expect(screen.getByTestId('align-stepper').parentElement!.textContent).toContain('Changes to compile')
  })

  it('an enrolled dataset the active schema does not hold', async () => {
    liveModel(['d1', 'd2'], ['d1'])
    datasetsWithReach({ state: 'LIVE', versionNumber: 1, draftVersionNumber: null, classes: [] })
    renderView('/alignments?stage=compile')
    expect(await screen.findByTestId('compile-waiting'))
      .toHaveTextContent('suppliers.csv is enrolled but not in the active schema: add it incrementally or rebuild, then promote.')
    expect(compileTab()).toHaveTextContent('changes to compile')
    expect(screen.getByTestId('align-stepper').parentElement!.textContent).toContain('Changes to compile')
  })

  it('with neither, the stage is up to date and says nothing', async () => {
    liveModel(['d1'], ['d1'])
    datasetsWithReach({ state: 'LIVE', versionNumber: 1, draftVersionNumber: null, classes: [] })
    renderView('/alignments?stage=compile')
    await waitFor(() => expect(compileTab()).toHaveTextContent('up to date'))
    await waitFor(() => expect(screen.getByTestId('align-stepper').parentElement!.textContent).toContain('Up to date'))
    expect(screen.queryByTestId('compile-waiting')).toBeNull()
  })
})
