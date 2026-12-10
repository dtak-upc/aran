import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ReviewStage } from './ReviewStage'
import { reviewRow } from '@/lib/reviewQueue'
import type { ModelMapping } from '@/services/types'
import { ReadOnlyContext } from '@/hooks/useProjectPermissions'

/**
 * The Review queue and the Rejected list are the design system's Table. The queue is picked
 * by checkboxes, so each row's checkbox is where the arrow keys land — the control focus also
 * returns to when a decided row leaves. Neither list sorts from its headings: the Sort control owns
 * the order, which the caption reads out and which "Select all shown" and that focus walk follow.
 */

const NS = 'http://www.essi.upc.edu/DTIM/NextiaDI/source/'

const suggestion = (id: string, column: string, score: number, over: Partial<ModelMapping> = {}): ModelMapping => ({
  id, kind: 'datatype', sourceIri: `${NS}d1/acm/${column}`, targetIri: `${NS}d2/researchers/${column}`,
  label: column, status: 'SUGGESTED', evidence: { linguisticScore: score }, author: null, comment: null,
  createdAt: '2026-09-25T00:00:00Z', ...over,
})

const name = (id: string) => ({ d1: 'acm.csv', d2: 'researchers.csv' } as Record<string, string>)[id] ?? id
const ROWS = [suggestion('s1', 'title', 0.9), suggestion('s2', 'year', 0.6), suggestion('s3', 'venue', 0.3)].map((m) => reviewRow(m, name))
const REJECTED = [suggestion('r1', 'doi', 0.5, { status: 'REJECTED', comment: 'different meaning' }), suggestion('r2', 'isbn', 0.4, { status: 'REJECTED' })]
  .map((m) => reviewRow(m, name))

function renderStage() {
  render(<ReviewStage rows={ROWS} rejected={REJECTED} onDecide={vi.fn()} onGoToAlign={() => {}} />)
}

describe('Review — the queue on the shared Table', () => {
  it('walks the rows from each row\'s checkbox, and from its Accept and Reject too', async () => {
    const user = userEvent.setup()
    renderStage()
    const box = (column: string) => screen.getByRole('checkbox', { name: `Select ${column} ↔ ${column}` })
    box('title').focus()
    await user.keyboard('{ArrowDown}')
    expect(box('year')).toHaveFocus()
    await user.keyboard('{End}')
    expect(box('venue')).toHaveFocus()
    screen.getByRole('button', { name: 'Reject year ↔ year' }).focus()
    await user.keyboard('{ArrowUp}')
    expect(box('title')).toHaveFocus()
    // The label box keeps its own arrow keys.
    const label = screen.getByRole('textbox', { name: 'Label to accept title ↔ title under' })
    label.focus()
    await user.keyboard('{ArrowDown}')
    expect(label).toHaveFocus()
  })

  it('keeps the Sort control\'s order and offers no heading sort beside it', () => {
    renderStage()
    const table = within(screen.getByRole('table', { name: /Suggestions waiting for review, highest score first/ }))
    expect(table.getAllByRole('row').slice(1).map((r) => r.getAttribute('data-testid')))
      .toEqual(['align-review-row-s1', 'align-review-row-s2', 'align-review-row-s3'])
    expect(table.queryAllByRole('button', { name: /Dataset A|Evidence|Accept as/ })).toEqual([])
    expect(table.getByRole('columnheader', { name: 'Selected' })).toBeInTheDocument()
    expect(table.getByRole('columnheader', { name: 'Decision' })).toHaveClass('sticky', 'right-0')
  })
})

describe('Review — the Rejected list on the shared Table', () => {
  it('lists each rejected pair with its reason, and walks them from Return to review', async () => {
    const user = userEvent.setup()
    renderStage()
    await user.click(screen.getByTestId('align-review-view-rejected'))
    const table = within(screen.getByRole('table', { name: /Pairs rejected earlier/ }))
    expect(table.getByTestId('align-review-rejected-reason-r1')).toHaveTextContent('different meaning')
    expect(table.getByTestId('align-review-rejected-reason-r2')).toHaveTextContent('No reason given')
    const back = (column: string) => table.getByRole('button', { name: `Return ${column} ↔ ${column} to review` })
    back('doi').focus()
    await user.keyboard('{ArrowDown}')
    expect(back('isbn')).toHaveFocus()
    await user.keyboard('{Home}')
    expect(back('doi')).toHaveFocus()
    expect(table.getByRole('columnheader', { name: 'Actions' })).toHaveClass('sticky', 'right-0')
  })
})

describe('Review — in a project the caller only reads', () => {
  const reason = 'You are a viewer of this project. Ask one of its admins for the editor role.'

  it('disables every decision, each naming the stage\'s note; the queue stays readable', async () => {
    const user = userEvent.setup()
    render(
      <ReadOnlyContext.Provider value={{ reason, noteId: 'align-read-only' }}>
        <p id="align-read-only">{reason}</p>
        <ReviewStage rows={ROWS} rejected={REJECTED} onDecide={vi.fn()} onGoToAlign={() => {}} />
      </ReadOnlyContext.Provider>,
    )
    for (const id of ['s1', 's2', 's3']) {
      for (const control of [screen.getByTestId(`align-review-accept-${id}`), screen.getByTestId(`align-review-reject-${id}`)]) {
        expect(control).toBeDisabled()
        expect(control).toHaveAttribute('aria-describedby', 'align-read-only')
      }
    }
    expect(screen.getByTestId('align-review-row-s1')).toBeVisible()
    await user.click(screen.getByTestId('align-review-view-rejected'))
    expect(screen.getByTestId('align-review-unreject-r1')).toBeDisabled()
  })
})

describe('Review — an empty queue says where suggestions come from', () => {
  it('names the two buttons by the labels they carry on the Align stage', () => {
    render(<ReviewStage rows={[]} rejected={[]} onDecide={vi.fn()} onGoToAlign={() => {}} />)
    const empty = screen.getByTestId('align-review-empty')
    expect(empty).toHaveTextContent('Suggest Property Alignments and Auto-Infer Join Alignments, in the Align stage.')
    expect(empty).not.toHaveTextContent('Find joins')
  })
})
