import { describe, expect, it } from 'vitest'
import {
  browsableTables,
  canReadLive,
  engineScansLive,
  enrolmentModes,
  filterTables,
  identifierFromFile,
  liveCostNote,
  outcomeSummary,
  selectionState,
} from './enrolment'
import type { DataRepository, RelationalEngineInfo } from '@/services/types'

const base = { id: 'r1', projectId: 'p1', tenantId: 't1', name: 'warehouse', description: '' }

function pg(federated: boolean, engine = 'POSTGRESQL'): DataRepository {
  return { ...base, type: 'RELATIONAL_DB', engine, host: 'db', port: 5432, database: 'd', federated }
}

const engines: RelationalEngineInfo[] = [
  { id: 'POSTGRESQL', displayName: 'PostgreSQL', defaultPort: 5432, supportsFederation: true, bulkExtract: 'LAKE_NATIVE', bulkExtractReady: true },
  { id: 'ORACLE', displayName: 'Oracle', defaultPort: 1521, supportsFederation: false, bulkExtract: 'JDBC_GENERIC', bulkExtractReady: true },
  { id: 'HBASE', displayName: 'HBase', defaultPort: 2181, supportsFederation: false, bulkExtract: 'NONE', bulkExtractReady: false },
]

describe('enrolment modes — what a repository can take (J2-F8, J2-F9)', () => {
  it('a federated Postgres can import tables and read them live — but takes no upload (C3 review 3)', () => {
    // Every dataset of a federated database is read live: an uploaded file would be read from a
    // table named after its identifier, which does not exist (RepositoryKinds' FEDERATION_DISABLED).
    expect(enrolmentModes(pg(true), engines)).toEqual(['import', 'live'])
  })

  it('without federation a table is only imported — "read live" is not offered for something the server would copy — and a file can be uploaded', () => {
    expect(enrolmentModes(pg(false), engines)).toEqual(['import', 'upload'])
  })

  it('an engine with no live scanner is never offered live, whatever its flag says', () => {
    expect(canReadLive(pg(true, 'ORACLE'), engines)).toBe(false)
  })

  it('an engine that cannot extract offers upload alone', () => {
    expect(enrolmentModes(pg(false, 'HBASE'), engines)).toEqual(['upload'])
  })

  it('an Iceberg catalog imports or reads live; object storage takes uploads only (V35); a file system too', () => {
    const iceberg: DataRepository = { ...base, type: 'ICEBERG_REST', catalogUri: 'http://c', provider: 'S3' }
    const bucket: DataRepository = { ...base, type: 'OBJECT_STORAGE', provider: 'S3', bucketName: 'b' }
    const files: DataRepository = { ...base, type: 'FILE_SYSTEM' }
    expect(enrolmentModes(iceberg, engines)).toEqual(['import', 'live', 'upload'])
    expect(enrolmentModes(bucket, engines)).toEqual(['upload'])
    expect(enrolmentModes(files, engines)).toEqual(['upload'])
  })

  it('before the engine capabilities load, live is judged by the engines known to have a scanner', () => {
    expect(canReadLive(pg(true), null)).toBe(true)
    expect(canReadLive(pg(true, 'ORACLE'), null)).toBe(false)
  })

  it('an engine scans live by its published capability, else by the known list, whatever the case', () => {
    expect(engineScansLive('mariadb', null)).toBe(true)
    expect(engineScansLive('POSTGRESQL', [{ ...engines[0], supportsFederation: false }])).toBe(false)
    expect(engineScansLive('oracle', engines)).toBe(false)
    expect(engineScansLive(undefined, engines)).toBe(false)
  })
})

describe('the schema browser', () => {
  const tables = browsableTables(['orders', 'customers', 'order_items'], ['customers'])

  it('marks the tables already registered in this repository', () => {
    expect(tables).toEqual([
      { name: 'orders', registered: false },
      { name: 'customers', registered: true },
      { name: 'order_items', registered: false },
    ])
  })

  it('filters by a case-insensitive substring', () => {
    expect(filterTables(tables, 'ORDER').map((t) => t.name)).toEqual(['orders', 'order_items'])
    expect(filterTables(tables, '  ')).toHaveLength(3)
  })

  it('reads the select-all box over the pickable tables shown: none, some, all', () => {
    expect(selectionState(tables, new Set())).toBe('none')
    expect(selectionState(tables, new Set(['orders']))).toBe('some')
    expect(selectionState(tables, new Set(['orders', 'order_items']))).toBe('all')
    // A registered table cannot be picked, so it never keeps the box from reading "all".
    expect(selectionState(filterTables(tables, 'cust'), new Set())).toBe('none')
  })
})

describe('what the sheet says', () => {
  it('states the cost of reading live, naming the source', () => {
    const note = liveCostNote('warehouse')
    expect(note).toContain('Nothing is copied')
    expect(note).toContain('runs against warehouse')
    expect(note).toContain('load')
    expect(note).toContain('unreachable')
  })

  it('suggests an identifier from the file name, without its extension', () => {
    expect(identifierFromFile('acm_papers.csv')).toBe('acm_papers')
    expect(identifierFromFile('venues.parquet')).toBe('venues')
    expect(identifierFromFile('README')).toBe('README')
    expect(identifierFromFile('.hidden')).toBe('.hidden')
  })

  it('sums a batch without calling a partial failure a success', () => {
    expect(outcomeSummary([
      { name: 'a', status: 'started', datasetId: '1' },
      { name: 'b', status: 'failed', message: 'already exists' },
      { name: 'c', status: 'sending' },
    ])).toBe('1 registered, 1 failed, 1 still sending')
    expect(outcomeSummary([{ name: 'a', status: 'started', datasetId: '1' }])).toBe('1 registered')
  })
})
