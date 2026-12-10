import { describe, expect, it } from 'vitest'
import { filterSchemaRows, schemaNodeSublabel, schemaRowName, schemaTree, type GraphData } from './schemaTree'

/**
 * The list twin of a schema graph (J4-F3): every node a keyboard user must be able to pick, in the
 * order a person reads a schema — a class, then its properties — with the nested JSON keys that
 * share a label told apart by their path (F18), and no xsd type offered as an element (J4-F6).
 */

const S = 'http://www.essi.upc.edu/DTIM/NextiaDI/source/d1/dblp'
const XSD = 'http://www.w3.org/2001/XMLSchema#string'

/** As SourceGraphSerializer builds it: property —domain→ class, property —range→ xsd. */
const served: GraphData = {
  datasetId: 'd1',
  nodes: [
    { id: S, iri: S, label: 'dblp', type: 'class' },
    { id: `${S}/title`, iri: `${S}/title`, label: 'title', type: 'datatype' },
    { id: `${S}/conference.title`, iri: `${S}/conference.title`, label: 'title', type: 'datatype' },
    { id: `${S}/year`, iri: `${S}/year`, label: 'year', type: 'datatype' },
    { id: XSD, iri: XSD, label: 'xsd:string', type: 'xsd' },
  ],
  edges: [
    { source: `${S}/title`, target: S, label: 'domain' },
    { source: `${S}/title`, target: XSD, label: 'range' },
    { source: `${S}/conference.title`, target: S, label: 'domain' },
    { source: `${S}/conference.title`, target: XSD, label: 'range' },
    { source: `${S}/year`, target: S, label: 'domain' },
  ],
}

describe('schemaTree', () => {
  it('lists each class, then its properties, and never an xsd type', () => {
    const rows = schemaTree(served)
    expect(rows.map((r) => [r.kind, r.node.label, r.depth])).toEqual([
      ['class', 'dblp', 0],
      ['property', 'title', 1],
      ['property', 'title', 1],
      ['property', 'year', 1],
    ])
    expect(rows.some((r) => r.node.type === 'xsd')).toBe(false)
  })

  it('tells two same-named properties apart by their path (F18)', () => {
    const titles = schemaTree(served).filter((r) => r.node.label === 'title')
    expect(titles.map((r) => r.path)).toEqual(['title', 'conference.title'])
    expect(titles.every((r) => r.ambiguous)).toBe(true)
    expect(schemaRowName(titles[1])).toBe('property title (conference.title), xsd:string')
    expect(schemaTree(served).find((r) => r.node.label === 'year')?.ambiguous).toBe(false)
  })

  it('reads the demo scenario\'s class —hasProperty→ property edges the same way', () => {
    const demo: GraphData = {
      datasetId: 'd2',
      nodes: [
        { id: 'C', iri: 'http://x/C', label: 'Paper', type: 'class' },
        { id: 'p', iri: 'http://x/C/doi', label: 'doi', type: 'datatype' },
      ],
      edges: [{ source: 'C', target: 'p', label: 'hasProperty' }],
    }
    expect(schemaTree(demo).map((r) => [r.node.label, r.parentId])).toEqual([['Paper', null], ['doi', 'C']])
  })

  it('keeps a property with no class as a top-level row rather than dropping it', () => {
    const g: GraphData = { datasetId: 'x', nodes: [{ id: 'p', iri: 'http://x/p', label: 'p', type: 'datatype' }], edges: [] }
    expect(schemaTree(g)).toEqual([expect.objectContaining({ kind: 'property', depth: 0, parentId: null })])
  })
})

describe('filterSchemaRows', () => {
  const rows = schemaTree(served)

  it('keeps a matching property with the class it sits under', () => {
    expect(filterSchemaRows(rows, 'YEAR').map((r) => r.node.label)).toEqual(['dblp', 'year'])
  })

  it('matches on the path too, so a nested key is findable', () => {
    expect(filterSchemaRows(rows, 'conference').map((r) => r.path)).toEqual(['dblp', 'conference.title'])
  })

  it('a matching class keeps all of its properties; an empty query keeps everything', () => {
    expect(filterSchemaRows(rows, 'dblp')).toHaveLength(4)
    expect(filterSchemaRows(rows, '  ')).toHaveLength(4)
  })
})

describe('schemaNodeSublabel', () => {
  const C = 'http://www.essi.upc.edu/DTIM/NextiaDI/source/d1/dblp.conference'
  const twoClasses: GraphData = {
    ...served,
    nodes: [...served.nodes, { id: C, iri: C, label: 'dblp.conference', type: 'class' },
      { id: `${C}/title`, iri: `${C}/title`, label: 'title', type: 'datatype' }],
    edges: [...served.edges, { source: `${C}/title`, target: C, label: 'domain' }],
  }
  const node = (graph: GraphData, id: string) => graph.nodes.find((n) => n.id === id)!

  it('names the class of a property when the dataset has more than one class', () => {
    const sub = schemaNodeSublabel(schemaTree(twoClasses), 'dblp.json')
    expect(sub(node(twoClasses, `${C}/title`))).toBe('dblp.conference')
    expect(sub(node(twoClasses, `${S}/title`))).toBe('dblp')
    expect(sub(node(twoClasses, C))).toBe('dblp.json')
  })

  it('names the dataset when it has one class', () => {
    expect(schemaNodeSublabel(schemaTree(served), 'dblp.json')(node(served, `${S}/title`))).toBe('dblp.json')
  })
})
