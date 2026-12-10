import { describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Table, type TableColumn, type TableRowAttributes, type TableSort } from './Table'

/**
 * The one data table (UI audit C4, J8-F10, J2-F28): sortable headers that say how they sort
 * (aria-sort, WAI-ARIA APG sortable table), arrow keys that walk the rows' primary links, a row
 * click that never steals a click meant for a control in the row, and a pinned actions column.
 */

interface Row { id: string; name: string; size: number | null; kind: string }

const rows: Row[] = [
  { id: 'a', name: 'papers', size: 20, kind: 'csv' },
  { id: 'b', name: 'Authors', size: null, kind: 'json' },
  { id: 'c', name: 'venues', size: 100, kind: 'csv' },
]

const columns: TableColumn<Row>[] = [
  { key: 'idx', label: '', srLabel: 'Row', rowNumber: true },
  { key: 'name', label: 'name', sortValue: true },
  { key: 'size', label: 'size', sortValue: true },
  { key: 'kind', label: 'kind' },
  { key: 'actions', label: '', srLabel: 'Actions', sticky: 'right' },
]

function names() {
  return screen.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[1].textContent)
}

function Harness(props: { onRowClick?: (r: Row) => void; controlled?: boolean }) {
  const [sort, setSort] = useState<TableSort | null>(null)
  return (
    <>
      <Table
        caption="Datasets"
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        onRowClick={props.onRowClick}
        {...(props.controlled ? { sort, onSortChange: setSort } : {})}
        renderCell={{
          name: (r) => <a href={`#${r.id}`} data-row-primary>{r.name}</a>,
          actions: (r) => <button type="button" aria-label={`Delete ${r.name}`}>×</button>,
          kind: (r) => <input aria-label={`kind of ${r.name}`} defaultValue={r.kind} />,
        }}
      />
      <output data-testid="sort">{sort ? `${sort.key}:${sort.dir}` : 'none'}</output>
    </>
  )
}

describe('Table — sorting', () => {
  it('a header press sorts ascending then descending, and only the sorted column carries aria-sort', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const table = screen.getByRole('table', { name: 'Datasets' })
    const nameHeader = within(table).getByRole('columnheader', { name: /name/ })
    const sizeHeader = within(table).getByRole('columnheader', { name: /size/ })
    expect(nameHeader).not.toHaveAttribute('aria-sort')

    await user.click(within(nameHeader).getByRole('button', { name: /name/ }))
    expect(nameHeader).toHaveAttribute('aria-sort', 'ascending')
    expect(sizeHeader).not.toHaveAttribute('aria-sort')
    // Text sorts without regard to case.
    expect(names()).toEqual(['Authors', 'papers', 'venues'])

    await user.click(within(nameHeader).getByRole('button', { name: /name/ }))
    expect(nameHeader).toHaveAttribute('aria-sort', 'descending')
    expect(names()).toEqual(['venues', 'papers', 'Authors'])
  })

  it('numbers sort as numbers and an absent value sorts last whichever way', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const sizeButton = screen.getByRole('button', { name: /size/ })
    await user.click(sizeButton)
    expect(names()).toEqual(['papers', 'venues', 'Authors'])
    await user.click(sizeButton)
    expect(names()).toEqual(['venues', 'papers', 'Authors'])
  })

  it('the row numbers follow the order shown', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: /name/ }))
    const firstCells = screen.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[0].textContent)
    expect(firstCells).toEqual(['01', '02', '03'])
  })

  it('a controlled table reports the order it is asked for (the URL keeps it)', async () => {
    const user = userEvent.setup()
    render(<Harness controlled />)
    await user.click(screen.getByRole('button', { name: /size/ }))
    expect(screen.getByTestId('sort')).toHaveTextContent('size:asc')
    expect(names()).toEqual(['papers', 'venues', 'Authors'])
  })

  it('a presorted table shows the order its caller gives and asks the caller for the next, never reordering', async () => {
    const user = userEvent.setup()
    const asked: Array<TableSort | null> = []
    function Presorted() {
      const [sort, setSort] = useState<TableSort>({ key: 'size', dir: 'desc' })
      return (
        <Table
          caption="Datasets"
          columns={columns}
          // Not the order a size sort would give: the caller's own rule keeps Authors first.
          rows={rows}
          rowKey={(r) => r.id}
          presorted
          sort={sort}
          onSortChange={(next) => { asked.push(next); if (next) setSort(next) }}
        />
      )
    }
    render(<Presorted />)
    const sizeHeader = screen.getByRole('columnheader', { name: /size/ })
    expect(sizeHeader).toHaveAttribute('aria-sort', 'descending')
    expect(names()).toEqual(['papers', 'Authors', 'venues'])

    await user.click(screen.getByRole('button', { name: /name/ }))
    expect(asked).toEqual([{ key: 'name', dir: 'asc' }])
    expect(screen.getByRole('columnheader', { name: /name/ })).toHaveAttribute('aria-sort', 'ascending')
    expect(sizeHeader).not.toHaveAttribute('aria-sort')
    expect(names()).toEqual(['papers', 'Authors', 'venues'])
  })

  it('a caller\'s sortTitle describes each sortable heading with the sort it is given', async () => {
    const user = userEvent.setup()
    render(
      <Table caption="Datasets" columns={columns} rows={rows} rowKey={(r) => r.id}
        sortTitle={(col, sort) => (sort?.key === col.key ? `${col.label} ${sort.dir}` : `by ${col.label}`)} />,
    )
    const button = (name: RegExp) => screen.getByRole('button', { name })
    expect(button(/name/)).toHaveAccessibleDescription('by name')
    await user.click(button(/size/))
    expect(button(/size/)).toHaveAccessibleDescription('size asc')
    expect(button(/name/)).toHaveAccessibleDescription('by name')
  })

  it('a heading without a sortTitle has no description', () => {
    render(<Harness />)
    expect(screen.getByRole('button', { name: /name/ })).not.toHaveAttribute('title')
  })

  it('an empty header still has a name for a screen reader', () => {
    render(<Harness />)
    expect(screen.getByRole('columnheader', { name: 'Actions' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'Row' })).toBeInTheDocument()
  })
})

describe('Table — rows from the keyboard', () => {
  it('ArrowDown, ArrowUp, Home and End move between the rows\' primary links, from anywhere in a row', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const link = (name: string) => screen.getByRole('link', { name })
    link('papers').focus()
    await user.keyboard('{ArrowDown}')
    expect(link('Authors')).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(link('venues')).toHaveFocus()
    // Past the last row, nothing moves.
    await user.keyboard('{ArrowDown}')
    expect(link('venues')).toHaveFocus()
    await user.keyboard('{Home}')
    expect(link('papers')).toHaveFocus()
    await user.keyboard('{End}')
    expect(link('venues')).toHaveFocus()
    // From a row's action button too.
    screen.getByRole('button', { name: 'Delete Authors' }).focus()
    await user.keyboard('{ArrowUp}')
    expect(link('papers')).toHaveFocus()
  })

  it('leaves the arrow keys to a field inside a row', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const field = screen.getByRole('textbox', { name: 'kind of papers' })
    field.focus()
    await user.keyboard('{ArrowDown}')
    expect(field).toHaveFocus()
  })

  it('passes over a row with nothing to land on, and never lands on a select whose next arrow press would change it', async () => {
    const user = userEvent.setup()
    interface Member { id: string; name: string; revoked: boolean; self: boolean }
    const members: Member[] = [
      { id: 'a', name: 'Ana', revoked: false, self: false },
      // Revoked: no control at all.
      { id: 'b', name: 'Bru', revoked: true, self: false },
      // Its own row: the actions are disabled and only the role select is enabled.
      { id: 'c', name: 'Cai', revoked: false, self: true },
      { id: 'd', name: 'Dan', revoked: false, self: false },
    ]
    render(
      <Table
        caption="Members"
        columns={[{ key: 'role', label: 'Role' }, { key: 'actions', label: '', srLabel: 'Actions' }]}
        rows={members}
        rowKey={(r) => r.id}
        renderCell={{
          role: (r) => (r.revoked ? 'revoked' : (
            <select aria-label={`Role for ${r.name}`} defaultValue="MEMBER">
              <option value="MEMBER">Member</option>
              <option value="OWNER">Owner</option>
            </select>
          )),
          actions: (r) => (r.revoked ? null : <button type="button" disabled={r.self}>Remove {r.name}</button>),
        }}
      />,
    )
    const remove = (name: string) => screen.getByRole('button', { name: `Remove ${name}` })
    remove('Ana').focus()
    await user.keyboard('{ArrowDown}')
    expect(remove('Dan')).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(remove('Ana')).toHaveFocus()
    await user.keyboard('{End}')
    expect(remove('Dan')).toHaveFocus()
    await user.keyboard('{Home}')
    expect(remove('Ana')).toHaveFocus()
    expect(screen.getByRole('combobox', { name: 'Role for Cai' })).toHaveValue('MEMBER')
  })
})

describe('Table — pointer', () => {
  it('a click on the row activates it; a click on a control in the row is only that control\'s', async () => {
    const user = userEvent.setup()
    const onRowClick = vi.fn()
    render(<Harness onRowClick={onRowClick} />)
    const row = screen.getAllByRole('row')[1]
    await user.click(within(row).getAllByRole('cell')[0])
    expect(onRowClick).toHaveBeenCalledWith(rows[0])
    onRowClick.mockClear()
    await user.click(within(row).getByRole('button', { name: 'Delete papers' }))
    expect(onRowClick).not.toHaveBeenCalled()
  })

  it('pins the actions column to the right edge at every width when no name is pinned beside it', () => {
    render(<Harness />)
    const actionsCell = screen.getByRole('button', { name: 'Delete papers' }).closest('td')!
    expect(actionsCell).toHaveClass('sticky', 'right-0')
  })
})

/**
 * What the hand-rolled tables needed before they could move onto this one: a row's state
 * and the facts a page object reads off it, a detail row under a row (discovery's evidence, a
 * revoke confirmation), a table that says why it is empty, and a list picked by checkboxes.
 */
describe('Table — detail rows', () => {
  interface Cand { id: string; name: string; size: number; open: boolean }
  const cands: Cand[] = [
    { id: 'a', name: 'papers', size: 20, open: true },
    { id: 'b', name: 'authors', size: 5, open: false },
    { id: 'c', name: 'venues', size: 100, open: true },
  ]
  const candColumns: TableColumn<Cand>[] = [
    { key: 'name', label: 'name', sortValue: true },
    { key: 'size', label: 'size', sortValue: true },
    { key: 'actions', label: '', srLabel: 'Actions' },
  ]

  function DetailHarness(props: { onRowClick?: (r: Cand) => void; withDetailTestId?: boolean }) {
    return (
      <Table
        caption="Candidates"
        columns={candColumns}
        rows={cands}
        rowKey={(r) => r.id}
        getRowTestId={(r) => `cand-${r.id}`}
        onRowClick={props.onRowClick}
        renderCell={{
          name: (r) => <a href={`#${r.id}`} data-row-primary>{r.name}</a>,
          actions: (r) => <button type="button">Expand {r.name}</button>,
        }}
        renderDetail={(r) => (r.open ? <button type="button">Keep {r.name}</button> : null)}
        {...(props.withDetailTestId ? { getDetailTestId: (r: Cand) => `cand-detail-${r.id}` } : {})}
      />
    )
  }

  const bodyRows = () => Array.from(screen.getByRole('table', { name: 'Candidates' }).querySelectorAll('tbody tr'))

  it('renders a non-null detail as its own row directly under its row, one cell across every column', () => {
    render(<DetailHarness />)
    const rowsNow = bodyRows()
    // papers, its detail, authors (no detail), venues, its detail.
    expect(rowsNow.map((r) => r.getAttribute('data-testid'))).toEqual(['cand-a', null, 'cand-b', 'cand-c', null])
    const detailCell = rowsNow[1].querySelectorAll('td')
    expect(detailCell).toHaveLength(1)
    expect(detailCell[0]).toHaveAttribute('colspan', String(candColumns.length))
    expect(detailCell[0]).toHaveTextContent('Keep papers')
    // A row with a detail draws no line under itself; the detail closes the pair.
    expect(rowsNow[0].className).not.toMatch(/border-b/)
    expect(rowsNow[2].className).toMatch(/border-b/)
  })

  it('names a detail row only when asked, never with the row testid a page object counts', () => {
    render(<DetailHarness withDetailTestId />)
    expect(screen.getByTestId('cand-detail-a')).toHaveTextContent('Keep papers')
    expect(screen.queryByTestId('cand-detail-b')).toBeNull()
    expect(screen.getAllByTestId(/^cand-[abc]$/)).toHaveLength(3)
  })

  it('keeps each detail under its own row through a sort', async () => {
    const user = userEvent.setup()
    render(<DetailHarness />)
    await user.click(screen.getByRole('button', { name: /size/ }))
    await user.click(screen.getByRole('button', { name: /size/ }))
    expect(bodyRows().map((r) => r.getAttribute('data-testid') ?? r.textContent)).toEqual(
      ['cand-c', 'Keep venues', 'cand-a', 'Keep papers', 'cand-b'],
    )
  })

  it('the arrow keys pass over detail rows, and from inside one move to the nearest row of the list', async () => {
    const user = userEvent.setup()
    render(<DetailHarness />)
    const link = (name: string) => screen.getByRole('link', { name })
    link('papers').focus()
    await user.keyboard('{ArrowDown}')
    expect(link('authors')).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(link('venues')).toHaveFocus()
    // End lands on the last row of the list, not on the detail under it.
    await user.keyboard('{Home}{End}')
    expect(link('venues')).toHaveFocus()
    await user.keyboard('{ArrowUp}{ArrowUp}')
    expect(link('papers')).toHaveFocus()
    // From a control inside papers' detail: down is the next row, up is the row it belongs to.
    screen.getByRole('button', { name: 'Keep papers' }).focus()
    await user.keyboard('{ArrowDown}')
    expect(link('authors')).toHaveFocus()
    screen.getByRole('button', { name: 'Keep papers' }).focus()
    await user.keyboard('{ArrowUp}')
    expect(link('papers')).toHaveFocus()
  })

  it('a click in a detail row is not a click on its row', async () => {
    const user = userEvent.setup()
    const onRowClick = vi.fn()
    render(<DetailHarness onRowClick={onRowClick} />)
    await user.click(bodyRows()[1].querySelector('td')!)
    expect(onRowClick).not.toHaveBeenCalled()
  })
})

describe('Table — row state', () => {
  it('adds a row\'s state class to its own and puts its data attributes on the row', () => {
    render(
      <Table
        caption="Mappings"
        columns={[{ key: 'name', label: 'name' }]}
        rows={[{ id: 'm1', name: 'title', flagged: true }, { id: 'm2', name: 'year', flagged: false }]}
        rowKey={(r) => r.id}
        getRowTestId={(r) => `mapping-${r.id}`}
        getRowAttributes={(r) => ({ className: r.flagged ? 'bg-warning/10' : undefined, 'data-flagged': r.flagged || undefined, 'data-rank': r.id })}
      />,
    )
    const flagged = screen.getByTestId('mapping-m1')
    expect(flagged).toHaveClass('bg-warning/10', 'group')
    expect(flagged).toHaveAttribute('data-flagged', 'true')
    expect(flagged).toHaveAttribute('data-rank', 'm1')
    const plain = screen.getByTestId('mapping-m2')
    expect(plain).not.toHaveClass('bg-warning/10')
    expect(plain).not.toHaveAttribute('data-flagged')
  })
})

describe('Table — the row testid is getRowTestId\'s alone', () => {
  it('keeps it when getRowAttributes names one too, so a page object counting rows by it misses none', () => {
    const renaming = (r: { id: string }): TableRowAttributes => ({
      // @ts-expect-error -- the type refuses it; that the row drops it at run time is what this test pins.
      'data-testid': `renamed-${r.id}`,
      'data-rank': r.id,
    })
    render(
      <Table
        caption="Mappings"
        columns={[{ key: 'name', label: 'name' }]}
        rows={[{ id: 'm1', name: 'title' }, { id: 'm2', name: 'year' }]}
        rowKey={(r) => r.id}
        getRowTestId={(r) => `mapping-${r.id}`}
        getRowAttributes={renaming}
      />,
    )
    expect(screen.getAllByTestId(/^mapping-m[12]$/)).toHaveLength(2)
    expect(screen.queryByTestId(/^renamed-/)).toBeNull()
    expect(screen.getByTestId('mapping-m1')).toHaveAttribute('data-rank', 'm1')
  })
})

describe('Table — the table element', () => {
  it('carries the id a tour step anchors on and the testid a test finds it by, on the table its caption names', () => {
    render(
      <Table caption="Data products" id="tour-products-list" testId="products-list" columns={columns} rows={rows} rowKey={(r) => r.id} />,
    )
    const table = screen.getByTestId('products-list')
    expect(table).toBe(screen.getByRole('table', { name: 'Data products' }))
    expect(document.querySelector('#tour-products-list')).toBe(table)
    expect(within(table).getAllByRole('row')).toHaveLength(rows.length + 1)
  })

  it('puts neither on the table when none is given, as before', () => {
    render(<Table caption="Data products" columns={columns} rows={rows} rowKey={(r) => r.id} />)
    const table = screen.getByRole('table', { name: 'Data products' })
    expect(table).not.toHaveAttribute('id')
    expect(table).not.toHaveAttribute('data-testid')
  })
})

describe('Table — a heading’s tooltip', () => {
  it('says what a column holds that its label cannot, on its heading, sortable or not', () => {
    render(
      <Table caption="Classes" rows={rows} rowKey={(r) => r.id} columns={[
        { key: 'name', label: 'name' },
        { key: 'size', label: 'rows (est.)', title: 'Estimated from column profiles — not a count', sortValue: true },
        { key: 'kind', label: 'kind', title: 'How it is stored' },
      ]} />,
    )
    const table = screen.getByRole('table', { name: 'Classes' })
    expect(within(table).getByRole('columnheader', { name: /rows \(est\.\)/ }))
      .toHaveAttribute('title', 'Estimated from column profiles — not a count')
    expect(within(table).getByRole('columnheader', { name: 'kind' })).toHaveAttribute('title', 'How it is stored')
    expect(within(table).getByRole('columnheader', { name: 'name' })).not.toHaveAttribute('title')
  })
})

describe('Table — empty', () => {
  it('says why it is empty in one row across every column, under the headings', () => {
    render(<Table caption="Members" columns={columns} rows={[] as Row[]} rowKey={(r) => r.id} empty="Nobody matches." />)
    const table = screen.getByRole('table', { name: 'Members' })
    expect(within(table).getAllByRole('columnheader')).toHaveLength(columns.length)
    const body = within(table).getAllByRole('row').slice(1)
    expect(body).toHaveLength(1)
    const cell = within(body[0]).getByRole('cell')
    expect(cell).toHaveAttribute('colspan', String(columns.length))
    expect(cell).toHaveTextContent('Nobody matches.')
  })

  it('renders no body row for an empty table without it, and none beside rows', () => {
    const { rerender } = render(<Table caption="Members" columns={columns} rows={[] as Row[]} rowKey={(r) => r.id} />)
    expect(screen.getAllByRole('row')).toHaveLength(1)
    rerender(<Table caption="Members" columns={columns} rows={rows} rowKey={(r) => r.id} empty="Nobody matches." />)
    expect(screen.queryByText('Nobody matches.')).toBeNull()
  })
})

describe('Table — a list picked by checkboxes', () => {
  it('walks from a row\'s checkbox as from a link; a text field still keeps the arrow keys', async () => {
    const user = userEvent.setup()
    render(
      <Table
        caption="Queue"
        columns={[{ key: 'pick', label: '', srLabel: 'Selected' }, { key: 'label', label: 'label' }]}
        rows={rows}
        rowKey={(r) => r.id}
        renderCell={{
          pick: (r) => <input type="checkbox" data-row-primary aria-label={`Select ${r.name}`} />,
          label: (r) => <input type="text" aria-label={`Label of ${r.name}`} defaultValue={r.name} />,
        }}
      />,
    )
    const box = (name: string) => screen.getByRole('checkbox', { name: `Select ${name}` })
    box('papers').focus()
    await user.keyboard('{ArrowDown}')
    expect(box('Authors')).toHaveFocus()
    await user.keyboard('{End}')
    expect(box('venues')).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(box('Authors')).toHaveFocus()
    const field = screen.getByRole('textbox', { name: 'Label of Authors' })
    field.focus()
    await user.keyboard('{ArrowDown}')
    expect(field).toHaveFocus()
  })

  it('lands on a row\'s first enabled control while its primary is disabled, instead of not moving', async () => {
    const user = userEvent.setup()
    render(
      <Table
        caption="Candidates"
        columns={[{ key: 'pick', label: 'Select' }, { key: 'more', label: 'Evidence' }]}
        rows={rows}
        rowKey={(r) => r.id}
        renderCell={{
          // Authors is already added: its box cannot be ticked, so it cannot take focus either.
          pick: (r) => <input type="checkbox" data-row-primary disabled={r.id === 'b'} aria-label={`Accept ${r.name}`} />,
          more: (r) => <button type="button">Evidence for {r.name}</button>,
        }}
      />,
    )
    screen.getByRole('checkbox', { name: 'Accept papers' }).focus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('button', { name: 'Evidence for Authors' })).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('checkbox', { name: 'Accept venues' })).toHaveFocus()
  })
})
