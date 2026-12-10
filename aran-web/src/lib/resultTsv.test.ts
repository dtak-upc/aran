import { describe, expect, it } from 'vitest'
import { pageToTsv, rowsToTsv, tsvCell } from './resultTsv'

describe('copying result cells as TSV (audit §4.3 S4)', () => {
  it('writes one line per row and a tab per column, header first', () => {
    expect(pageToTsv({ headerNames: ['title', 'year'], rows: [['A', 2024], ['B', null]] as never }))
      .toBe('title\tyear\nA\t2024\nB\t')
  })

  it('a NULL is an empty field, never the glyph the grid draws', () => {
    expect(tsvCell(null)).toBe('')
    expect(tsvCell(undefined)).toBe('')
  })

  it("a cell's own tab or line break cannot split it into two cells on paste", () => {
    expect(tsvCell('a\tb\nc\r\nd')).toBe('a b c d')
    expect(rowsToTsv(null, [['x\ty', 'z']])).toBe('x y\tz')
  })

  it('numbers, booleans and nested values are written as text', () => {
    expect([1.5, true, { a: 1 }].map(tsvCell)).toEqual(['1.5', 'true', '{"a":1}'])
  })
})
