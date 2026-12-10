import type { GraphEdge, GraphNode } from '@/services/types'
import { CLASS_TYPES, PROPERTY_TYPES } from './alignmentKinds'
import { localName } from './iri'

/**
 * The list twin of a source schema graph (UI audit J4-F3, J4-P2): the same nodes the Alignments
 * graph draws, as rows a keyboard and a screen reader can reach — each class, then the properties
 * it owns. Graph and list are two views of one model; choosing a row selects the same node the
 * graph selects (dbt's lineage list beside its DAG, Unity Catalog's column list beside its ERD).
 *
 * A property's class is read from the edges the server sends: `SourceGraphSerializer` draws
 * `property —domain→ class`; the demo scenario draws `class —hasProperty→ property`. Both mean
 * "this property belongs to that class", so both are read. An xsd datatype node is never a row:
 * it is a type, not an element that can be aligned (J4-F6).
 */

/** A dataset's schema graph, as the Alignments canvases and their list twins hold it. */
export interface GraphData {
  datasetId: string
  nodes: GraphNode[]
  edges: GraphEdge[]
}

export type SchemaRowKind = 'class' | 'property' | 'relationship'

export interface SchemaRow {
  node: GraphNode
  kind: SchemaRowKind
  /** 0 for a class (or a property with no class), 1 for a property under its class. */
  depth: 0 | 1
  /** The class row this property sits under, by node id — null for a class or an orphan. */
  parentId: string | null
  /** The property's name relative to its class — `conference.title` for a nested JSON key. */
  path: string
  /** What the property holds: an `xsd:` type, or the class an object property points at. */
  range: string | null
  /** Another property row has the same label — the path is what tells them apart (F18). */
  ambiguous: boolean
}

/** A property's name relative to its class IRI; its local name when the IRI is not under it. */
function relativePath(propertyIri: string, classIri: string | null): string {
  if (classIri && propertyIri.startsWith(`${classIri}/`)) return propertyIri.slice(classIri.length + 1)
  return localName(propertyIri)
}

export function schemaTree(graph: GraphData | null): SchemaRow[] {
  if (!graph) return []
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))
  const isClass = (id: string) => CLASS_TYPES.has(byId.get(id)?.type ?? '')
  const isProperty = (id: string) => PROPERTY_TYPES.has(byId.get(id)?.type ?? '')

  const classOf = new Map<string, string>()
  const rangeOf = new Map<string, string>()
  for (const e of graph.edges) {
    if (e.label === 'range' && isProperty(e.source)) {
      const target = byId.get(e.target)
      if (target) rangeOf.set(e.source, target.label ?? localName(target.iri))
      continue
    }
    if (isProperty(e.source) && isClass(e.target) && e.label === 'domain') {
      if (!classOf.has(e.source)) classOf.set(e.source, e.target)
    } else if (isClass(e.source) && isProperty(e.target) && e.label !== 'range' && e.label !== 'domain') {
      if (!classOf.has(e.target)) classOf.set(e.target, e.source)
    }
  }

  const propertyRow = (n: GraphNode, parent: GraphNode | null): SchemaRow => ({
    node: n,
    kind: n.type === 'object' ? 'relationship' : 'property',
    depth: parent ? 1 : 0,
    parentId: parent?.id ?? null,
    path: relativePath(n.iri, parent?.iri ?? null),
    range: rangeOf.get(n.id) ?? null,
    ambiguous: false,
  })

  const rows: SchemaRow[] = []
  const placed = new Set<string>()
  for (const cls of graph.nodes) {
    if (!CLASS_TYPES.has(cls.type)) continue
    rows.push({ node: cls, kind: 'class', depth: 0, parentId: null, path: cls.label ?? localName(cls.iri), range: null, ambiguous: false })
    for (const n of graph.nodes) {
      if (PROPERTY_TYPES.has(n.type) && classOf.get(n.id) === cls.id) {
        rows.push(propertyRow(n, cls))
        placed.add(n.id)
      }
    }
  }
  for (const n of graph.nodes) {
    if (PROPERTY_TYPES.has(n.type) && !placed.has(n.id)) rows.push(propertyRow(n, null))
  }

  const labelCount = new Map<string, number>()
  for (const r of rows) {
    if (r.kind === 'class') continue
    const label = r.node.label ?? r.node.id
    labelCount.set(label, (labelCount.get(label) ?? 0) + 1)
  }
  return rows.map((r) => (r.kind !== 'class' && (labelCount.get(r.node.label ?? r.node.id) ?? 0) > 1
    ? { ...r, ambiguous: true }
    : r))
}

/**
 * The rows matching `query` (case-insensitive, on the label and the path), each with the class
 * row it sits under so a match is never shown out of context. An empty query keeps every row.
 */
export function filterSchemaRows(rows: readonly SchemaRow[], query: string): SchemaRow[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...rows]
  const matches = (r: SchemaRow) =>
    (r.node.label ?? r.node.id).toLowerCase().includes(q) || r.path.toLowerCase().includes(q)
  const keepClass = new Set<string>()
  for (const r of rows) {
    if (r.kind !== 'class' && r.parentId && matches(r)) keepClass.add(r.parentId)
  }
  const matchedClass = new Set(rows.filter((r) => r.kind === 'class' && matches(r)).map((r) => r.node.id))
  return rows.filter((r) => {
    if (r.kind === 'class') return matchedClass.has(r.node.id) || keepClass.has(r.node.id)
    return matches(r) || (r.parentId !== null && matchedClass.has(r.parentId))
  })
}

/** The words a row says to assistive tech: its kind, name, path when ambiguous, and type. */
export function schemaRowName(r: SchemaRow): string {
  const name = r.node.label ?? r.node.id
  if (r.kind === 'class') return `class ${name}`
  const shown = r.ambiguous ? `${name} (${r.path})` : name
  const kind = r.kind === 'relationship' ? 'relationship' : 'property'
  return r.range ? `${kind} ${shown}, ${r.range}` : `${kind} ${shown}`
}

/**
 * The second line a graph node carries: the dataset it came from, or, for a property of a dataset
 * with more than one class, its class. Two JSON classes can both hold a `title`, and the dataset
 * name alone drew them as one node twice, so the wrong one got aligned.
 */
export function schemaNodeSublabel(rows: readonly SchemaRow[], datasetName: string): (node: GraphNode) => string | null {
  const classes = new Map(rows.filter((r) => r.kind === 'class').map((r) => [r.node.id, r.node]))
  const parentOf = new Map(rows.filter((r) => r.parentId).map((r) => [r.node.id, r.parentId as string]))
  return (node) => {
    const parent = classes.size > 1 ? classes.get(parentOf.get(node.id) ?? '') : undefined
    return parent ? parent.label ?? localName(parent.iri) : datasetName || null
  }
}
