import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '@/test/server'
import { EditDatasetDialog } from './EditDatasetDialog'

/**
 * UI-OD8 / J2-F6: a dataset's identifier is shown, never offered for editing — classes, properties
 * and a live table are named from it — and what a person renames is its display label.
 */

const dataset = {
  id: 'ds-1', name: 'acm', description: 'papers', displayLabel: null,
  projectId: 'p1', repositoryId: 'r1',
}

describe('the dataset edit dialog', () => {
  it('shows the identifier as fixed, and sends the stored identifier with the new label', async () => {
    let body: unknown = null
    server.use(http.put('/api/projects/p1/repositories/r1/datasets/ds-1', async ({ request }) => {
      body = await request.json()
      return HttpResponse.json({ ...dataset, displayLabel: 'ACM papers (2026)', accessMode: 'SNAPSHOT' })
    }))
    const onSaved = vi.fn()
    const user = userEvent.setup()
    render(<EditDatasetDialog dataset={dataset} onClose={() => {}} onSaved={onSaved} />)

    expect(screen.getByTestId('dataset-identifier')).toHaveTextContent('acm')
    // No editable field holds the identifier.
    expect(screen.queryByDisplayValue('acm')).toBeNull()
    expect(screen.getByTestId('dataset-submit')).toBeDisabled()

    await user.type(screen.getByTestId('dataset-label-input'), '  ACM papers (2026) ')
    await user.click(screen.getByTestId('dataset-submit'))

    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(body).toEqual({ name: 'acm', description: 'papers', displayLabel: 'ACM papers (2026)' })
  })

  it('clearing the label sends null, so the identifier shows again', async () => {
    let body: unknown = null
    server.use(http.put('/api/projects/p1/repositories/r1/datasets/ds-1', async ({ request }) => {
      body = await request.json()
      return HttpResponse.json({ ...dataset, accessMode: 'SNAPSHOT' })
    }))
    const user = userEvent.setup()
    const onSaved = vi.fn()
    render(<EditDatasetDialog dataset={{ ...dataset, displayLabel: 'Old' }} onClose={() => {}} onSaved={onSaved} />)
    await user.clear(screen.getByTestId('dataset-label-input'))
    await user.click(screen.getByTestId('dataset-submit'))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(body).toEqual({ name: 'acm', description: 'papers', displayLabel: null })
  })

  it('is named by the label people read in the list, not only the identifier (UI-OD8, C3 review 3)', () => {
    render(<EditDatasetDialog dataset={{ ...dataset, displayLabel: 'ACM papers (quarterly export)' }} onClose={() => {}} onSaved={() => {}} />)
    expect(screen.getByRole('dialog', { name: 'Edit dataset ACM papers (quarterly export)' })).toBeInTheDocument()
  })

  it('a refusal stays beside the form, with its sentence', async () => {
    server.use(http.put('/api/projects/p1/repositories/r1/datasets/ds-1', () => HttpResponse.json(
      { title: 'Conflict', status: 409, detail: "'acm' is this dataset's identifier.", errorCode: 'DATASET_IDENTIFIER_IMMUTABLE' },
      { status: 409 },
    )))
    const user = userEvent.setup()
    render(<EditDatasetDialog dataset={dataset} onClose={() => {}} onSaved={() => {}} />)
    await user.type(screen.getByTestId('dataset-label-input'), 'x')
    await user.click(screen.getByTestId('dataset-submit'))
    expect(await screen.findByRole('alert')).toHaveTextContent("'acm' is this dataset's identifier.")
  })

  it('a label over 200 characters is refused before it is sent', async () => {
    const user = userEvent.setup()
    render(<EditDatasetDialog dataset={dataset} onClose={() => {}} onSaved={() => {}} />)
    await user.click(screen.getByTestId('dataset-label-input'))
    await user.paste('a'.repeat(201))
    expect(screen.getByTestId('dataset-submit')).toBeDisabled()
    expect(screen.getByText(/At most 200 characters \(201 now\)/)).toBeVisible()
  })

  it('a dismissal with edits asks first; a second Escape keeps editing (J2-F26)', async () => {
    const onClose = vi.fn()
    const user = userEvent.setup()
    render(<EditDatasetDialog dataset={dataset} onClose={onClose} onSaved={() => {}} />)
    await user.type(screen.getByTestId('dataset-label-input'), 'x')
    await user.keyboard('{Escape}')
    expect(screen.getByTestId('discard-changes-bar')).toBeVisible()
    await user.keyboard('{Escape}')
    expect(screen.queryByTestId('discard-changes-bar')).toBeNull()
    await user.keyboard('{Escape}')
    await user.click(within(screen.getByTestId('discard-changes-bar')).getByRole('button', { name: /discard/i }))
    expect(onClose).toHaveBeenCalled()
  })
})
