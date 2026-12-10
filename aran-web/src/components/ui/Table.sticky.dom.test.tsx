import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { Table, type TableColumn } from './Table'

/**
 * Pinned columns (D1; audit J8-F15): a wide table scrolls sideways inside its own box, the name
 * stays at the left edge and the actions at the right, and the table is its own positioned scroll
 * box so its screen-reader-only header labels cannot widen the page around it.
 *
 * Where each pin starts is decided by what the box can hold. jsdom has no layout, so this holds
 * the class contract; the pixels are `e2e/demo/d1-responsive.spec.ts`'s, in Chromium at 320 to
 * 1280 px.
 */

interface Row { id: string; name: string; note: string }
const rows: Row[] = [{ id: '1', name: 'acm_papers.csv', note: 'twenty papers' }]

const columns: TableColumn<Row>[] = [
  { key: 'idx', label: '', srLabel: 'Row', rowNumber: true },
  { key: 'name', label: 'name', sticky: 'left' },
  { key: 'note', label: 'note' },
  { key: 'actions', label: '', srLabel: 'Actions', sticky: 'right' },
]

/** The pin utilities a cell carries without a breakpoint prefix — each applies on a phone. */
const bareUtilities = (el: Element) =>
  Array.from(el.classList).filter((c) => /^(sticky|left-0|right-0|z-\[1\]|bg-card|group-hover:bg-muted|shadow-|max-w-|overflow-hidden)/.test(c))

function renderTable(cols: TableColumn<Row>[] = columns) {
  render(<Table caption="Datasets" columns={cols} rows={rows} rowKey={(r) => r.id} />)
  return within(screen.getByRole('table', { name: 'Datasets' }))
}

describe('Table pinned columns', () => {
  it('pins the name left and the actions right, cells and header alike', () => {
    const table = renderTable()
    expect(table.getByRole('columnheader', { name: 'name' })).toHaveClass('lg:sticky', 'lg:left-0')
    expect(table.getByRole('columnheader', { name: 'Actions' })).toHaveClass('md:sticky', 'md:right-0')
    expect(table.getByRole('cell', { name: 'acm_papers.csv' })).toHaveClass('lg:sticky', 'lg:left-0')
    // A column nobody pinned scrolls.
    const note = table.getByRole('columnheader', { name: 'note' })
    expect(note).not.toHaveClass('md:sticky')
    expect(note).not.toHaveClass('lg:sticky')
  })

  // J8-F15: two pinned columns covered the end of a phone's name cell, and the first fix, which
  // pinned both from 768 px, left a 160 px window there — a failed row's Retry and every unpinned
  // column could never be scrolled into view.
  it('starts the actions at 768 px and the name at 1024 px when a table pins both', () => {
    const table = renderTable()
    const left = [table.getByRole('columnheader', { name: 'name' }), table.getByRole('cell', { name: 'acm_papers.csv' })]
    for (const cell of left) {
      expect(bareUtilities(cell).filter((c) => !c.startsWith('lg:')), 'a left pin utility below `lg:` applies on a tablet').toEqual([])
      expect(cell.className, 'the name is not pinned from `md:`').not.toMatch(/(^|\s)md:(sticky|left-0)/)
    }
    const actions = table.getByRole('columnheader', { name: 'Actions' })
    // Not one unprefixed `sticky`, side, fill or shadow: below 768 px nothing is pinned.
    expect(bareUtilities(actions), 'a right pin utility without `md:` applies on a phone').toEqual([])
  })

  // Tier D review: the bound was `max-width` on the `<td>`, which CSS leaves undefined for a table
  // cell — Chromium honoured it, another engine was free to widen the pin to the name's length. A
  // block inside the cell holds it instead, and a block's max-width caps its share of the column.
  it('bounds a left-pinned cell on a block inside it, so the name cannot widen the pin to the whole box', () => {
    const table = renderTable()
    const cell = table.getByRole('cell', { name: 'acm_papers.csv' })
    const bound = cell.firstElementChild!
    expect(bound.tagName).toBe('DIV')
    expect(bound).toHaveClass('lg:max-w-[22rem]', 'lg:overflow-hidden')
    expect(bound).toHaveTextContent('acm_papers.csv')
    expect(cell.className, 'no max-width on the table cell itself').not.toMatch(/max-w/)
    // The cap belongs to the pin, not to every cell.
    expect(table.getByRole('cell', { name: 'twenty papers' }).innerHTML).not.toMatch(/max-w/)
  })

  // The repositories list had its actions pinned on a phone before D1 and has no reason to lose
  // them: with no name pinned beside them, the two never cover each other.
  it('keeps the actions of a table that pins no name pinned at every width', () => {
    const table = renderTable(columns.map((c) => (c.sticky === 'left' ? { ...c, sticky: undefined } : c)))
    const actions = table.getByRole('columnheader', { name: 'Actions' })
    expect(actions).toHaveClass('sticky', 'right-0')
    expect(actions.className).not.toMatch(/md:sticky/)
    expect(table.getAllByRole('row')[1].lastElementChild).toHaveClass('sticky', 'right-0')
    const name = table.getByRole('columnheader', { name: 'name' })
    expect(name).not.toHaveClass('sticky')
    expect(name).not.toHaveClass('lg:sticky')
  })

  it('is its own positioned scroll box', () => {
    renderTable()
    const box = screen.getByRole('table', { name: 'Datasets' }).parentElement!
    expect(box).toHaveClass('relative', 'overflow-x-auto')
  })
})

/**
 * A sticky header (the profile overview grid, D4 with D1): a heading row sticks to its NEAREST
 * scroll container, and the table's own box is one — `overflow-x: auto` computes `overflow-y` to
 * `auto` as well. So the box that bounds the height has to be that same box: a caller that wraps
 * the table in a `max-h-… overflow-auto` div of its own scrolls the rows in the outer div while the
 * headings stick to the inner one, which never scrolls vertically, and they scroll away with the
 * rows (Tier D merge review). The pixels are `e2e/demo/d-profile-and-provenance.spec.ts`'s.
 */
describe('Table sticky header', () => {
  function renderSticky(cols: TableColumn<Row>[] = columns) {
    render(
      <Table caption="Datasets" columns={cols} rows={rows} rowKey={(r) => r.id}
        stickyHeader scrollBoxClassName="max-h-72" />,
    )
    return within(screen.getByRole('table', { name: 'Datasets' }))
  }

  it('bounds the height on the table\'s own scroll box, the one the headings stick to', () => {
    renderSticky()
    const box = screen.getByRole('table', { name: 'Datasets' }).parentElement!
    expect(box).toHaveClass('relative', 'overflow-x-auto', 'overflow-y-auto', 'max-h-72')
  })

  it('pins every heading to the top of the box, above the body\'s pinned cells', () => {
    const table = renderSticky()
    for (const header of table.getAllByRole('columnheader')) {
      expect(header).toHaveClass('sticky', 'top-0', 'bg-card')
      // Above a body cell pinned at z-[1], so a pinned name or actions cell scrolls UNDER the row.
      expect(header.className).toMatch(/(^|\s)z-\[[23]\]/)
    }
  })

  it('keeps a pinned heading above the headings that scroll sideways under it, and keeps its side', () => {
    const table = renderSticky()
    const name = table.getByRole('columnheader', { name: 'name' })
    const note = table.getByRole('columnheader', { name: 'note' })
    const actions = table.getByRole('columnheader', { name: 'Actions' })
    expect(name).toHaveClass('z-[3]', 'lg:left-0')
    expect(actions).toHaveClass('z-[3]', 'md:right-0')
    expect(note).toHaveClass('z-[2]')
    // One z-index per heading: two would leave the winner to the stylesheet's order.
    for (const header of [name, note, actions]) {
      expect(header.className.match(/(^|\s)(\w+:)?z-\[/g), header.textContent ?? '').toHaveLength(1)
    }
  })

  it('leaves a table without it as it was: no bound, no sticky heading', () => {
    renderTable(columns.map((c) => ({ ...c, sticky: undefined })))
    const box = screen.getByRole('table', { name: 'Datasets' }).parentElement!
    expect(box.className).not.toMatch(/max-h/)
    expect(screen.getByRole('columnheader', { name: 'note' })).not.toHaveClass('sticky')
  })
})
