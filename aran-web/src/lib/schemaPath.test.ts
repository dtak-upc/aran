import { describe, expect, it } from 'vitest'
import type { QueryCatalog } from '../services/types'
import { pathStatement, pathText, shortestPath } from './schemaPath'

function catalog(classes: string[], joins: Array<[string, string, string]>): QueryCatalog {
  return {
    empty: false, schemaVersionId: 'v1', versionNumber: 1,
    classes: classes.map((name) => ({ iri: `urn:${name}`, name, intView: `int_${name}`, rowCount: 0, enforcedConstraintCount: 0, sources: [] })),
    joinProperties: joins.map(([name, left, right]) => ({ iri: `urn:${name}`, name, leftClass: left, rightClass: right, leftCol: 'l', rightCol: 'r' })),
    objectProperties: [],
  }
}

const B3 = catalog(['Int_acm', 'Int_researchers', 'Int_affiliations', 'Lonely'], [
  ['hasAuthor', 'Int_acm', 'Int_researchers'],
  ['hasAffiliation', 'Int_researchers', 'Int_affiliations'],
  ['cites', 'Int_acm', 'Int_acm'],
])

describe('the path tool (audit §4.3 S7) — linear chains over join properties', () => {
  it('finds the two-hop chain and writes it as the FROM path OQL reads', () => {
    const path = shortestPath(B3, 'Int_acm', 'Int_affiliations')!
    expect(pathText(path)).toBe('Int_acm -[hasAuthor]-> Int_researchers -[hasAffiliation]-> Int_affiliations')
    expect(pathStatement(path)).toBe('SELECT Int_acm.*\nFROM Int_acm -[hasAuthor]-> Int_researchers -[hasAffiliation]-> Int_affiliations')
  })

  it('walks a join property against its declared direction — the planner binds either side (W-B8)', () => {
    const path = shortestPath(B3, 'Int_affiliations', 'Int_acm')!
    expect(pathText(path)).toBe('Int_affiliations -[hasAffiliation]-> Int_researchers -[hasAuthor]-> Int_acm')
  })

  it('never uses a self-join, never visits a class twice, and says "no path" rather than inventing one', () => {
    expect(shortestPath(B3, 'Int_acm', 'Lonely')).toBeNull()
    expect(shortestPath(B3, 'Int_acm', 'Int_acm')).toBeNull()
    expect(shortestPath(B3, 'Int_acm', 'Missing')).toBeNull()
    const path = shortestPath(B3, 'Int_acm', 'Int_researchers')!
    expect(path).toEqual([{ property: 'hasAuthor', from: 'Int_acm', to: 'Int_researchers' }])
  })

  it('quotes names OQL cannot write bare — spaced, and keyword-spelled like ORDER', () => {
    const odd = catalog(['my class', 'Order'], [['placed by', 'Order', 'my class']])
    expect(pathText(shortestPath(odd, 'Order', 'my class')!)).toBe('"Order" -["placed by"]-> "my class"')
  })

  it('is deterministic: of two equally short chains it always picks the same one', () => {
    const two = catalog(['A', 'B', 'C', 'D'], [['z', 'A', 'B'], ['a', 'A', 'C'], ['y', 'B', 'D'], ['b', 'C', 'D']])
    expect(pathText(shortestPath(two, 'A', 'D')!)).toBe('A -[a]-> C -[b]-> D')
  })
})
