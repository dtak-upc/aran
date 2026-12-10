import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { MemoryRouter } from 'react-router-dom'
import { server } from '@/test/server'
import { CubesSection } from './CubesSection'
import type { CubeDto, DataProduct } from '@/services/types'

/**
 * The cubes list is the design system's Table: each cube keeps its row testid, its status
 * rolled up from its star products with the ones needing attention linked, the API's order until a
 * heading is pressed, and its actions pinned; the arrow keys walk the rows' "view cube.yaml".
 */

function cube(id: string, name: string, fact: string, dimensions: number, createdAt: string, productIds: string[]): CubeDto {
  return {
    id, name, description: null, factClassIri: `http://x/${fact}`, createdAt, jobIds: [],
    products: productIds.map((pid, i) => ({ id: pid, role: i === 0 ? 'FACT' : 'DIMENSION', name: `${name}_${pid}` })),
    definition: {
      factClassIri: `http://x/${fact}`, measures: [], calendar: null,
      dimensions: Array.from({ length: dimensions }, (_, i) => ({ name: `d${i}` })) as CubeDto['definition']['dimensions'],
    },
  }
}

const CUBES = [
  cube('c1', 'sales', 'Order', 2, '2026-09-02T10:00:00Z', ['p1', 'p2']),
  cube('c2', 'authorship', 'Paper', 3, '2026-09-01T10:00:00Z', ['p3']),
  cube('c3', 'venues', 'Venue', 1, '2026-09-03T10:00:00Z', ['p4']),
]

const product = (id: string, status: DataProduct['status']) => ({ id, name: id, status }) as DataProduct

function renderCubes() {
  server.use(http.get('/api/projects/pr1/cubes', () => HttpResponse.json(CUBES)))
  render(
    <MemoryRouter>
      <CubesSection projectId="pr1" shapeOpen={false} onShapeClose={() => {}} onProductsChanged={() => {}}
        products={[product('p1', 'READY'), product('p2', 'STALE'), product('p3', 'READY'), product('p4', 'FAILED')]} />
    </MemoryRouter>,
  )
}

const order = (table: HTMLElement) =>
  within(table).getAllByRole('row').slice(1).map((r) => r.getAttribute('data-testid'))

describe('the cubes list on the shared Table', () => {
  it('rolls each cube’s status up from its star products and links the ones that need attention', async () => {
    renderCubes()
    const table = await screen.findByRole('table', { name: 'The project’s cubes' }, { timeout: 5000 })
    expect(screen.getByTestId('cubes-list')).toBe(table)
    const sales = within(table).getByTestId('cube-status-sales')
    expect(sales).toHaveTextContent('STALE')
    expect(within(sales).getByRole('link', { name: 'sales_p2' })).toHaveAttribute('href', '/products/p2')
    expect(within(sales).queryByRole('link', { name: 'sales_p1' })).toBeNull()
    expect(within(table).getByTestId('cube-status-authorship')).toHaveTextContent('READY')
    expect(within(table).getByRole('columnheader', { name: 'status' }))
      .toHaveAttribute('title', "Its worst star product's status — what needs attention")
    expect(within(table).getByTitle('http://x/Order')).toHaveTextContent('Order')
    expect(within(table).getByRole('columnheader', { name: 'actions' })).toHaveClass('sticky', 'right-0')
  })

  it('keeps the order it is given until a heading is pressed, then sorts by name, fact, dimensions or when created', async () => {
    const user = userEvent.setup()
    renderCubes()
    const table = await screen.findByRole('table', { name: 'The project’s cubes' }, { timeout: 5000 })
    expect(order(table)).toEqual(['cube-row-sales', 'cube-row-authorship', 'cube-row-venues'])
    await user.click(within(table).getByRole('button', { name: /name/ }))
    expect(within(table).getByRole('columnheader', { name: /name/ })).toHaveAttribute('aria-sort', 'ascending')
    expect(order(table)).toEqual(['cube-row-authorship', 'cube-row-sales', 'cube-row-venues'])
    await user.click(within(table).getByRole('button', { name: /fact/ }))
    expect(order(table)).toEqual(['cube-row-sales', 'cube-row-authorship', 'cube-row-venues'])
    await user.click(within(table).getByRole('button', { name: /dimensions/ }))
    await user.click(within(table).getByRole('button', { name: /dimensions/ }))
    expect(order(table)).toEqual(['cube-row-authorship', 'cube-row-sales', 'cube-row-venues'])
    await user.click(within(table).getByRole('button', { name: /created/ }))
    expect(order(table)).toEqual(['cube-row-authorship', 'cube-row-sales', 'cube-row-venues'])
    await user.click(within(table).getByRole('button', { name: /created/ }))
    expect(order(table)).toEqual(['cube-row-venues', 'cube-row-sales', 'cube-row-authorship'])
  })

  it('walks the rows from each row’s "view cube.yaml" with the arrow keys, Home and End, from any control in a row', async () => {
    const user = userEvent.setup()
    renderCubes()
    const table = await screen.findByRole('table', { name: 'The project’s cubes' }, { timeout: 5000 })
    const yaml = (name: string) => within(table).getByTestId(`cube-yaml-${name}`)
    // From a product link in the status cell, not only from the primary.
    within(table).getByRole('link', { name: 'sales_p2' }).focus()
    await user.keyboard('{ArrowDown}')
    expect(yaml('authorship')).toHaveFocus()
    await user.keyboard('{End}')
    expect(yaml('venues')).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(yaml('authorship')).toHaveFocus()
    within(table).getByTestId('cube-delete-venues').focus()
    await user.keyboard('{Home}')
    expect(yaml('sales')).toHaveFocus()
  })
})
