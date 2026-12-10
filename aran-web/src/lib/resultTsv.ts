import type { QueryRunResult } from '@/services/types'

/**
 * Tab-separated text of result cells — what a spreadsheet pastes as rows and columns (audit §4.3
 * S4: "copy cells, rows or a selection as TSV from the keyboard"; the Snowsight and BigQuery
 * Studio grids copy the same way). A cell's own tab or line break would split it into two cells
 * on paste, so it becomes a space; a NULL is an empty cell, never the `∅` the grid draws for it.
 */
export function tsvCell(cell: unknown): string {
  return cellText(cell).replace(/[\t\r\n]+/g, ' ')
}

/**
 * A result cell as text, before any format's escaping: NULL is empty, and a nested value is its
 * JSON. The CSV writer shares it, so a copied cell and a downloaded one read the same.
 */
export function cellText(cell: unknown): string {
  if (cell === null || cell === undefined) return ''
  return typeof cell === 'string' ? cell : typeof cell === 'object' ? JSON.stringify(cell) : String(cell)
}

export function rowsToTsv(header: string[] | null, rows: unknown[][]): string {
  const lines = header ? [header.map(tsvCell).join('\t')] : []
  for (const row of rows) lines.push(row.map(tsvCell).join('\t'))
  return lines.join('\n')
}

/** The whole page on screen, header first — one page, never the query's result (R5). */
export function pageToTsv(r: Pick<QueryRunResult, 'headerNames' | 'rows'>): string {
  return rowsToTsv(r.headerNames, r.rows as unknown[][])
}

/**
 * The cells a text selection touches, as TSV: one line per row it spans, one field per cell, in
 * table order. A selection inside one cell is left to the browser's own copy (null here): the
 * user selected text, not cells.
 *
 * `cellValue` reads a cell back as the value its row holds (by body row and column index), so a
 * NULL copies as an empty field rather than as the glyph on screen, and a sorted grid copies what
 * it shows.
 */
export function selectionToTsv(
  table: HTMLTableElement,
  selection: Pick<Selection, 'rangeCount' | 'isCollapsed' | 'getRangeAt'>,
  cellValue: (row: number, col: number) => unknown,
): string | null {
  if (selection.isCollapsed || selection.rangeCount === 0) return null
  const ranges = Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i))
  const picked = (cell: Element) => ranges.some((r) => overlaps(r, cell))
  const lines: string[] = []
  let cells = 0
  const headerCells = Array.from(table.tHead?.rows[0]?.cells ?? []).filter(picked)
  if (headerCells.length > 0) {
    lines.push(headerCells.map((th) => tsvCell(headerLabel(th))).join('\t'))
    cells += headerCells.length
  }
  Array.from(table.tBodies[0]?.rows ?? []).forEach((tr, ri) => {
    const values: string[] = []
    Array.from(tr.cells).forEach((td, ci) => {
      if (picked(td)) values.push(tsvCell(cellValue(ri, ci)))
    })
    if (values.length > 0) {
      lines.push(values.join('\t'))
      cells += values.length
    }
  })
  return cells > 1 ? lines.join('\n') : null
}

/**
 * Whether a selection range covers any of a cell's contents — compared by boundary points, the
 * definition the DOM's own `intersectsNode` uses, without its edge case at a range that starts or
 * ends exactly on the cell's boundary (a selection that merely touches a cell does not pick it).
 */
function overlaps(range: Range, cell: Element): boolean {
  const own = cell.ownerDocument.createRange()
  own.selectNodeContents(cell)
  return range.compareBoundaryPoints(Range.END_TO_START, own) < 0
    && range.compareBoundaryPoints(Range.START_TO_END, own) > 0
}

/** A header's label — its first text node, the same read `WorkbenchPage.column()` makes. */
function headerLabel(th: Element): string {
  const label = Array.from(th.childNodes).find((n) => n.nodeType === 3)
  return (label?.textContent ?? '').trim()
}
