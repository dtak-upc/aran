import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MappingPanel } from './MappingPanel'
import type { ModelMapping } from '@/services/types'

/**
 * The accepted alignments are the design system's Table: listed in the model's order until
 * a heading is pressed, sortable by either side, the concept, the kind and when each was added,
 * walked by keyboard, and a row the last compile failure named still says so.
 */

const mapping = (id: string, over: Partial<ModelMapping>): ModelMapping => ({
  id, kind: 'datatype', sourceIri: `http://ex/source/d1/${id}_a`, targetIri: `http://ex/source/d2/${id}_b`,
  label: id, status: 'ACCEPTED', evidence: null, author: null, comment: null, createdAt: '2026-09-25T00:00:00Z',
  ...over,
})

const MAPPINGS = [
  mapping('title', { createdAt: '2026-09-22T00:00:00Z' }),
  mapping('author', { kind: 'join', label: 'join_author_rid|writtenBy|forward', createdAt: '2026-09-24T00:00:00Z' }),
  mapping('Paper', { kind: 'class', createdAt: '2026-09-20T00:00:00Z' }),
]

function renderPanel(flagged: string[] = [], mappings: ModelMapping[] = MAPPINGS) {
  render(<MappingPanel acceptedMappings={mappings} onDelete={() => {}} joinEdges={[]} flaggedIds={new Set(flagged)} />)
  return within(screen.getByRole('table', { name: 'Accepted alignments' }))
}

const order = (table: ReturnType<typeof renderPanel>) =>
  table.getAllByRole('row').slice(1).map((r) => r.getAttribute('data-testid'))

describe('Accepted alignments on the shared Table', () => {
  it('lists the model\'s order until a heading is pressed, then sorts by concept and by when each was added', async () => {
    const user = userEvent.setup()
    const table = renderPanel()
    expect(order(table)).toEqual(['align-mapping-title', 'align-mapping-author', 'align-mapping-Paper'])
    // A join sorts under its own name (`join_author_rid`), not its packed label.
    await user.click(table.getByRole('button', { name: /Integrated concept/ }))
    expect(order(table)).toEqual(['align-mapping-author', 'align-mapping-Paper', 'align-mapping-title'])
    await user.click(table.getByRole('button', { name: /Added/ }))
    expect(table.getByRole('columnheader', { name: /Added/ })).toHaveAttribute('aria-sort', 'ascending')
    expect(order(table)).toEqual(['align-mapping-Paper', 'align-mapping-title', 'align-mapping-author'])
  })

  it('sorts each side by the local name it shows, and the kind by its name', async () => {
    const user = userEvent.setup()
    // Each order below is one no other key gives: neither the model's, nor the full IRIs' (the
    // namespaces run against the local names), nor the other side's, nor the kinds'.
    const table = renderPanel([], [
      mapping('m1', { kind: 'join', sourceIri: 'http://ex/source/a/zeta', targetIri: 'http://ex/source/z/beta' }),
      mapping('m2', { kind: 'datatype', sourceIri: 'http://ex/source/z/alpha', targetIri: 'http://ex/source/a/gamma' }),
      mapping('m3', { kind: 'class', sourceIri: 'http://ex/source/m/mu', targetIri: 'http://ex/source/m/alpha' }),
    ])
    const heading = (name: RegExp) => table.getByRole('columnheader', { name })
    expect(order(table)).toEqual(['align-mapping-m1', 'align-mapping-m2', 'align-mapping-m3'])

    await user.click(table.getByRole('button', { name: /Source Element A/ }))
    expect(heading(/Source Element A/)).toHaveAttribute('aria-sort', 'ascending')
    expect(order(table)).toEqual(['align-mapping-m2', 'align-mapping-m3', 'align-mapping-m1'])
    await user.click(table.getByRole('button', { name: /Source Element A/ }))
    expect(heading(/Source Element A/)).toHaveAttribute('aria-sort', 'descending')
    expect(order(table)).toEqual(['align-mapping-m1', 'align-mapping-m3', 'align-mapping-m2'])

    await user.click(table.getByRole('button', { name: /Source Element B/ }))
    expect(heading(/Source Element B/)).toHaveAttribute('aria-sort', 'ascending')
    expect(heading(/Source Element A/)).not.toHaveAttribute('aria-sort')
    expect(order(table)).toEqual(['align-mapping-m3', 'align-mapping-m1', 'align-mapping-m2'])

    await user.click(table.getByRole('button', { name: /Type/ }))
    expect(heading(/Type/)).toHaveAttribute('aria-sort', 'ascending')
    expect(order(table)).toEqual(['align-mapping-m3', 'align-mapping-m2', 'align-mapping-m1'])
  })

  it('walks the rows from each row\'s delete button, and leaves the actions pinned and named', async () => {
    const user = userEvent.setup()
    const table = renderPanel()
    const del = (pair: string) => table.getByRole('button', { name: `Delete alignment ${pair}` })
    del('title_a ↔ title_b').focus()
    await user.keyboard('{ArrowDown}')
    expect(del('author_a ↔ author_b')).toHaveFocus()
    await user.keyboard('{End}')
    expect(del('Paper_a ↔ Paper_b')).toHaveFocus()
    expect(table.getByRole('columnheader', { name: 'Actions' })).toHaveClass('sticky', 'right-0')
  })

  it('scrolls in the table\'s own box, bounded by the panel, so its headings and sideways scrollbar stay on screen', () => {
    const { container } = render(<MappingPanel acceptedMappings={MAPPINGS} onDelete={() => {}} joinEdges={[]} />)
    const box = screen.getByRole('table', { name: 'Accepted alignments' }).parentElement!
    expect(box).toHaveClass('overflow-x-auto', 'overflow-y-auto', 'min-h-0', 'flex-1')
    expect(box.parentElement).toHaveClass('flex', 'flex-col', 'min-h-0', 'max-h-[420px]')
    // A second scroll box around it would scroll the rows while the headings stick to the inner
    // one, and sink the sideways scrollbar below the panel's visible 420 px.
    for (let el = box.parentElement; el && el !== container; el = el.parentElement) {
      expect(el.className).not.toMatch(/overflow-(x-|y-)?(auto|scroll)/)
    }
    expect(screen.getByRole('columnheader', { name: /Source Element A/ })).toHaveClass('sticky', 'top-0')
  })

  it('marks a row the last compile failure named, and only that row', () => {
    const table = renderPanel(['author'])
    const flagged = table.getByTestId('align-mapping-author')
    expect(flagged).toHaveAttribute('data-flagged', 'true')
    expect(flagged).toHaveClass('bg-warning/10', 'border-l-warning')
    expect(flagged).toHaveTextContent('Named in the last compile error')
    // The note wraps inside the name's 150 px block instead of widening the column to its length.
    expect(table.getByText('Named in the last compile error').parentElement).toHaveClass('max-w-[150px]')
    expect(table.getByTestId('align-mapping-title')).not.toHaveAttribute('data-flagged')
  })

  it('selects, scrolls to and focuses the alignment a link names, once', () => {
    const scrolled: Element[] = []
    const scroll = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this) }
    try {
      const { rerender } = render(<MappingPanel acceptedMappings={MAPPINGS} onDelete={() => {}} joinEdges={[]} focusedMappingId="author" />)
      const row = screen.getByTestId('align-mapping-author')
      expect(row).toHaveAttribute('data-focused', 'true')
      expect(row).toContainElement(document.activeElement as HTMLElement)
      expect(row).toHaveTextContent('Opened from the error')
      expect(scrolled).toEqual([row])
      expect(screen.getByTestId('align-mapping-title')).not.toHaveAttribute('data-focused')

      // A re-render (the model re-read) does not pull focus back to the row.
      screen.getByRole('button', { name: 'Delete alignment title_a ↔ title_b' }).focus()
      rerender(<MappingPanel acceptedMappings={[...MAPPINGS]} onDelete={() => {}} joinEdges={[]} focusedMappingId="author" />)
      expect(screen.getByRole('button', { name: 'Delete alignment title_a ↔ title_b' })).toHaveFocus()
      expect(scrolled).toHaveLength(1)
    } finally {
      Element.prototype.scrollIntoView = scroll
    }
  })

  it('ignores an alignment id that names no row', () => {
    render(<MappingPanel acceptedMappings={MAPPINGS} onDelete={() => {}} joinEdges={[]} focusedMappingId="gone" />)
    expect(document.querySelector('[data-focused]')).toBeNull()
  })
})
