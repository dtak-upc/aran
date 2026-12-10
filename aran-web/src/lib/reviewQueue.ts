import type { MappingKind, ModelMapping } from '@/services/types'
import { iriFragment, localName, SOURCE_NS } from './iri'
import { joinRelationshipOf, joinMultiplicity, overlapSummary, type JoinEvidence } from './joinDiscovery'

/**
 * The review stage's rows (UI audit J3-F15, J4-F26, J3-P7): every SUGGESTED mapping in the model —
 * property suggestions from "Suggest property alignments" and join candidates a discovery run kept —
 * each read for the evidence a reviewer decides on. A wide pair used to queue 150 rows of
 * "title / title / 35 %" with no dataset names, accepted one at a time; now each row says
 * `dataset.column` on both sides, its kind, the name it would be queried as, its scores per method,
 * and the trust tier a join enters at, and the list sorts, filters and pages.
 */

export type ReviewOrigin = 'suggestion' | 'discovery'

export interface ReviewSide {
  /** The dataset's name, or its id's first characters when the page has not read it. */
  dataset: string
  datasetId: string | null
  column: string
  iri: string
}

export interface ReviewScore {
  /** What the number measures, as the reviewer reads it. */
  label: string
  value: number
}

export interface ReviewRow {
  mapping: ModelMapping
  kind: MappingKind
  origin: ReviewOrigin
  left: ReviewSide
  right: ReviewSide
  /** The label it would be accepted under (a join's name). */
  label: string
  /** The OQL name accepting it would mint: a property's name, or a join's `-[relationship]->`. */
  queriedAs: string
  /** The headline score, 0..1, or null when the row carries none. */
  score: number | null
  /** Each method's own score, so a 35 % overall can be read against what produced it. */
  scores: ReviewScore[]
  /** Facts that can refute a join's score — overlap, multiplicity — in words. */
  facts: string[]
  /** What the score's scale is, where a bare number misleads; null otherwise. */
  scoreNote: string | null
}

const SHAPE_WORDS: Record<string, string> = {
  'n..1': 'many to one', '1..n': 'one to many', '1..1': 'one to one', 'n..m': 'many to many',
}

/** The dataset id an IRI is minted under, or null for an IRI outside the source namespace. */
export function datasetIdOf(iri: string): string | null {
  if (!iri.startsWith(SOURCE_NS)) return null
  const rest = iri.slice(SOURCE_NS.length)
  const slash = rest.indexOf('/')
  return slash > 0 ? rest.slice(0, slash) : null
}

function side(iri: string, column: unknown, datasetName: (id: string) => string): ReviewSide {
  const datasetId = datasetIdOf(iri)
  return {
    dataset: datasetId ? datasetName(datasetId) : 'unknown source',
    datasetId,
    column: typeof column === 'string' && column !== '' ? column : localName(iri),
    iri,
  }
}

const pct = (v: number) => `${Math.round(v * 100)} %`
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

export function reviewRow(m: ModelMapping, datasetName: (id: string) => string): ReviewRow {
  const ev = (m.evidence ?? {}) as Record<string, unknown>
  const origin: ReviewOrigin = m.kind === 'join' ? 'discovery' : 'suggestion'
  const label = m.kind === 'join' ? joinRelationshipOf(m.label ?? '').name : (m.label ?? '')
  const scores: ReviewScore[] = []
  const facts: string[] = []
  if (origin === 'suggestion') {
    const name = num(ev.linguisticScore)
    const values = num(ev.valueScore)
    if (name !== null) scores.push({ label: 'name similarity', value: name })
    if (values !== null) scores.push({ label: 'value similarity', value: values })
  } else {
    const method = ev.method === 'ml' ? 'learned (ML) join score' : 'exact join score'
    const s = num(ev.score)
    if (s !== null) scores.push({ label: method, value: s })
    const candidate = { iriA: m.sourceIri, iriB: m.targetIri, label, score: s ?? 0,
      columnA: typeof ev.columnA === 'string' ? ev.columnA : undefined,
      columnB: typeof ev.columnB === 'string' ? ev.columnB : undefined,
      evidence: (ev.evidence ?? undefined) as JoinEvidence | undefined }
    const overlap = overlapSummary(candidate)
    if (overlap) facts.push(overlap)
    const shape = joinMultiplicity(candidate.evidence)
    if (shape) facts.push(`${SHAPE_WORDS[shape]} at profiling time`)
    facts.push('enters as a hypothesis, not a uniqueness guarantee')
  }
  return {
    mapping: m,
    kind: m.kind,
    origin,
    left: side(m.sourceIri, ev.columnA, datasetName),
    right: side(m.targetIri, ev.columnB, datasetName),
    label,
    queriedAs: m.kind === 'join' ? `-[${joinRelationshipOf(m.label ?? '').relationship}]->` : iriFragment(label.trim()),
    score: num(ev.score),
    scores,
    facts,
    // The exact method weighs shared values by how alike the columns' sizes are, so a correct
    // foreign key scores about 49 %: without the scale it reads as a coin flip.
    scoreNote: origin === 'discovery' && ev.method !== 'ml'
      ? 'An exact join score tops out near 50 % at the default strictness, never near 100 %.'
      : null,
  }
}

export type ReviewSort = 'score' | 'name' | 'newest'
export type ReviewKindFilter = 'all' | 'join' | 'property'

export interface ReviewQuery {
  text: string
  kind: ReviewKindFilter
  sort: ReviewSort
}

/** The rows a query keeps, in the order it asks for. Ties keep the model's order. */
export function queryReviewRows(rows: readonly ReviewRow[], q: ReviewQuery): ReviewRow[] {
  const text = q.text.trim().toLowerCase()
  const kept = rows.filter((r) => {
    if (q.kind === 'join' && r.kind !== 'join') return false
    if (q.kind === 'property' && r.kind === 'join') return false
    if (!text) return true
    return [r.left.dataset, r.left.column, r.right.dataset, r.right.column, r.label]
      .some((s) => s.toLowerCase().includes(text))
  })
  const indexed = kept.map((r, i) => ({ r, i }))
  indexed.sort((a, b) => {
    if (q.sort === 'score') return ((b.r.score ?? -1) - (a.r.score ?? -1)) || a.i - b.i
    if (q.sort === 'name') return `${a.r.left.column}↔${a.r.right.column}`.localeCompare(`${b.r.left.column}↔${b.r.right.column}`) || a.i - b.i
    return b.r.mapping.createdAt.localeCompare(a.r.mapping.createdAt) || a.i - b.i
  })
  return indexed.map(({ r }) => r)
}

/** How many rows the queue draws before "Show more" — §6.2's capped rendering. */
export const REVIEW_PAGE_SIZE = 50

/** A score as the queue shows it: a percentage, or a dash for none. */
export function scoreText(value: number | null): string {
  return value === null ? '—' : pct(value)
}
