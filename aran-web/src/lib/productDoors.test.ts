import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  baseTableName,
  JDBC_DRIVER_ARTIFACT, allRowsDownload, builtAgainstLabel, downloadFailure, downloadRetryable, connectionDetails, deleteImpact, deleteNeedsTypedName,
  openButtonTestId, previewsOnOpen, productDeleteRequest, productDoors,
} from './productDoors'
import type { DataProduct } from '@/services/types'

const repoFile = (path: string) => readFileSync(join(process.cwd(), '..', path), 'utf8')

function product(overrides: Partial<DataProduct> = {}): DataProduct {
  return {
    id: 'prod-1',
    projectId: 'proj-1',
    name: 'Papers per year',
    description: null,
    oql: 'SELECT Paper.year FROM Paper',
    schemaVersionId: 'sv-2',
    accessMode: 'MATERIALIZED',
    status: 'READY',
    snapshotId: 'snap-1',
    rowCount: 42,
    materializedAt: '2026-08-01T10:00:00Z',
    lastError: null,
    createdBy: null,
    createdAt: '2026-07-01T09:00:00Z',
    tableName: 'Papers_per_year',
    builtAgainstVersionId: 'sv-3',
    ...overrides,
  }
}

const VERSIONS = { 'sv-2': 2, 'sv-3': 3 }

describe('builtAgainstLabel (UI-OD12)', () => {
  it('names the version the rows were built under, and the one the product was defined against when they differ', () => {
    expect(builtAgainstLabel(product(), VERSIONS)).toBe('built against v3 · defined against v2')
  })

  it('says only "built against" when the two agree', () => {
    expect(builtAgainstLabel(product({ builtAgainstVersionId: 'sv-2' }), VERSIONS)).toBe('built against v2')
  })

  it('does not invent a version for a build that predates the record', () => {
    expect(builtAgainstLabel(product({ builtAgainstVersionId: null }), VERSIONS))
      .toBe('built before builds recorded their schema version')
  })

  it('says a never-built product is not built, and says nothing for a VIRTUAL one (it has no build)', () => {
    expect(builtAgainstLabel(product({ snapshotId: null, status: 'DRAFT', builtAgainstVersionId: null }), VERSIONS))
      .toBe('not built yet')
    expect(builtAgainstLabel(product({ accessMode: 'VIRTUAL', snapshotId: null, builtAgainstVersionId: null }), VERSIONS))
      .toBeNull()
  })

  it('falls back to a short id for a version the list does not know', () => {
    expect(builtAgainstLabel(product({ builtAgainstVersionId: 'abcdef0123456789' }), VERSIONS))
      .toBe('built against abcdef01 · defined against v2')
  })
})

describe('productDoors (J6-F4) — where a READY product can be read from', () => {
  it('serves a built MATERIALIZED product over JDBC and Iceberg under its catalog table name', () => {
    const doors = productDoors(product())
    expect(doors.jdbc).toBe('SELECT * FROM products.Papers_per_year')
    expect(doors.iceberg).toEqual({ served: true, table: 'products.Papers_per_year' })
  })

  it('serves a VIRTUAL product over JDBC, and says why Iceberg does not', () => {
    const doors = productDoors(product({ accessMode: 'VIRTUAL', snapshotId: null }))
    expect(doors.jdbc).toBe('SELECT * FROM products.Papers_per_year')
    expect(doors.iceberg).toMatchObject({ served: false, reason: expect.stringMatching(/no files/i) })
  })

  it('believes the server when it says the Iceberg catalog does not serve a built product (columns never recorded)', () => {
    const doors = productDoors(product({ servedOverIceberg: false }))
    expect(doors.jdbc).toBe('SELECT * FROM products.Papers_per_year')
    expect(doors.iceberg).toMatchObject({ served: false, reason: expect.stringMatching(/recorded their columns/) })
    expect(deleteImpact(product({ servedOverIceberg: false })).join('\n')).not.toMatch(/Iceberg/)
  })

  it('names the project\'s catalog in the JDBC statement when the handle is known', () => {
    expect(productDoors(product(), 'papers_lab').jdbc).toBe('SELECT * FROM papers_lab.products.Papers_per_year')
    expect(productDoors(product(), 'papers_lab').iceberg).toEqual({ served: true, table: 'products.Papers_per_year' })
  })

  it('offers no door for a product that has never been built', () => {
    const doors = productDoors(product({ status: 'DRAFT', snapshotId: null }))
    expect(doors.jdbc).toBeNull()
    expect(doors.iceberg).toMatchObject({ served: false, reason: expect.stringMatching(/^Not built yet — build it/) })
  })
})

describe('previewsOnOpen (J6-F19) — opening a product never queries its sources', () => {
  it('loads a built MATERIALIZED product\'s snapshot preview on open', () => {
    expect(previewsOnOpen(product())).toBe(true)
  })

  it('has nothing to load for a MATERIALIZED product never built', () => {
    expect(previewsOnOpen(product({ status: 'DRAFT', snapshotId: null }))).toBe(false)
  })

  it('never runs a VIRTUAL product live just because it was opened', () => {
    expect(previewsOnOpen(product({ accessMode: 'VIRTUAL', snapshotId: null }))).toBe(false)
  })

  it('reads a payload without accessMode as MATERIALIZED', () => {
    expect(previewsOnOpen(product({ accessMode: undefined }))).toBe(true)
  })
})

describe('openButtonTestId', () => {
  it('is the product-open-<name> the products page object clicks, and where focus returns', () => {
    expect(openButtonTestId('beta')).toBe('product-open-beta')
  })
})

describe('allRowsDownload / downloadFailure (J6-F4) — getting every row out', () => {
  it('offers a built product that the file route serves, and any VIRTUAL one', () => {
    expect(allRowsDownload(product())).toEqual({ available: true })
    expect(allRowsDownload(product({ accessMode: 'VIRTUAL', snapshotId: null }))).toEqual({ available: true })
  })

  it('says why not for a never-built product, or one the file route does not serve', () => {
    expect(allRowsDownload(product({ status: 'DRAFT', snapshotId: null })))
      .toMatchObject({ available: false, reason: 'Not built yet — build it first' })
    expect(allRowsDownload(product({ servedOverIceberg: false })))
      .toMatchObject({ available: false, reason: expect.stringMatching(/refresh it once/) })
  })

  it('turns the route\'s 404 into what happened and what to do, not "download failed: 404"', () => {
    const notFound = Object.assign(new Error('download failed: 404'), { status: 404 })
    expect((downloadFailure(notFound) as Error).message).toMatch(/no longer served — reload the list .* or refresh the product/)
    const other = Object.assign(new Error('egress limit reached'), { status: 429 })
    expect(downloadFailure(other)).toBe(other)
    expect(downloadFailure('boom')).toBe('boom')
  })

  // Tier D merge review: the failure was flattened to a string, losing the ApiError's correlation id.
  it('keeps the error itself — its kind and correlation id — when it rewords a 404', () => {
    const withMessage = function (this: object, message: string) { return { ...this, message, reworded: true } }
    const notFound = { status: 404, kind: 'not-found', correlationId: 'c-1', message: 'Not found', withMessage }
    expect(downloadFailure(notFound)).toMatchObject({ kind: 'not-found', correlationId: 'c-1', reworded: true })
  })

  it('offers Retry only where it can succeed: never on a 402 or a 404, nor after a stop', () => {
    expect(downloadRetryable({ status: 402, kind: 'licence' })).toBe(false)
    expect(downloadRetryable({ status: 404, kind: 'not-found' })).toBe(false)
    expect(downloadRetryable({ status: 403, kind: 'forbidden' })).toBe(false)
    expect(downloadRetryable({ status: 0, kind: 'cancelled' })).toBe(false)
    expect(downloadRetryable({ status: 0, kind: 'network' })).toBe(true)
    expect(downloadRetryable({ status: 503, kind: 'server' })).toBe(true)
    expect(downloadRetryable(new TypeError('Failed to fetch'))).toBe(true)
  })
})

describe('connectionDetails (J6-F4) — how a client reaches the doors', () => {
  const c = connectionDetails('https://aran.example/')

  it("builds the Avatica URL docs-site's jdbc.md documents, on this deployment's origin, with a token placeholder", () => {
    expect(c.jdbcUrl).toBe(
      'jdbc:avatica:remote:url=https://aran.example/api/jdbc;serialization=json;authentication=BASIC;'
        + 'avatica_user=aran;avatica_password=<your-token>',
    )
    expect(repoFile('docs-site/docs/tools/jdbc.md'))
      .toContain('/api/jdbc;serialization=json;authentication=BASIC;avatica_user=aran;avatica_password=<your-token>')
  })

  it('names the driver class the docs name, from the avatica-core version the server is built with', () => {
    expect(c.jdbcDriverClass).toBe('org.apache.calcite.avatica.remote.Driver')
    expect(repoFile('docs-site/docs/tools/jdbc.md')).toContain(`Driver class: ${c.jdbcDriverClass}`)
    // The page names `avatica`, the one-jar artifact a tool can load by itself; the server builds
    // against `avatica-core` of the same release, whose jar alone fails with NoClassDefFoundError.
    expect(JDBC_DRIVER_ARTIFACT).toMatch(/^avatica \d+\.\d+\.\d+$/)
    const version = JDBC_DRIVER_ARTIFACT.replace('avatica ', '')
    expect(repoFile('aran-application/build.gradle')).toContain(`org.apache.calcite.avatica:avatica-core:${version}'`)
    expect(repoFile('docs-site/docs/tools/jdbc.md')).toContain(`avatica-${version}.jar`)
  })

  it('gives the Iceberg REST catalog URI without /v1 (clients append it) and the one namespace', () => {
    expect(c.icebergCatalogUri).toBe('https://aran.example/api/iceberg')
    expect(c.icebergNamespace).toBe('products')
  })
})

describe('deleteImpact / deleteNeedsTypedName (J6-F17)', () => {
  it('names every door that stops resolving for a READY product', () => {
    const lines = deleteImpact(product())
    expect(lines.join('\n')).toContain('products.Papers_per_year')
    expect(lines.join('\n')).toMatch(/JDBC/)
    expect(lines.join('\n')).toMatch(/Iceberg/)
    expect(lines.join('\n')).toMatch(/agents/i)
    expect(deleteNeedsTypedName(product())).toBe(true)
  })

  it('names the JDBC statement with the project handle, as the Access tab does', () => {
    expect(deleteImpact(product(), 'research').join('\n'))
      .toContain('JDBC clients: SELECT * FROM research.products.Papers_per_year stops resolving.')
    expect(productDeleteRequest(product(), 'research').consequences?.join('\n'))
      .toContain('research.products.Papers_per_year')
  })

  it('asks for no typed name for a DRAFT nobody can read, and says nothing reads it', () => {
    const draft = product({ status: 'DRAFT', snapshotId: null })
    expect(deleteNeedsTypedName(draft)).toBe(false)
    expect(deleteImpact(draft).join('\n')).toMatch(/nothing reads it yet/i)
  })

  it('treats a STALE product as readable — it is still served', () => {
    expect(deleteNeedsTypedName(product({ status: 'STALE' }))).toBe(true)
  })

  it('asks for the name of a FAILED product that still serves its previous snapshot over JDBC', () => {
    const failed = product({ status: 'FAILED', lastError: 'boom' })
    expect(deleteNeedsTypedName(failed)).toBe(true)
    expect(deleteImpact(failed).join('\n')).toMatch(/JDBC clients: SELECT \* FROM products\.Papers_per_year stops resolving/)
  })

  it('says agents lose a product whose refresh is running or failed: the sidecar serves its previous build', () => {
    for (const status of ['FAILED', 'MATERIALIZING', 'STALE'] as const) {
      expect(deleteImpact(product({ status })).join('\n'), status).toMatch(/Agents \(MCP\)/)
    }
  })

  it('does not claim agents lose a virtual product the sidecar already hides (its query no longer plans)', () => {
    const broken = product({ accessMode: 'VIRTUAL', status: 'FAILED', snapshotId: null })
    expect(deleteImpact(broken).join('\n')).not.toMatch(/Agents \(MCP\)/)
    expect(deleteImpact({ ...broken, status: 'READY' }).join('\n')).toMatch(/Agents \(MCP\)/)
  })

  it('always asks for the name of a VIRTUAL product — it is readable the moment it exists', () => {
    expect(deleteNeedsTypedName(product({ accessMode: 'VIRTUAL', snapshotId: null }))).toBe(true)
  })
})

describe('baseTableName — the table a product is served as, before a collision suffix', () => {
  it.each([
    ['papers_by_author', 'papers_by_author'],
    ['  Papers with authors ', 'Papers_with_authors'],
    ['2024 papers', 'p_2024_papers'],
    ['int_papers', 'p_int_papers'],
    ['src_x', 'p_src_x'],
    ['Int_papers', 'Int_papers'],
    ['---', 'product'],
    ['', 'product'],
    ['café', 'caf_'],
  ])('%j → %j', (name, table) => {
    expect(baseTableName(name)).toBe(table)
  })
})
