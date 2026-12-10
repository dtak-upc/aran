import type { DataProduct } from '@/services/types'
import { accessModeOf, productFailureCopy } from '@/lib/productAccessMode'

/**
 * What the MCP sidecar (`aran-mcp/`) does with a data product, mirrored for the screens that tell
 * a user about it — the agents panel and the delete dialog. The sidecar is Python, so these are
 * copies; agentSidecar.test.ts reads them out of aran_mcp and fails when either side moves.
 */

/**
 * aran_mcp/_products.py `is_readable` — whether the sidecar offers a product to an agent. It is
 * the server's own rule: a product with a snapshot is served whatever its last refresh did, so a
 * refresh that is running or failed does not hide the previous build; a virtual product has no
 * snapshot and is offered only while READY, since a read of one whose query no longer plans fails.
 */
export function agentCanRead(p: DataProduct): boolean {
  if (p.snapshotId) return true
  return accessModeOf(p) === 'VIRTUAL' && p.status === 'READY'
}

/**
 * Why an agent cannot read a product, or null when it can. The list's disabled button and the
 * agents dialog say the same sentence, so neither tells a person to build a product that has no
 * build: a virtual product fails only when a promote leaves its query unresolved.
 */
export function agentUnreadableReason(p: DataProduct): string | null {
  if (agentCanRead(p)) return null
  if (p.status === 'FAILED' && accessModeOf(p) === 'VIRTUAL') {
    return 'Its query no longer resolves against the active schema, so the sidecar does not offer ' +
      `it and an agent cannot read it. ${productFailureCopy(p).waysOut}`
  }
  if (p.status === 'FAILED') {
    return 'Its first build failed, so an agent has nothing to read yet. Build it again from its ' +
      'page once the cause is fixed.'
  }
  if (p.status === 'MATERIALIZING') return 'Its first build is running; an agent can read it once it is READY.'
  return 'This product has no snapshot yet, so an agent cannot read it. Build it first: an agent ' +
    'reads only built products.'
}

/** aran_mcp/_server.py `MAX_LIMIT` — the most rows one `read_product` call returns. */
export const AGENT_MAX_ROWS = 500

/** aran_mcp/_server.py `DEFAULT_LIMIT` — the rows a `read_product` call returns unless it asks. */
export const AGENT_DEFAULT_ROWS = 20
