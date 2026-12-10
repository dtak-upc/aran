import { describe, expect, it } from 'vitest'
import { datasetIdOf, queryReviewRows, reviewRow, scoreText } from './reviewQueue'
import { SOURCE_NS } from './iri'
import type { ModelMapping } from '@/services/types'

/**
 * J3-F15: a review row says `dataset.column` on both sides, its kind, the name it would be queried
 * as and each method's score — "title / title / 35 %" told the reviewer nothing. J4-F26: a join
 * candidate kept from discovery reads its evidence and enters as a hypothesis.
 */

const names: Record<string, string> = { d1: 'acm_papers.csv', d2: 'researchers.csv' }
const datasetName = (id: string) => names[id] ?? id.slice(0, 8)

const suggestion = (over: Partial<ModelMapping> = {}): ModelMapping => ({
  id: 's1', kind: 'datatype', sourceIri: `${SOURCE_NS}d1/acm/title`, targetIri: `${SOURCE_NS}d2/res/name`,
  label: 'paper title', status: 'SUGGESTED', author: null, comment: null, createdAt: '2026-09-20T00:00:00Z',
  evidence: { score: 0.35, linguisticScore: 0.6, valueScore: 0.1, columnA: 'title', columnB: 'name' },
  ...over,
})

const join = (over: Partial<ModelMapping> = {}): ModelMapping => ({
  id: 'j1', kind: 'join', sourceIri: `${SOURCE_NS}d1/acm/author_ref`, targetIri: `${SOURCE_NS}d2/res/rid`,
  label: 'join_author_ref_rid', status: 'SUGGESTED', author: 'u1', comment: null, createdAt: '2026-09-21T00:00:00Z',
  evidence: {
    score: 0.49, method: 'exact', columnA: 'author_ref', columnB: 'rid',
    evidence: { containment: 1, containmentOf: 'A', uniquenessA: 0.4, uniquenessB: 1 },
  },
  ...over,
})

describe('reviewRow', () => {
  it('names both sides as dataset.column and each method\'s score', () => {
    const r = reviewRow(suggestion(), datasetName)
    expect([r.left.dataset, r.left.column, r.right.dataset, r.right.column])
      .toEqual(['acm_papers.csv', 'title', 'researchers.csv', 'name'])
    expect(r.scores).toEqual([{ label: 'name similarity', value: 0.6 }, { label: 'value similarity', value: 0.1 }])
    expect(r.score).toBe(0.35)
    expect(r.queriedAs).toBe('paper_title')
    expect(r.origin).toBe('suggestion')
  })

  it('reads a kept join candidate: its method, its evidence in words, and the tier it enters at', () => {
    const r = reviewRow(join(), datasetName)
    expect(r.origin).toBe('discovery')
    expect(r.scores).toEqual([{ label: 'exact join score', value: 0.49 }])
    expect(r.facts).toEqual([
      '≈ 100 % of author_ref in rid',
      'many to one at profiling time',
      'enters as a hypothesis, not a uniqueness guarantee',
    ])
    // 49 % reads as a coin flip unless it is said what the exact method's scale is.
    expect(r.scoreNote).toBe('An exact join score tops out near 50 % at the default strictness, never near 100 %.')
    expect(r.queriedAs).toBe('-[join_author_ref_rid_join]->')
  })

  it('says it does not know a dataset rather than inventing one', () => {
    expect(reviewRow(suggestion({ sourceIri: 'http://elsewhere/x' }), datasetName).left.dataset).toBe('unknown source')
    expect(datasetIdOf(`${SOURCE_NS}d9/c/p`)).toBe('d9')
    expect(datasetIdOf('http://elsewhere/x')).toBeNull()
  })
})

describe('queryReviewRows', () => {
  const rows = [
    reviewRow(suggestion({ id: 'a', evidence: { score: 0.2, columnA: 'year', columnB: 'pub_year' } }), datasetName),
    reviewRow(join(), datasetName),
    reviewRow(suggestion({ id: 'c', evidence: { score: 0.9, columnA: 'doi', columnB: 'doi' } }), datasetName),
  ]

  it('sorts by score, highest first', () => {
    expect(queryReviewRows(rows, { text: '', kind: 'all', sort: 'score' }).map((r) => r.mapping.id)).toEqual(['c', 'j1', 'a'])
  })

  it('filters by kind and by any name on the row', () => {
    expect(queryReviewRows(rows, { text: '', kind: 'join', sort: 'score' }).map((r) => r.mapping.id)).toEqual(['j1'])
    expect(queryReviewRows(rows, { text: 'PUB_', kind: 'all', sort: 'score' }).map((r) => r.mapping.id)).toEqual(['a'])
    expect(queryReviewRows(rows, { text: 'researchers', kind: 'property', sort: 'name' }).map((r) => r.mapping.id)).toEqual(['c', 'a'])
  })

  it('newest first by when the row was proposed', () => {
    expect(queryReviewRows(rows, { text: '', kind: 'all', sort: 'newest' })[0].mapping.id).toBe('j1')
  })
})

describe('scoreText', () => {
  it('shows a dash for a row with no score, never 0 %', () => {
    expect(scoreText(null)).toBe('—')
    expect(scoreText(0.351)).toBe('35 %')
  })
})
