import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { DataProduct, DataProductStatus, ProductAccessMode } from '@/services/types'
import { AGENT_DEFAULT_ROWS, AGENT_MAX_ROWS, agentCanRead } from './agentSidecar'

const sidecar = (file: string) => readFileSync(join(process.cwd(), '..', 'aran-mcp', 'aran_mcp', file), 'utf8')

const pyInt = (source: string, name: string) => {
  const m = new RegExp(`^${name} = (\\d+)$`, 'm').exec(source)
  return m ? Number(m[1]) : null
}

/** The statements of a top-level Python function, docstring dropped, one per line, unindented. */
const pyBody = (source: string, name: string) => {
  const m = new RegExp(`^def ${name}\\(.*\\).*:\\n((?:(?: {4}.*)?\\n)+)`, 'm').exec(source)
  if (!m) return null
  return m[1]
    .replace(/^ {4}"""[\s\S]*?"""\n/, '')
    .split('\n')
    .map((line) => line.replace(/^ {4}/, '').trimEnd())
    .filter((line) => line !== '')
}

/**
 * The sidecar's rule, as its source states it today. Pinned as text so that a change to the
 * Python alone fails here; `pinnedRule` is the same rule in TypeScript, so a change to
 * `agentCanRead` alone fails the table below.
 */
const PINNED_IS_READABLE = [
  'if raw.get("snapshotId"):',
  '    return True',
  'return str(raw.get("accessMode")) == "VIRTUAL" and str(raw.get("status")) == "READY"',
]
const pinnedRule = (snapshotId: string | null, accessMode: ProductAccessMode | undefined, status: DataProductStatus) =>
  !!snapshotId || (accessMode === 'VIRTUAL' && status === 'READY')

const STATUSES: DataProductStatus[] = ['DRAFT', 'MATERIALIZING', 'READY', 'STALE', 'FAILED']
const MODES: (ProductAccessMode | undefined)[] = [undefined, 'MATERIALIZED', 'VIRTUAL']

function product(snapshotId: string | null, accessMode: ProductAccessMode | undefined, status: DataProductStatus): DataProduct {
  return {
    id: 'p', projectId: 'pr', name: 'p', description: null, oql: 'SELECT a FROM A', schemaVersionId: 'sv',
    accessMode, status, snapshotId, rowCount: null, materializedAt: null, lastError: null, createdBy: null,
    createdAt: '2026-08-01T09:00:00Z',
  }
}

describe('the sidecar facts the UI states, against aran_mcp itself', () => {
  it('_products.py is_readable is the rule this file pins', () => {
    expect(pyBody(sidecar('_products.py'), 'is_readable')).toEqual(PINNED_IS_READABLE)
  })

  it('agentCanRead answers as the pinned rule for every status, access mode and snapshot', () => {
    for (const snapshotId of [null, 'snap-1']) {
      for (const mode of MODES) {
        for (const status of STATUSES) {
          expect(agentCanRead(product(snapshotId, mode, status)), `${snapshotId} ${mode} ${status}`)
            .toBe(pinnedRule(snapshotId, mode, status))
        }
      }
    }
  })

  it('the row cap and default match _server.py MAX_LIMIT / DEFAULT_LIMIT', () => {
    const server = sidecar('_server.py')
    expect(pyInt(server, 'MAX_LIMIT')).toBe(AGENT_MAX_ROWS)
    expect(pyInt(server, 'DEFAULT_LIMIT')).toBe(AGENT_DEFAULT_ROWS)
  })
})
