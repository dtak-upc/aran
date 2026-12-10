/**
 * Links from the app into the user documentation (docs-site/, a Docusaurus site whose docs live
 * under `/docs/`). The SPA had none: a screen that named a door — JDBC, Iceberg — left the reader
 * to find the page that says how to open it (J6-F4).
 *
 * The base is the published site. A deployment that mirrors the docs elsewhere (an air-gapped
 * install, a fork) sets `VITE_DOCS_URL` at build time.
 */

const PUBLISHED_DOCS = 'https://dtak-upc.github.io/aran'

const configured: unknown = import.meta.env.VITE_DOCS_URL

export const DOCS_BASE_URL: string = (
  typeof configured === 'string' && configured.trim() !== '' ? configured.trim() : PUBLISHED_DOCS
).replace(/\/+$/, '')

/** A page of the docs site, as its path under `docs-site/docs/` without the `.md`. */
export type DocsPage =
  | 'tools/jdbc'
  | 'tools/iceberg'
  | 'tools/mcp'
  | 'oql/cheat-sheet'
  | 'oql/workbench'
  | 'run/standalone'
  | 'run/troubleshooting'
  | 'run/license-configuration'
  | 'reference/configuration-reference'

export const DOCS_PAGES: readonly DocsPage[] = [
  'tools/jdbc',
  'tools/iceberg',
  'tools/mcp',
  'oql/cheat-sheet',
  'oql/workbench',
  'run/standalone',
  'run/troubleshooting',
  'run/license-configuration',
  'reference/configuration-reference',
]

/**
 * The configuration reference's sections a screen links into, by the anchor Docusaurus gives each
 * heading ("Shape as cube" → `shape-as-cube`); `docsLinks.test` fails when a heading is renamed.
 */
export const CONFIGURATION_SECTIONS = {
  storageAndCaching: 'storage-and-caching',
  licensing: 'licensing',
  singerTaps: 'singer-taps',
  shapeAsCube: 'shape-as-cube',
} as const

/** @param section a heading's anchor on that page (Docusaurus slugs it: "Shape as cube" → `shape-as-cube`) */
export function docsUrl(page: DocsPage, base: string = DOCS_BASE_URL, section?: string): string {
  return `${base}/docs/${page}${section ? `#${section}` : ''}`
}
