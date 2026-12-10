import type { DataProduct } from '@/services/types'
import type { ConfirmRequest } from '@/lib/confirm'
import { accessModeOf } from '@/lib/productAccessMode'
import { agentCanRead } from '@/lib/agentSidecar'
import { errorKind } from '@/lib/errors'

/**
 * What the products screen can say about a product's readers without asking anything: the table it
 * is served as, which doors serve it, what a delete breaks, and which schema version its rows mean.
 * One place, so the detail panel's "Connect" block and the delete dialog cannot disagree (A12).
 */

const shortId = (id: string) => id.slice(0, 8)

export function versionLabel(id: string, versionNumberById: Record<string, number>): string {
  const n = versionNumberById[id]
  return n !== undefined ? `v${n}` : shortId(id)
}

/**
 * Provenance (UI-OD12): the version a MATERIALIZED product's rows were built under, beside the
 * version it was defined against when the two differ. A refresh always runs under ACTIVE, so the
 * build version — not the definition-time one — is what the rows mean. Null for VIRTUAL (no build).
 */
export function builtAgainstLabel(p: DataProduct, versionNumberById: Record<string, number>): string | null {
  if (accessModeOf(p) === 'VIRTUAL') return null
  if (!p.snapshotId) return 'not built yet'
  if (!p.builtAgainstVersionId) return 'built before builds recorded their schema version'
  const built = `built against ${versionLabel(p.builtAgainstVersionId, versionNumberById)}`
  return p.builtAgainstVersionId === p.schemaVersionId
    ? built
    : `${built} · defined against ${versionLabel(p.schemaVersionId, versionNumberById)}`
}

/**
 * Where a product came from (W-B10), as /products says it: the saved worksheet and tab it was
 * created from, by their names now — or, when that worksheet was deleted since, that it was (the
 * tab id outlives it on purpose). Null for a product with no recorded origin: created before
 * lineage existed, from an unsaved worksheet, or outside the workbench — and for one whose origin
 * named the worksheet but no tab (an unsaved tab of a saved worksheet) once that worksheet is
 * deleted: with the link nulled and no tab id beside it, nothing records that there was one. The
 * save dialog says so before the choice (`originNote`); keeping a marker would need a column the
 * creation-only lineage (D12) does not have.
 */
export type ProductOrigin =
  | { kind: 'worksheet'; worksheetId: string; title: string; tabId: string | null; tabTitle: string | null }
  | { kind: 'deleted' };

export function productOriginOf(p: DataProduct): ProductOrigin | null {
  if (p.originWorksheetId && p.originWorksheetTitle) {
    return {
      kind: 'worksheet', worksheetId: p.originWorksheetId, title: p.originWorksheetTitle,
      tabId: p.originTabId ?? null, tabTitle: p.originTabTitle ?? null,
    }
  }
  // The server nulls the worksheet id when the worksheet is deleted and keeps the tab id.
  if (!p.originWorksheetId && p.originTabId) return { kind: 'deleted' }
  return null
}

/**
 * The table a product called `name` is served as when no earlier product of its project has that
 * name: the server's own rule (ProductCatalog), mirrored so the save dialog can say it before the
 * save. A clash takes a suffix only the server knows, which the dialog says.
 */
export function baseTableName(name: string): string {
  const cleaned = name.trim().replace(/[^A-Za-z0-9_]/g, '_')
  if (cleaned === '' || /^_+$/.test(cleaned)) return 'product'
  // A leading digit is not a legal bare identifier, and a graph view prefix would shadow the views
  // a virtual product's body reads.
  return /^[0-9]/.test(cleaned) || /^(int|u|src|w)_/.test(cleaned) ? `p_${cleaned}` : cleaned
}

/** A product's served table, as ProductCatalog names it; the plain name only for an older payload. */
export function tableNameOf(p: DataProduct): string {
  return p.tableName ?? p.name
}

/** Whether anything can read it now: a built MATERIALIZED product, or any VIRTUAL one. */
export function readable(p: DataProduct): boolean {
  return accessModeOf(p) === 'VIRTUAL' || !!p.snapshotId
}

/**
 * The client-side half of a connection, the same for every product: what a JDBC tool is pointed
 * at and which driver it loads, and the Iceberg REST catalog a table name resolves against. The
 * shapes are docs-site's jdbc.md and iceberg.md, which is where the links from the Connect block
 * go; the driver version is the avatica-core the server is built with (pinned by a test against
 * aran-application/build.gradle). The artifact named is `avatica`, the self-contained jar: a JDBC
 * tool is handed one file, and the `avatica-core` jar alone does not load (it needs slf4j and the
 * rest of its dependencies beside it).
 */
export interface ConnectionDetails {
  jdbcUrl: string
  jdbcDriverClass: string
  /** The Maven artifact and version a JDBC tool loads the driver class from: one jar, no dependencies. */
  jdbcDriverArtifact: string
  /** The base an Iceberg client appends `/v1/…` to — DuckDB's ENDPOINT, iceberg-core's `uri`. */
  icebergCatalogUri: string
  icebergNamespace: string
}

/**
 * What a connect panel says in place of the project's handle when the server did not send one.
 * A handle guessed from the project's name could name another project's catalog, so none is shown.
 */
export const HANDLE_UNKNOWN = 'not known: the server did not send this project’s handle'

export const JDBC_DRIVER_CLASS ='org.apache.calcite.avatica.remote.Driver'
export const JDBC_DRIVER_ARTIFACT = 'avatica 1.27.0'
/** Where the token goes in the URL. A placeholder, never a secret — this screen has none. */
export const TOKEN_IN_URL_PLACEHOLDER = '<your-token>'

/** @param baseUrl the backend's own origin as an external client reaches it (`suggestBackendUrl`). */
export function connectionDetails(baseUrl: string): ConnectionDetails {
  const base = baseUrl.replace(/\/+$/, '')
  return {
    jdbcUrl: `jdbc:avatica:remote:url=${base}/api/jdbc;serialization=json;authentication=BASIC;`
      + `avatica_user=aran;avatica_password=${TOKEN_IN_URL_PLACEHOLDER}`,
    jdbcDriverClass: JDBC_DRIVER_CLASS,
    jdbcDriverArtifact: JDBC_DRIVER_ARTIFACT,
    icebergCatalogUri: `${base}/api/iceberg`,
    icebergNamespace: 'products',
  }
}

export interface ProductDoors {
  /** The statement a JDBC client runs, or null when the product is not a table yet. */
  jdbc: string | null
  iceberg: { served: true; table: string } | { served: false; reason: string }
}

/**
 * @param projectHandle the product's project handle, its JDBC catalog. With it the statement names
 * the catalog, so it runs for someone who reads several projects; without it (an older server) the
 * statement runs only on a connection whose catalog is set, or for someone who reads one project.
 */
export function productDoors(p: DataProduct, projectHandle?: string): ProductDoors {
  const table = `products.${tableNameOf(p)}`
  const jdbc = readable(p) ? `SELECT * FROM ${projectHandle ? `${projectHandle}.` : ''}${table}` : null
  if (accessModeOf(p) === 'VIRTUAL') {
    return { jdbc, iceberg: { served: false, reason: 'A virtual product has no files for an Iceberg reader — it is recomputed on every read.' } }
  }
  if (!p.snapshotId) {
    return { jdbc, iceberg: { served: false, reason: 'Not built yet — build it to create the snapshot every reader serves.' } }
  }
  // The server's own answer (the catalog's filter); absent only from a payload older than the flag.
  if (p.servedOverIceberg === false) {
    return {
      jdbc,
      iceberg: {
        served: false,
        reason: 'Built before builds recorded their columns, which Iceberg metadata needs — refresh it once and the catalog serves it.',
      },
    }
  }
  return { jdbc, iceberg: { served: true, table } }
}

/**
 * Whether "all rows" can be downloaded, and why not. A VIRTUAL product exports its OQL live; a
 * MATERIALIZED one's rows are its snapshot, fetched over the same gated file route the Iceberg
 * catalog hands engines — so only a product that catalog serves has one to fetch.
 */
export function allRowsDownload(p: DataProduct): { available: true } | { available: false; reason: string } {
  if (accessModeOf(p) === 'VIRTUAL') return { available: true }
  if (!p.snapshotId) return { available: false, reason: 'Not built yet — build it first' }
  if (p.servedOverIceberg === false) {
    return { available: false, reason: 'Built before builds recorded their columns — refresh it once to download every row' }
  }
  return { available: true }
}

const statusOf = (err: unknown): unknown =>
  (typeof err === 'object' && err !== null ? (err as { status?: unknown }).status : undefined)

/**
 * A failed "all rows" download, for the page's error block (`ErrorNotice`): the caught error
 * itself — its kind and correlation id reach the page (Tier D merge review: it was flattened to a
 * string in a bare alert) — with the page's own sentence for the file route's 404, which answers it
 * when the snapshot asked for is no longer the product's current one (a refresh replaced it while
 * the page was open) or the product is not served as a table; "download failed: 404" told the user
 * neither (J6-F4). A licence refusal already carries its sentence (`errorFromResponse`).
 */
export function downloadFailure(err: unknown): unknown {
  if (statusOf(err) !== 404) return err
  const sentence = 'This snapshot is no longer served — reload the list to pick up the current one, or refresh the product to rebuild it.'
  const withMessage = (err as { withMessage?: (message: string) => unknown }).withMessage
  return typeof withMessage === 'function' ? withMessage.call(err, sentence) : new Error(sentence)
}

/**
 * Whether Retry could succeed: an outage, a timeout or a server fault may pass; a refusal will
 * not — never a licence refusal (402), nor a snapshot no longer served (404: the same id again).
 */
export function downloadRetryable(err: unknown): boolean {
  const status = statusOf(err)
  if (typeof status !== 'number') return true
  const kind = errorKind(err)
  return status === 0 ? kind !== 'cancelled' : status >= 500
}

/**
 * Whether opening a product loads its preview at once (J6-F19). A MATERIALIZED preview reads the
 * stored snapshot — cheap and side-effect free. A VIRTUAL one re-runs the product's whole OQL
 * against its sources, possibly production, so it waits for an explicit "run live preview".
 */
export function previewsOnOpen(p: DataProduct): boolean {
  return accessModeOf(p) === 'MATERIALIZED' && !!p.snapshotId
}

/** The testid of the button that opens a product from the list — where focus returns. */
export const openButtonTestId = (name: string) => `product-open-${name}`

/**
 * A product anything can read is deleted only after its name is typed back (J6-F17). Readable is
 * the JDBC rule (`ProductTable.queryable`), whatever the status: a product whose last refresh
 * FAILED still serves its previous snapshot to a dashboard, and deleting it is just as final.
 */
export function deleteNeedsTypedName(p: DataProduct): boolean {
  return readable(p)
}

/**
 * How a cube's star product is deleted, after "Part of cube <name> — ". The server refuses to
 * delete one on its own; with cubes turned off the cube cannot be reached either (its routes do
 * not exist), so pointing at the cube would send the person to a surface that is hidden.
 */
export function cubeMemberDeleteNote(cubesEnabled: boolean): string {
  return cubesEnabled
    ? 'it is deleted with its cube, not on its own.'
    : 'it is deleted with its cube, and cubes are turned off on this installation. '
      + 'Whoever runs Aran must turn them on (ARAN_CUBES_ENABLED) before it can be deleted.'
}

/**
 * The product delete as the one ConfirmDialog asks it (C4 folded A12's DeleteProductDialog into
 * it): which readers stop resolving, each named, and — for a product anything can read — its name
 * typed back, the GitHub/Databricks pattern for an irreversible delete others depend on (J6-F17).
 */
export function productDeleteRequest(p: DataProduct, projectHandle?: string): ConfirmRequest {
  return {
    title: `Delete “${p.name}”?`,
    body: 'This cannot be undone. What stops working:',
    consequences: deleteImpact(p, projectHandle),
    confirmLabel: 'Delete product',
    typeToConfirm: deleteNeedsTypedName(p) ? p.name : undefined,
    testId: 'product-delete-dialog',
  }
}

/**
 * The readers a delete breaks, each named, for the confirmation dialog — only doors that serve it now.
 * Every one of them goes at once: `DataProductService.delete` removes only the registry row, and
 * JDBC, MCP and the Iceberg catalog all resolve products from the registry.
 */
export function deleteImpact(p: DataProduct, projectHandle?: string): string[] {
  if (!readable(p)) {
    return ['Nothing reads it yet — it has never been built.']
  }
  // The statement as the Access tab writes it, so the two never show two forms of one table.
  const doors = productDoors(p, projectHandle)
  const lines = [`JDBC clients: ${doors.jdbc} stops resolving.`]
  if (doors.iceberg.served) lines.push(`Iceberg readers: the table ${doors.iceberg.table} disappears from the catalog.`)
  // A virtual product whose query no longer plans is already hidden from agents; a delete takes nothing there.
  if (agentCanRead(p)) lines.push(`Agents (MCP): "${p.name}" is no longer listed or readable.`)
  if (p.snapshotId) lines.push('Its last snapshot stays in the lake, but nothing will serve it.')
  return lines
}
