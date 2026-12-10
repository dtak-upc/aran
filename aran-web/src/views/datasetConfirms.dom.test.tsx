import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { http, HttpResponse } from 'msw'
import { server } from '@/test/server'
import { demoWorld, operatorOk, queryEngineOverride } from '@/test/handlers'
import { DEMO_MODEL_BUNDLE, DEMO_MODEL_CONSTRAINTS, DEMO_PROJECT_ID, DEMO_REPO, DEMO_REPOSITORIES } from '@/services/demo/demoWorld'
import { DatasetsListView } from './DatasetsListView'
import { withQueryClient } from '@/test/withQueryClient'

/**
 * The datasets screen's deletes on the tiered ConfirmDialog (UI audit J8-F14, J2-F15), against the
 * demo scenario served as MSW handlers: the dataset delete names the alignments, models and classes
 * it reaches and asks for the name; the constraint delete — which had no confirmation at all —
 * asks first and says whether query answers change. Cancelling sends nothing.
 */

afterEach(() => server.events.removeAllListeners())

function recordDeletes() {
  return recordMethod('DELETE')
}

function recordMethod(method: string) {
  const seen: string[] = []
  server.events.on('request:start', ({ request }) => {
    if (request.method === method) seen.push(new URL(request.url).pathname)
  })
  return seen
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

describe('the dataset delete', () => {
  it('names what it reaches, asks for the name, and Cancel sends nothing', async () => {
    server.use(demoWorld())
    const deletes = recordDeletes()
    const user = userEvent.setup()
    renderDatasets()
    const row = await screen.findByTestId('datasets-row-acm_papers.csv', {}, { timeout: 5000 })
    await user.click(within(row).getByRole('button', { name: /remove dataset/i }))

    const dialog = screen.getByRole('alertdialog', { name: 'Delete dataset acm_papers.csv?' })
    const impact = within(dialog).getByTestId('dataset-delete-impact')
    // The demo's model aligns acm's paper class to IPaper; the catalog's IPaper keeps another source.
    expect(await within(impact).findByText(/^Alignments rejected, in the projects you can see \(\d+\)$/)).toBeVisible()
    expect(within(impact).getByText(/^Integration models it is enrolled in \(1\)$/)).toBeVisible()
    // What does NOT go away, in one plain sentence: acm is read from its lake copy.
    expect(within(dialog).getByTestId('dataset-delete-consequences')).toHaveTextContent(
      'Its rows stay queryable until the next promoted rebuild, and its lake copy is not deleted.')
    expect(within(dialog).getByTestId('dataset-delete-typed')).toBeVisible()
    expect(within(dialog).getByTestId('dataset-delete-confirm')).toBeDisabled()

    await user.click(within(dialog).getByTestId('dataset-delete-cancel'))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(deletes).toEqual([])
  })

  it('says a dataset read live fails at once, and does not promise rows it cannot serve', async () => {
    // acm's repository federated over Postgres: nothing is left to read once it is gone.
    server.use(
      http.get('/api/repositories', () => HttpResponse.json(DEMO_REPOSITORIES.map((r) =>
        r.id === DEMO_REPO.acm ? { ...r, type: 'RELATIONAL_DB', engine: 'POSTGRESQL', federated: true } : r))),
      demoWorld(),
    )
    const user = userEvent.setup()
    renderDatasets()
    const row = await screen.findByTestId('datasets-row-acm_papers.csv', {}, { timeout: 5000 })
    await user.click(within(row).getByRole('button', { name: /remove dataset/i }))

    const consequences = within(screen.getByRole('alertdialog', { name: 'Delete dataset acm_papers.csv?' }))
      .getByTestId('dataset-delete-consequences')
    expect(consequences).toHaveTextContent('It is read live, so queries, products and constraints over the classes it feeds fail from now on.')
    expect(consequences).toHaveTextContent('Its lake copy, if any, is kept.')
    expect(consequences).not.toHaveTextContent('stay queryable')
  })
})

describe('the constraint delete (J8-F14: it had no confirmation)', () => {
  it('asks first, says an enforced rule stops filtering from the next query, and Cancel sends nothing', async () => {
    server.use(demoWorld())
    const deletes = recordDeletes()
    const user = userEvent.setup()
    renderDatasets()
    const row = await screen.findByTestId('datasets-row-acm_papers.csv', {}, { timeout: 5000 })
    await user.click(within(row).getAllByRole('cell')[0])
    await user.click(await screen.findByTestId('dataset-tab-constraints'))
    const constraint = await screen.findByText('year <= 2026', {}, { timeout: 5000 })
    const rowEl = constraint.closest('[data-testid="constraint-row"]') as HTMLElement
    await user.click(within(rowEl).getByRole('button', { name: /delete constraint/i }))

    const dialog = screen.getByRole('alertdialog', { name: 'Delete this constraint?' })
    expect(within(dialog).getByTestId('constraint-delete-consequences')).toHaveTextContent(
      /It is enforced: from the next query on, the rows it kept out come back/,
    )
    await user.click(within(dialog).getByTestId('constraint-delete-cancel'))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(deletes).toEqual([])
  })
})

describe('enforcing a constraint (J4-F4: a rule enforced to try it emptied a class)', () => {
  /** The demo model with its citation rule not yet enforced, and the counts enforcing it would find. */
  function unenforcedCitationRule(counts = { total: '20', failing: '3', undecided: '2', kept: '15' }) {
    const constraints = DEMO_MODEL_CONSTRAINTS.map((c) => (c.id === 'con-citations' ? { ...c, enforced: false } : c))
    const engine = queryEngineOverride({
      'constraint-impact': () => operatorOk({ status: 'ok', ...counts, schemaVersionId: 'v-demo' }),
    })
    server.use(
      http.get('/api/projects/:projectId/model', () => HttpResponse.json({ ...DEMO_MODEL_BUNDLE, constraints })),
      engine.handler,
      demoWorld(),
    )
    /** What each constraint-impact call asked, in order. */
    return () => engine.calls.filter((c) => c.operation === 'constraint-impact').map((c) => c.parameters)
  }

  async function openConstraints(user: ReturnType<typeof userEvent.setup>) {
    renderDatasets()
    const row = await screen.findByTestId('datasets-row-acm_papers.csv', {}, { timeout: 5000 })
    await user.click(within(row).getAllByRole('cell')[0])
    await user.click(await screen.findByTestId('dataset-tab-constraints'))
    const constraint = await screen.findByText('citation_count >= 0', {}, { timeout: 5000 })
    return constraint.closest('[data-testid="constraint-row"]') as HTMLElement
  }

  it('asks first, with the rows that break the rule and the rows a NULL leaves undecided; Cancel sends nothing', async () => {
    const impactAsked = unenforcedCitationRule()
    const patches = recordMethod('PATCH')
    const user = userEvent.setup()
    const rowEl = await openConstraints(user)
    await user.click(within(rowEl).getByRole('checkbox', { name: /enforced/i }))

    const dialog = screen.getByRole('alertdialog', { name: 'Enforce this constraint?' })
    const impact = within(dialog).getByTestId('constraint-enforce-impact')
    expect(await within(impact).findByText(/^Rows of .+ served now: 20$/)).toBeVisible()
    expect(within(impact).getByText(/^3 break the rule — they leave .+ and are set aside in its quarantine view\.$/)).toBeVisible()
    expect(within(impact).getByText(/^2 have a NULL where the rule reads, so it cannot decide them — they leave .+ and are set aside in its quarantine view too\.$/)).toBeVisible()
    expect(within(impact).getByText('15 pass and stay.')).toBeVisible()
    expect(within(dialog).getByTestId('constraint-enforce-consequences')).toHaveTextContent(/From the next query on/)
    // The stored rule's id travels with it, so the count leaves exactly that rule out (C2 review);
    // the count runs over the dataset's project's schema, the one the rule belongs to.
    expect(impactAsked()).toEqual([{ projectId: DEMO_PROJECT_ID, classIri: DEMO_MODEL_CONSTRAINTS[1].classIri, expression: 'citation_count >= 0', constraintId: 'con-citations' }])
    // Removing 5 of 20 rows is consequential, not destructive: the dialog keeps the constructive tone.
    expect(within(dialog).getByTestId('constraint-enforce-confirm')).toHaveAttribute('data-tone', 'default')

    await user.click(within(dialog).getByTestId('constraint-enforce-cancel'))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(patches).toEqual([])
  })

  it('a rule that would empty the class raises the confirmation to danger and says every query would answer nothing', async () => {
    unenforcedCitationRule({ total: '20', failing: '18', undecided: '2', kept: '0' })
    const user = userEvent.setup()
    const rowEl = await openConstraints(user)
    await user.click(within(rowEl).getByRole('checkbox', { name: /enforced/i }))

    const dialog = screen.getByRole('alertdialog', { name: 'Enforce this constraint?' })
    expect(await within(dialog).findByTestId('constraint-enforce-danger')).toHaveTextContent(/would answer nothing, for every user/)
    expect(within(dialog).getByTestId('constraint-enforce-confirm')).toHaveAttribute('data-tone', 'danger')
    await user.click(within(dialog).getByTestId('constraint-enforce-cancel'))
  })

  it('says it is counting rows, and a count that fails says the rows could not be counted — not "what uses it" (review 2 of C2)', async () => {
    const constraints = DEMO_MODEL_CONSTRAINTS.map((c) => (c.id === 'con-citations' ? { ...c, enforced: false } : c))
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    server.use(
      http.get('/api/projects/:projectId/model', () => HttpResponse.json({ ...DEMO_MODEL_BUNDLE, constraints })),
      queryEngineOverride({
        'constraint-impact': async () => {
          await held
          return HttpResponse.json({ title: 'Gateway Timeout', detail: 'the engine did not answer' }, { status: 504 })
        },
      }).handler,
      demoWorld(),
    )
    const user = userEvent.setup()
    const rowEl = await openConstraints(user)
    await user.click(within(rowEl).getByRole('checkbox', { name: /enforced/i }))

    const impact = within(screen.getByRole('alertdialog', { name: 'Enforce this constraint?' })).getByTestId('constraint-enforce-impact')
    expect(within(impact).getByRole('heading')).toHaveTextContent('What enforcing it does to the rows')
    expect(within(impact).getByRole('status')).toHaveTextContent('Counting rows…')
    release()
    const failure = await within(impact).findByRole('alert')
    expect(failure).toHaveTextContent(/^Couldn’t count rows — .*the engine did not answer.*\. How many rows it would set aside is unknown\.$/)
    expect(impact).not.toHaveTextContent(/what uses it|reach more/)
    await user.click(screen.getByTestId('constraint-enforce-cancel'))
  })

  it('disabling an enforced rule is not asked about: it only brings rows back', async () => {
    unenforcedCitationRule()
    const patches = recordMethod('PATCH')
    const user = userEvent.setup()
    renderDatasets()
    const row = await screen.findByTestId('datasets-row-acm_papers.csv', {}, { timeout: 5000 })
    await user.click(within(row).getAllByRole('cell')[0])
    await user.click(await screen.findByTestId('dataset-tab-constraints'))
    const constraint = await screen.findByText('year <= 2026', {}, { timeout: 5000 })
    const rowEl = constraint.closest('[data-testid="constraint-row"]') as HTMLElement
    await user.click(within(rowEl).getByRole('checkbox', { name: /enforced/i }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    // The demo refuses the write (read-only), but it was sent without a dialog in front of it.
    await vi.waitFor(() => expect(patches).toHaveLength(1))
  })
})
