import { describe, expect, it } from 'vitest'
import { capGraph, GRAPH_NODE_CAP, integratedOnly } from './graphCap'
import { INTEGRATION_NS, SOURCE_NS } from './iri'
import type { GraphData } from './schemaTree'

/** J4-F20: a wide source draws its structure, not sixty overlapping boxes; the list keeps them all. */

function wide(n: number): GraphData {
  const cls = { id: 'C', iri: `${SOURCE_NS}d/C`, label: 'C', type: 'class' }
  const props = Array.from({ length: n }, (_, i) => ({ id: `p${i}`, iri: `${SOURCE_NS}d/C/p${i}`, label: `p${i}`, type: 'datatype' }))
  return {
    datasetId: 'd',
    nodes: [cls, { id: 'r', iri: `${SOURCE_NS}d/C/r`, label: 'r', type: 'object' }, ...props],
    edges: props.map((p) => ({ source: p.id, target: 'C', label: 'domain' })),
  }
}

describe('capGraph', () => {
  it('draws a graph at or under the cap whole', () => {
    const g = wide(GRAPH_NODE_CAP - 2)
    expect(capGraph(g, false)).toEqual({ graph: g, hidden: 0 })
  })

  it('above the cap draws classes and relationships, and counts what it left out', () => {
    const { graph, hidden } = capGraph(wide(60), false)
    expect(graph.nodes.map((n) => n.type)).toEqual(['class', 'object'])
    expect(graph.edges).toEqual([])
    expect(hidden).toBe(60)
  })

  it('draws everything when asked', () => {
    expect(capGraph(wide(60), true).hidden).toBe(0)
  })
})

describe('integratedOnly', () => {
  it('keeps the integrated classes and properties and drops the sources and xsd hubs', () => {
    const g: GraphData = {
      datasetId: 'v',
      nodes: [
        { id: 'I', iri: `${INTEGRATION_NS}IPaper`, label: 'IPaper', type: 'class' },
        { id: 't', iri: `${INTEGRATION_NS}title`, label: 'title', type: 'datatype' },
        { id: 'S', iri: `${SOURCE_NS}d/acm`, label: 'acm', type: 'class' },
        { id: 'x', iri: 'http://www.w3.org/2001/XMLSchema#string', label: 'xsd:string', type: 'xsd' },
      ],
      edges: [
        { source: 't', target: 'I', label: 'domain' },
        { source: 'S', target: 'I', label: 'subClassOf' },
        { source: 't', target: 'x', label: 'range' },
      ],
    }
    const { graph, hidden } = integratedOnly(g)
    expect(graph.nodes.map((n) => n.label)).toEqual(['IPaper', 'title'])
    expect(graph.edges).toEqual([{ source: 't', target: 'I', label: 'domain' }])
    expect(hidden).toBe(2)
  })
})
