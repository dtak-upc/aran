import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DatasetProfileTab } from './DatasetProfileTab'
import type { ProfileGroup, StoredColumnProfile } from '@/services/types'

/**
 * The Profile tab's overview grid as a person drives it (UI Tier D4, J3-F10): every column on one
 * screen, the detail of the one picked below it, a search box for a wide table, and headers that
 * sort — reachable from the keyboard, with the picked column and the sort said in the markup.
 */

function column(name: string, index: number, overrides: Partial<StoredColumnProfile> = {}): StoredColumnProfile {
  return {
    columnName: name, columnIndex: index, sourceType: 'VARCHAR',
    cardinality: 40, entropy: 5.1, uniqueness: 1, incompleteness: 0,
    frequencyAvg: 1, frequencyMin: 1, frequencyMax: 1, frequencySd: 0, frequencyIqr: 0,
    valPctMin: 0.025, valPctMax: 0.025, valPctStd: 0, constancy: 0.025,
    lenMaxWord: 6, lenMinWord: 2, lenAvgWord: 4,
    numberWords: 40, wordsCntMax: 1, wordsCntMin: 1, wordsCntAvg: 1, wordsCntSd: 0,
    firstWord: 'a', lastWord: 'z', emptyColumn: false, binaryColumn: false,
    commonValues: [`${name}-example`], commonValuesSoundex: [],
    ...overrides,
  }
}

const SNAPSHOT: ProfileGroup = {
  subject: 'SNAPSHOT', classIri: null, keyEvidence: true,
  columns: [
    column('paper_id', 0),
    column('title', 1, { uniqueness: 0.9, cardinality: 36 }),
    column('year', 2, { sourceType: 'BIGINT', uniqueness: 0.125, cardinality: 5, incompleteness: 0.6 }),
    column('author_id', 3, { uniqueness: 0.5, cardinality: 20 }),
  ],
}
const HARVESTED: ProfileGroup = {
  subject: 'HARVESTED', classIri: null, keyEvidence: false,
  columns: [column('paper_id', 0, { commonValues: [] })],
}

function mount(groups: ProfileGroup[] = [SNAPSHOT]) {
  return render(
    <DatasetProfileTab datasetId="ds-1" load={{ datasetId: 'ds-1', status: 'ready', groups }}
      running={false} runErrors={null} hasSnapshot onRunProfiling={() => {}} onRetry={() => {}} />,
  )
}

/** The column names in the grid, in the order shown. */
function shown() {
  const grid = screen.getByRole('table')
  return within(grid).getAllByRole('row').slice(1)
    .map((r) => within(r).getAllByRole('cell')[0].textContent?.replace('key candidate', '').trim())
}

describe('the overview grid', () => {
  it('shows every column at once and opens the detail of the first', () => {
    mount()
    expect(shown()).toEqual(['paper_id', 'title', 'year', 'author_id'])
    expect(screen.getByRole('region', { name: 'Metrics of paper_id' })).toBeInTheDocument()
    expect(screen.getByTestId('dataset-profile-column-paper_id')).toHaveAttribute('aria-pressed', 'true')
  })

  it('picking a column swaps the detail below the grid and moves the pressed state, by keyboard too', async () => {
    const user = userEvent.setup()
    mount()
    const year = screen.getByTestId('dataset-profile-column-year')

    year.focus()
    await user.keyboard('{Enter}')

    expect(screen.getByRole('region', { name: 'Metrics of year' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Metrics of paper_id' })).toBeNull()
    expect(year).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('dataset-profile-column-paper_id')).toHaveAttribute('aria-pressed', 'false')
    // The detail is the picked column's own: its physical type.
    expect(within(screen.getByTestId('dataset-profile-detail')).getByText('BIGINT')).toBeInTheDocument()
  })

  it('a click on the row, not only on its name, picks the column', async () => {
    const user = userEvent.setup()
    mount()
    await user.click(within(screen.getByTestId('dataset-profile-row-author_id')).getAllByRole('cell')[1])
    expect(screen.getByRole('region', { name: 'Metrics of author_id' })).toBeInTheDocument()
  })

  it('narrows a wide table by name, says how many matched, and says so when none does', async () => {
    const user = userEvent.setup()
    mount()
    const box = screen.getByRole('searchbox', { name: 'Filter columns by name' })

    await user.type(box, '_ID')
    expect(shown()).toEqual(['paper_id', 'author_id'])
    expect(screen.getByText('Columns (2 of 4)')).toBeInTheDocument()

    await user.clear(box)
    await user.type(box, 'nothing like it')
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent('No column is named like “nothing like it”.')
  })

  it('keeps the picked column when the search hides its row, so the detail does not jump', async () => {
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByTestId('dataset-profile-column-year'))
    await user.type(screen.getByRole('searchbox', { name: 'Filter columns by name' }), 'title')
    expect(shown()).toEqual(['title'])
    expect(screen.getByRole('region', { name: 'Metrics of year' })).toBeInTheDocument()
  })

  it('sorts by a header and says which way (aria-sort), so the emptiest column is one press away', async () => {
    const user = userEvent.setup()
    mount()
    const emptyHeader = screen.getByRole('columnheader', { name: /Null/ })

    await user.click(screen.getByTestId('table-sort-nulls'))
    expect(emptyHeader).toHaveAttribute('aria-sort', 'ascending')
    await user.click(screen.getByTestId('table-sort-nulls'))
    expect(emptyHeader).toHaveAttribute('aria-sort', 'descending')
    expect(shown()[0]).toBe('year')
  })

  // Tier D review: the header said "Empty" over the share of NULLs, so a column of blank strings
  // read 0 % "empty" beside its "[blank]" example. It is headed by what it measures.
  it('heads the NULL share "Null": a column of blank strings reads 0 % there beside its [blank] example', () => {
    mount([{ ...SNAPSHOT, columns: [column('notes', 0, { incompleteness: 0, commonValues: [''], uniqueness: 0.025, cardinality: 1 })] }])
    const table = screen.getByRole('table')
    expect(within(table).queryByRole('columnheader', { name: /Empty/ })).toBeNull()
    const headers = within(table).getAllByRole('columnheader').map((h) => h.textContent)
    const at = headers.findIndex((h) => h?.startsWith('Null'))
    expect(at).toBeGreaterThan(-1)
    const row = within(table).getAllByRole('row')[1]
    const cells = within(row).getAllByRole('cell')
    expect(cells[at]).toHaveTextContent('0')
    expect(row).toHaveTextContent('[blank]')
    expect(table).toHaveAccessibleName(/share of NULLs \(a blank string is a value, not a NULL\)/)
  })

  // The profiler compares values lowercased and trimmed (they feed join scoring), so the most
  // common one is shown as compared: under a plain "Example" heading it read as the stored value.
  // One column read three ways (recorded, detected, queried) read as a contradiction: the
  // profile's type is the one found in the data, and is headed as such.
  it('heads the profiled type as the type detected in the data', () => {
    mount()
    const table = screen.getByRole('table')
    expect(within(table).getByRole('columnheader', { name: /Detected type/ })).toBeInTheDocument()
  })

  it('heads the most common value as lowercased, not as an example of the stored data', () => {
    mount()
    const table = screen.getByRole('table')
    expect(within(table).getByRole('columnheader', { name: /Most common \(lowercased\)/ })).toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: /^Example/ })).toBeNull()
  })

  it('names a column that could be a join key, and only one the planner could trust', () => {
    mount([SNAPSHOT, HARVESTED])
    expect(screen.getByTestId('dataset-profile-key-paper_id')).toHaveTextContent('key candidate')
    expect(screen.queryByTestId('dataset-profile-key-title')).toBeNull()
  })

  // Tier D merge review: the grid's headings stick to the table's OWN scroll box (an
  // `overflow-x: auto` box scrolls vertically too), so that box has to be the one bounded in height.
  // Wrapped in a `max-h-72 overflow-auto` div of its own, the rows scrolled in the outer div and the
  // headings scrolled away with them. jsdom has no layout: this holds the structure, and the pixels
  // are e2e/demo/d-profile-and-provenance.spec.ts's.
  it('is one scroll box: the headings stick to the box whose height is bounded', () => {
    mount()
    const box = screen.getByRole('table').parentElement!
    expect(box).toHaveClass('max-h-72', 'overflow-x-auto', 'overflow-y-auto')
    for (const header of screen.getAllByRole('columnheader')) expect(header).toHaveClass('sticky', 'top-0')
    // Nothing between the table's box and the overview section scrolls or bounds the height.
    for (let el = box.parentElement; el && el !== screen.getByTestId('dataset-profile-overview'); el = el.parentElement) {
      expect(el.className, 'a second scroll box around the grid').not.toMatch(/overflow-(auto|scroll|y-auto|x-auto)|max-h-/)
    }
  })

  it('switching generation starts that generation at its first column with no search carried over', async () => {
    const user = userEvent.setup()
    mount([SNAPSHOT, HARVESTED])
    await user.click(screen.getByTestId('dataset-profile-column-year'))
    await user.type(screen.getByRole('searchbox', { name: 'Filter columns by name' }), 'ye')

    await user.click(screen.getByTestId('dataset-profile-group-HARVESTED'))

    expect(screen.getByRole('searchbox', { name: 'Filter columns by name' })).toHaveValue('')
    expect(shown()).toEqual(['paper_id'])
    expect(screen.getByRole('region', { name: 'Metrics of paper_id' })).toBeInTheDocument()
    // The catalog's numbers are labelled as the estimates they are.
    expect(screen.getByRole('columnheader', { name: /Distinct \(est\.\)/ })).toBeInTheDocument()
  })

  // Tier D merge review: one estimate, one formatter (R5) — the grid cell and the detail card
  // below it read the same catalog number, so they say it the same way, and a missing one is a
  // dash in both rather than "~—" in the card. The wire's `cardinality` is a long, so "missing" is
  // the defensive branch: a non-finite value, which the grid's own model already reads as absent.
  it('says a catalog estimate the same way in the grid and in the detail, a missing one as a dash', () => {
    mount([{ ...HARVESTED, columns: [column('paper_id', 0, { cardinality: 1234, commonValues: [] }), column('title', 1, { cardinality: Number.NaN, commonValues: [] })] }])
    const detailOf = () => within(screen.getByTestId('dataset-profile-detail')).getByText('Distinct values (est.)').nextElementSibling
    const cellOf = (name: string) => within(screen.getByTestId(`dataset-profile-row-${name}`)).getAllByRole('cell')[2]

    expect(cellOf('paper_id')).toHaveTextContent('~1,234')
    expect(detailOf()).toHaveTextContent('~1,234')

    fireEvent.click(screen.getByTestId('dataset-profile-column-title'))
    expect(cellOf('title')).toHaveTextContent(/^—$/)
    expect(detailOf()).toHaveTextContent(/^—$/)
  })
})
