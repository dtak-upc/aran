import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ProductSchema, ProductUsedBy, type Loadable } from './ProductSections'
import type { DataProduct, ProductUsage } from '@/services/types'

/**
 * A product's Schema and Used by tables are the design system's Table: each keeps the order
 * it is given — the columns as recorded, the reads as the server counts them — until a heading is
 * pressed, and the table is still found by its testid.
 */

const PRODUCT: DataProduct = {
  id: 'p1', projectId: 'pr1', name: 'papers', description: null, oql: 'SELECT * FROM Paper',
  schemaVersionId: 'sv-1', accessMode: 'MATERIALIZED', status: 'READY', snapshotId: 'snap-1', rowCount: 42,
  materializedAt: '2026-08-01T10:00:00Z', lastError: null, createdBy: null, createdAt: '2026-07-01T09:00:00Z',
  columns: [
    { name: 'title', typeName: 'VARCHAR', jdbcType: 12 },
    { name: 'year', typeName: 'BIGINT', jdbcType: -5 },
    { name: 'doi', typeName: 'VARCHAR', jdbcType: 12 },
  ],
}

const firstCells = (table: HTMLElement) =>
  within(table).getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[0].textContent)

describe('the Schema tab’s columns on the shared Table', () => {
  it('lists the columns as recorded, then by name or type when a heading is pressed', async () => {
    const user = userEvent.setup()
    render(<ProductSchema product={PRODUCT} />)
    const table = screen.getByRole('table', { name: 'Product columns' })
    expect(screen.getByTestId('product-columns')).toBe(table)
    expect(firstCells(table)).toEqual(['title', 'year', 'doi'])

    await user.click(within(table).getByRole('button', { name: /column/ }))
    expect(within(table).getByRole('columnheader', { name: /column/ })).toHaveAttribute('aria-sort', 'ascending')
    expect(firstCells(table)).toEqual(['doi', 'title', 'year'])

    await user.click(within(table).getByRole('button', { name: /type/ }))
    expect(within(table).getByRole('columnheader', { name: /type/ })).toHaveAttribute('aria-sort', 'ascending')
    // BIGINT before VARCHAR; the two VARCHARs keep their recorded order.
    expect(firstCells(table)).toEqual(['year', 'title', 'doi'])
  })
})

describe('Used by’s reads on the shared Table', () => {
  const usage: Loadable<ProductUsage> = {
    data: {
      days: 30,
      byKind: [
        { kind: 'JDBC', events: 4, rows: 120, bytes: 0, lastAt: '2026-09-30T08:00:00Z' },
        { kind: 'MATERIALIZE', events: 1, rows: 3, bytes: 0, lastAt: '2026-09-01T00:00:00Z' },
        { kind: 'PREVIEW', events: 12, rows: 40, bytes: 0, lastAt: null },
        { kind: 'ICEBERG', events: 2, rows: 900, bytes: 0, lastAt: '2026-09-29T08:00:00Z' },
      ],
      readers: [],
    },
    error: null, loading: false, retry: () => {},
  }

  it('lists the reads as counted, builds left out, and sorts by reads, rows or the last read', async () => {
    const user = userEvent.setup()
    render(<ProductUsedBy product={PRODUCT} usage={usage} />)
    const table = screen.getByRole('table', { name: 'Reads by kind' })
    expect(screen.getByTestId('product-usage-kinds')).toBe(table)
    const order = () => firstCells(table).map((t) => t!.split(' ')[0])
    expect(order()).toEqual(['JDBC', 'previews', 'Iceberg'])

    await user.click(within(table).getByRole('button', { name: /reads/ }))
    await user.click(within(table).getByRole('button', { name: /reads/ }))
    expect(within(table).getByRole('columnheader', { name: /reads/ })).toHaveAttribute('aria-sort', 'descending')
    expect(order()).toEqual(['previews', 'JDBC', 'Iceberg'])

    await user.click(within(table).getByRole('button', { name: /rows/ }))
    expect(order()).toEqual(['previews', 'JDBC', 'Iceberg'])

    // A kind never read last sorts after the dated ones, whichever way the column runs.
    await user.click(within(table).getByRole('button', { name: /last/ }))
    expect(order()).toEqual(['Iceberg', 'JDBC', 'previews'])
    await user.click(within(table).getByRole('button', { name: /last/ }))
    expect(order()).toEqual(['JDBC', 'Iceberg', 'previews'])
  })
})
