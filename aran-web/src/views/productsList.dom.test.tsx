import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { ProductsTable, type ProductListItem } from './ProductsView'
import type { DataProduct } from '@/services/types'

/**
 * The products list is the design system's Table: the tour's anchor is the table, a row
 * opens its product on a click that lands on no control, the arrow keys walk the names, and a
 * product's failure is a detail row that follows it through a sort without counting as a product.
 */

function product(id: string, over: Partial<DataProduct>): DataProduct {
  return {
    id, projectId: 'pr1', name: id, description: null, oql: 'SELECT * FROM Paper', schemaVersionId: 'sv-1',
    accessMode: 'MATERIALIZED', status: 'READY', snapshotId: 'snap', rowCount: 1,
    materializedAt: '2026-09-01T10:00:00Z', lastError: null, createdBy: null, createdAt: '2026-08-01T09:00:00Z', ...over,
  }
}

const ITEMS: ProductListItem[] = [
  { product: product('gamma', { status: 'FAILED', rowCount: 20, materializedAt: '2026-09-01T10:00:00Z', lastError: 'lake full' }), versionLabel: 'v2' },
  { product: product('alpha', { rowCount: 300, materializedAt: '2026-09-02T10:00:00Z' }), versionLabel: 'v2' },
  { product: product('beta', { accessMode: 'VIRTUAL', snapshotId: null, rowCount: null, materializedAt: null }), versionLabel: 'v3' },
]

function renderList(handlers: { onOpenDetail?: (p: DataProduct) => void; onUseWithAgents?: (p: DataProduct) => void } = {}) {
  render(
    <MemoryRouter>
      <ProductsTable items={ITEMS} onOpenDetail={handlers.onOpenDetail ?? (() => {})}
        onUseWithAgents={handlers.onUseWithAgents ?? (() => {})} onMaterialize={() => {}} />
    </MemoryRouter>,
  )
  return screen.getByRole('table', { name: 'The project’s data products' })
}

/** Every body row, a product's by its testid and a detail by the product it follows. */
const bodyRows = (table: HTMLElement) =>
  Array.from(table.querySelectorAll('tbody tr')).map((tr) =>
    tr.getAttribute('data-testid') ?? `detail:${tr.querySelector('[data-testid^="product-error-"]')?.getAttribute('data-testid')}`)

describe('the products list on the shared Table', () => {
  it('is the tour’s anchor; a failure is said under its product, and follows it through a sort', async () => {
    const user = userEvent.setup()
    const table = renderList()
    expect(document.querySelector('#tour-products-list')).toBe(table)
    expect(bodyRows(table)).toEqual(['product-row-gamma', 'detail:product-error-gamma', 'product-row-alpha', 'product-row-beta'])
    expect(within(table).getAllByTestId(/^product-row-/)).toHaveLength(3)
    expect(within(table).getByTestId('product-error-gamma')).toHaveTextContent('lake full')

    await user.click(within(table).getByRole('button', { name: /name/ }))
    expect(within(table).getByRole('columnheader', { name: /name/ })).toHaveAttribute('aria-sort', 'ascending')
    expect(bodyRows(table)).toEqual(['product-row-alpha', 'product-row-beta', 'product-row-gamma', 'detail:product-error-gamma'])
  })

  it('sorts by rows and by the age of its data; a VIRTUAL product, with neither, sorts last either way', async () => {
    const user = userEvent.setup()
    const table = renderList()
    const products = () => bodyRows(table).filter((r) => !r.startsWith('detail:'))
    await user.click(within(table).getByRole('button', { name: /rows/ }))
    expect(products()).toEqual(['product-row-gamma', 'product-row-alpha', 'product-row-beta'])
    await user.click(within(table).getByRole('button', { name: /data as of/ }))
    await user.click(within(table).getByRole('button', { name: /data as of/ }))
    expect(within(table).getByRole('columnheader', { name: /data as of/ })).toHaveAttribute('aria-sort', 'descending')
    expect(products()).toEqual(['product-row-alpha', 'product-row-gamma', 'product-row-beta'])
  })

  it('opens a product on a click in its row, but never on a click meant for a control in it', async () => {
    const user = userEvent.setup()
    const onOpenDetail = vi.fn()
    const onUseWithAgents = vi.fn()
    const table = renderList({ onOpenDetail, onUseWithAgents })
    await user.click(within(within(table).getByTestId('product-row-alpha')).getByText('schema v2'))
    expect(onOpenDetail).toHaveBeenCalledWith(ITEMS[1].product)
    await user.click(within(table).getByTestId('use-with-agents-alpha'))
    expect(onUseWithAgents).toHaveBeenCalledWith(ITEMS[1].product)
    expect(onOpenDetail).toHaveBeenCalledTimes(1)
    // The failure under a row is not the row.
    await user.click(within(table).getByTestId('product-error-gamma'))
    expect(onOpenDetail).toHaveBeenCalledTimes(1)
  })

  it('walks the names with the arrow keys, Home and End, passing over a failure under a row', async () => {
    const user = userEvent.setup()
    const table = renderList()
    const name = (n: string) => within(table).getByTestId(`product-open-${n}`)
    name('gamma').focus()
    await user.keyboard('{ArrowDown}')
    expect(name('alpha')).toHaveFocus()
    within(table).getByTestId('materialize-alpha').focus()
    await user.keyboard('{ArrowDown}')
    expect(name('beta')).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(name('alpha')).toHaveFocus()
    await user.keyboard('{Home}')
    expect(name('gamma')).toHaveFocus()
    await user.keyboard('{End}')
    expect(name('beta')).toHaveFocus()
  })

  it('explains "defined on" on its heading, and pins the name and the actions from their widths', () => {
    const table = renderList()
    expect(within(table).getByRole('columnheader', { name: 'defined on' })).toHaveAttribute('title', expect.stringContaining('provenance, not a pin'))
    expect(within(table).getByRole('columnheader', { name: /name/ })).toHaveClass('lg:sticky')
    expect(within(table).getByRole('columnheader', { name: 'actions' })).toHaveClass('md:sticky')
    // No pin below 768 px: on a phone the row scrolls as one, and the age under the name is not covered.
    expect(within(table).getByRole('columnheader', { name: 'actions' })).not.toHaveClass('sticky')
  })
})
