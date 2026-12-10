import { describe, expect, it } from 'vitest'
import { formatSort, nextSort, parseSort, sortRows } from './tableSort'

/** The table's order, as the URL holds it (`?sort=name:desc`) and as the rows come out. */
describe('tableSort', () => {
  it('reads and writes the URL form, and an unknown column reads as no order', () => {
    expect(parseSort('name:desc', ['name', 'size'])).toEqual({ key: 'name', dir: 'desc' })
    expect(parseSort('name', ['name'])).toEqual({ key: 'name', dir: 'asc' })
    expect(parseSort('dropped:asc', ['name'])).toBeNull()
    expect(parseSort(null, ['name'])).toBeNull()
    expect(formatSort({ key: 'size', dir: 'asc' })).toBe('size:asc')
    expect(formatSort(null)).toBeNull()
  })

  it('a header press goes ascending, descending, ascending', () => {
    expect(nextSort(null, 'name')).toEqual({ key: 'name', dir: 'asc' })
    expect(nextSort({ key: 'name', dir: 'asc' }, 'name')).toEqual({ key: 'name', dir: 'desc' })
    expect(nextSort({ key: 'name', dir: 'desc' }, 'name')).toEqual({ key: 'name', dir: 'asc' })
    expect(nextSort({ key: 'name', dir: 'desc' }, 'size')).toEqual({ key: 'size', dir: 'asc' })
  })

  it('keeps ties in their order and leaves the input untouched', () => {
    const rows = [{ k: 'b', n: 1 }, { k: 'a', n: 1 }, { k: 'c', n: 0 }]
    const out = sortRows(rows, [{ key: 'n', sortValue: true }], { key: 'n', dir: 'asc' })
    expect(out.map((r) => r.k)).toEqual(['c', 'b', 'a'])
    expect(rows.map((r) => r.k)).toEqual(['b', 'a', 'c'])
  })

  it('an unsortable or unknown column leaves the order as it was', () => {
    const rows = [{ k: 'b' }, { k: 'a' }]
    expect(sortRows(rows, [{ key: 'k' }], { key: 'k', dir: 'asc' })).toBe(rows)
    expect(sortRows(rows, [{ key: 'k', sortValue: true }], { key: 'x', dir: 'asc' })).toBe(rows)
  })
})
