import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { DatasetPreviewTab } from './DatasetPreviewTab'
import { previewCaption } from '@/lib/previewCaption'

/**
 * J2-F29: five rows with no "sample" label passed for the file, and a loading line said
 * "Compiling integration catalog…" while nothing compiled.
 */
describe('the raw preview says what it shows', () => {
  it('a capped sample says it is the first rows, and that there are more', () => {
    expect(previewCaption({ rows: [[1], [2], [3], [4], [5]], rowLimit: 5, truncated: true }))
      .toBe('First 5 rows of the current snapshot — it has more.')
  })

  it('under the cap, it is all of them', () => {
    expect(previewCaption({ rows: [[1], [2]], rowLimit: 5, truncated: false }))
      .toBe('All 2 rows of the current snapshot.')
  })

  it('with no cap stated, it claims neither "first" nor "all"', () => {
    expect(previewCaption({ rows: [[1]] })).toBe('1 row of the current snapshot.')
  })

  it('says how old the copy is when the server knows when it was taken (J2-F29, C3 review)', () => {
    const zone = { timeZone: 'UTC' }
    expect(previewCaption({ rows: [[1], [2], [3], [4], [5]], rowLimit: 5, truncated: true,
      snapshotTakenAt: '2026-07-01T09:00:00Z' }, zone))
      .toBe('First 5 rows of the snapshot taken 1 Jul 2026, 09:00 UTC — it has more.')
    expect(previewCaption({ rows: [[1]], rowLimit: 5, truncated: false, snapshotTakenAt: null }, zone))
      .toBe('All 1 row of the current snapshot.')
  })

  it('a JSON document shown as its text says lines, never rows (C3 review)', () => {
    const lines = Array.from({ length: 20 }, (_, i) => [`line ${i}`])
    expect(previewCaption({ rows: lines, rowLimit: 20, truncated: true, unit: 'LINES' }))
      .toBe('First 20 lines of the file\u2019s text — it could not be read as a table; it has more.')
    expect(previewCaption({ rows: [['{']], rowLimit: 20, truncated: false, unit: 'LINES' }))
      .toBe('All 1 line of the file\u2019s text — it could not be read as a table.')
    expect(previewCaption({ rows: lines, rowLimit: 20, truncated: true, unit: 'LINES' })).not.toMatch(/rows/)
  })

  it('the caption sits outside the table, and loading says what is happening', () => {
    const html = renderToStaticMarkup(<DatasetPreviewTab datasetName="acm" loading={false}
      data={{ headers: ['a'], rows: [['1']], rowLimit: 5, truncated: false }} error={null} onRetry={() => {}} />)
    expect(html).toMatch(/data-testid="dataset-preview-caption"[^>]*>All 1 row of the current snapshot\.<\/p>/)
    expect(html.indexOf('dataset-preview-caption')).toBeLessThan(html.indexOf('dataset-preview-table'))
    const loading = renderToStaticMarkup(<DatasetPreviewTab datasetName="acm" loading data={null} error={null} onRetry={() => {}} />)
    expect(loading).toContain('Reading the first rows of the snapshot')
    expect(loading).not.toContain('Compiling')
  })
})
