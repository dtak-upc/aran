import type { GraphData } from './schemaTree'
import { SOURCE_NS, isIntegratedIri } from './iri'

/**
 * How much of a schema graph the Alignments canvases draw (UI audit J4-F20, §6.2 "capped
 * rendering"). On a 60-property JSON source the user could not find `author_id` among overlapping
 * boxes, and the draft preview drew every source node and xsd hub. Above the cap the graph draws
 * the classes and relationships only — the structure a graph is good at — and says how many
 * properties it left out; the list twin beside it always holds every row, with a search.
 */

/** Above this many nodes a graph stops drawing datatype properties by default. */
export const GRAPH_NODE_CAP = 40

export interface CappedGraph {
  graph: GraphData
  /** Nodes left out of the drawing — 0 when everything is drawn. */
  hidden: number
}

function keepNodes(graph: GraphData, keep: (n: GraphData['nodes'][number]) => boolean): CappedGraph {
  const nodes = graph.nodes.filter(keep)
  if (nodes.length === graph.nodes.length) return { graph, hidden: 0 }
  const ids = new Set(nodes.map((n) => n.id))
  return {
    graph: { ...graph, nodes, edges: graph.edges.filter((e) => ids.has(e.source) && ids.has(e.target)) },
    hidden: graph.nodes.length - nodes.length,
  }
}

/** The graph as drawn: whole at or under the cap (or when asked), else classes and relationships. */
export function capGraph(graph: GraphData, showAll: boolean, cap: number = GRAPH_NODE_CAP): CappedGraph {
  if (showAll || graph.nodes.length <= cap) return { graph, hidden: 0 }
  return keepNodes(graph, (n) => n.type === 'class' || n.type === 'integrated' || n.type === 'object')
}

/**
 * A draft's integrated schema without the source classes, source properties and xsd hubs a
 * compiled graph also carries — what the draft preview draws by default (J4-F20). A node is
 * integrated when the server minted it (`INTEGRATION_NS`) or the scenario types it `integrated`.
 */
export function integratedOnly(graph: GraphData): CappedGraph {
  return keepNodes(graph, (n) => n.type === 'integrated'
    || (isIntegratedIri(n.iri) && !n.iri.startsWith(SOURCE_NS) && n.type !== 'xsd'))
}
