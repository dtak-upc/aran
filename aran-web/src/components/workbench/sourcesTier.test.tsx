import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { SchemaList } from './SchemaList'

/**
 * SQL mode's schema panel shows the sources-tier authoring names — the table and column
 * names a SQL statement actually types (`SELECT title FROM acm`), which are neither the OQL
 * class names nor the IRI-bearing view internals.
 *
 * Re-pointed from CatalogBrowser to SchemaList with UI Tier B1b (audit §4.5); every assertion kept.
 */

const SOURCE_TABLES = [
  { name: 'acm', datasetId: 'ds1', columns: ['author_id', 'title', 'year'] },
  { name: 'researchers', datasetId: 'ds3', columns: ['id', 'name'] },
]

const noop = () => {}

describe('the sources tier in the schema panel', () => {
  it('renders one entry per source table, keyed by its authoring name', () => {
    const html = renderToStaticMarkup(
      <SchemaList catalog={null} lang="sql" sourceTables={SOURCE_TABLES} onInsert={noop} onCopy={noop} />,
    )
    expect(html).toContain('data-testid="catalog-source-acm"')
    expect(html).toContain('data-testid="catalog-source-researchers"')
    expect(html).toContain('Source tables')
    // The authoring column names are visible — they are what the statement types.
    expect(html).toContain('author_id')
  })

  it('renders no sources section in the OQL tier — OQL mode is unchanged', () => {
    const html = renderToStaticMarkup(
      <SchemaList catalog={null} lang="oql" sourceTables={SOURCE_TABLES} onInsert={noop} onCopy={noop} />,
    )
    expect(html).not.toContain('Source tables')
    expect(html).not.toContain('catalog-source-')
  })
})
