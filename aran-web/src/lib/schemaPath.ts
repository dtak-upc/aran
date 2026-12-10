import type { CatalogJoinProperty, QueryCatalog } from '../services/types'
import { oqlName } from './oqlFindings'

/**
 * The schema map's path tool (audit §4.3 S7): pick class A, then class B, and get the shortest
 * chain of join properties between them, written as OQL's FROM path — `A -[p]-> X -[q]-> B`.
 *
 * A LINEAR chain only: each hop leaves the class the previous hop reached, never an earlier one
 * (a star). Either direction of a join property is a hop — the planner binds a hop's key against
 * the class already in the path, whichever side of the property it is on (W-B8) — but a
 * self-join never is, and no class appears twice (OQL refuses both, `OqlLowerer`). There is no
 * OQL parser here (D6): this writes text from the catalog, and every shape it writes is in the
 * cross-language corpus the query engine's parser reads (`lib/oqlCorpus.ts`).
 */

export interface PathHop {
  property: string
  /** The class already in the path. */
  from: string
  /** The class this hop adds. */
  to: string
}

/** Breadth-first over join properties, so the first chain found is a shortest one. */
export function shortestPath(catalog: QueryCatalog | null, from: string, to: string): PathHop[] | null {
  if (!catalog || from === to) return null
  const names = new Set(catalog.classes.map((c) => c.name))
  if (!names.has(from) || !names.has(to)) return null
  const edges = catalog.joinProperties.filter((j) => j.leftClass !== j.rightClass)
  const prev = new Map<string, { hop: PathHop }>()
  const seen = new Set([from])
  let frontier = [from]
  while (frontier.length > 0 && !seen.has(to)) {
    const next: string[] = []
    for (const at of frontier) {
      for (const j of edgesFrom(edges, at)) {
        const other = j.leftClass === at ? j.rightClass : j.leftClass
        if (seen.has(other)) continue
        seen.add(other)
        prev.set(other, { hop: { property: j.name, from: at, to: other } })
        next.push(other)
      }
    }
    frontier = next
  }
  if (!seen.has(to)) return null
  const path: PathHop[] = []
  for (let at = to; at !== from;) {
    const step = prev.get(at)!
    path.unshift(step.hop)
    at = step.hop.from
  }
  return path
}

/** Deterministic: join properties in name order, so the same pick always writes the same path. */
function edgesFrom(edges: CatalogJoinProperty[], cls: string): CatalogJoinProperty[] {
  return edges.filter((j) => j.leftClass === cls || j.rightClass === cls).sort((a, b) => a.name.localeCompare(b.name))
}

/** `A -[p]-> X -[q]-> B` — the FROM path, names written bare or quoted as OQL needs. */
export function pathText(path: PathHop[]): string {
  if (path.length === 0) return ''
  return [oqlName(path[0].from), ...path.map((h) => `-[${oqlName(h.property)}]-> ${oqlName(h.to)}`)].join(' ')
}

/** A whole statement over the path, for a new tab: every column of the first class. */
export function pathStatement(path: PathHop[]): string {
  if (path.length === 0) return ''
  return `SELECT ${oqlName(path[0].from)}.*\nFROM ${pathText(path)}`
}
