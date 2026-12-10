import { describe, expect, it } from 'vitest'
import { alignmentOutcome, existingLabels } from './alignmentOutcome'
import { INTEGRATION_NS, SOURCE_NS } from './iri'
import type { ModelMapping } from '@/services/types'

/**
 * J4-F7: before an alignment is added, say what OQL will call the result — a new concept, an
 * existing one the label is discarded for, or a merge that renames concepts queries already use.
 */

const acm = 'http://src/acm/Paper'
const semantic = 'http://src/semantic/Paper'
const dblp = 'http://src/dblp/Paper'
const wikidata = 'http://src/wikidata/Item'
const researchers = 'http://src/res/Researcher'

let clock = 0
const accepted = (sourceIri: string, targetIri: string, label: string, kind: ModelMapping['kind'] = 'class'): ModelMapping => ({
  id: `m${++clock}`, kind, sourceIri, targetIri, label, status: 'ACCEPTED', evidence: null, author: null, comment: null,
  createdAt: `2026-09-01T00:00:${String(clock).padStart(2, '0')}Z`,
})

describe('alignmentOutcome', () => {
  it('two unintegrated classes make a new concept named by the label, as OQL spells it', () => {
    const o = alignmentOutcome([], { kind: 'class', sourceIri: acm, targetIri: semantic, label: 'I Paper' })
    expect(o).toMatchObject({ kind: 'new', queriedAs: 'I_Paper' })
    expect(o?.sentence).toContain('queried as I_Paper')
  })

  it('a class joining an existing concept is queried by that concept, and the label is said to be unused', () => {
    const model = [accepted(acm, semantic, 'IPaper')]
    const o = alignmentOutcome(model, { kind: 'class', sourceIri: dblp, targetIri: acm, label: 'dblp_acm' })
    expect(o).toMatchObject({ kind: 'joins', queriedAs: 'IPaper' })
    expect(o?.sentence).toContain('The label “dblp_acm” is not used')
  })

  it('aligning two concepts merges them under the new label and says queries must change', () => {
    const model = [accepted(acm, semantic, 'IPaper'), accepted(researchers, wikidata, 'Person')]
    const o = alignmentOutcome(model, { kind: 'class', sourceIri: acm, targetIri: researchers, label: 'Entity' })
    expect(o).toMatchObject({ kind: 'merges', queriedAs: 'Entity' })
    expect(o?.sentence).toContain('IPaper and Person merge')
    expect(o?.sentence).toContain('must be rewritten')
  })

  it('replays the model in the order alignments were accepted, so a later merge renames earlier members', () => {
    const model = [
      accepted(acm, semantic, 'IPaper'),
      accepted(dblp, wikidata, 'Other'),
      accepted(semantic, dblp, 'Work'),
    ]
    // acm now sits under Work (I4 retired IPaper and Other into it).
    expect(alignmentOutcome(model, { kind: 'class', sourceIri: acm, targetIri: researchers, label: 'x' }))
      .toMatchObject({ kind: 'joins', queriedAs: 'Work' })
  })

  it('a label whose name another, unrelated concept already has is refused, as the server refuses it (D2)', () => {
    const model = [accepted(acm, semantic, 'Paper')]
    expect(alignmentOutcome(model, { kind: 'class', sourceIri: dblp, targetIri: wikidata, label: 'Paper' }))
      .toMatchObject({ kind: 'refused', queriedAs: null })
  })

  describe('names which rule refuses a label — the server at add, or the compile at mint (C2 review)', () => {
    it('the server: the same kind and trimmed label over unrelated elements', () => {
      const o = alignmentOutcome([accepted(acm, semantic, 'Paper')], { kind: 'class', sourceIri: dblp, targetIri: wikidata, label: ' Paper ' })
      expect(o).toMatchObject({ kind: 'refused' })
      expect(o?.sentence).toContain('the server refuses this label')
    })

    it('the compile, not the server: a different label that mints the same name', () => {
      const model = [accepted(`${acm}/title`, `${semantic}/name`, 'I_Paper', 'datatype')]
      const o = alignmentOutcome(model, { kind: 'datatype', sourceIri: `${dblp}/t`, targetIri: `${wikidata}/n`, label: 'I Paper' })
      expect(o).toMatchObject({ kind: 'refused', queriedAs: null })
      expect(o?.sentence).toContain('the compile refuses')
      expect(o?.sentence).not.toContain('server refuses')
    })

    it('the compile, across kinds: a property minted under an integrated class\'s name', () => {
      const o = alignmentOutcome([accepted(acm, semantic, 'Paper')],
        { kind: 'datatype', sourceIri: `${dblp}/t`, targetIri: `${wikidata}/n`, label: 'Paper' })
      expect(o).toMatchObject({ kind: 'refused' })
      expect(o?.sentence).toContain('already names an integrated class')
    })

    it('neither, when the same label folds a third element into the concept it names (I2/I3)', () => {
      expect(alignmentOutcome([accepted(acm, semantic, 'Paper')], { kind: 'class', sourceIri: dblp, targetIri: acm, label: 'Paper' }))
        .toMatchObject({ kind: 'joins', queriedAs: 'Paper' })
    })

    it('a merge may be named after one of the two concepts it merges (I4), but not after a third', () => {
      const model = [accepted(acm, semantic, 'IPaper'), accepted(researchers, wikidata, 'Person'), accepted('http://src/x/A', 'http://src/y/B', 'Thing')]
      expect(alignmentOutcome(model, { kind: 'class', sourceIri: acm, targetIri: researchers, label: 'IPaper' }))
        .toMatchObject({ kind: 'merges', queriedAs: 'IPaper' })
      expect(alignmentOutcome(model, { kind: 'class', sourceIri: acm, targetIri: researchers, label: 'Thing' }))
        .toMatchObject({ kind: 'refused' })
    })
  })

  it('an end that is an integrated class is its own concept', () => {
    const o = alignmentOutcome([], { kind: 'class', sourceIri: `${INTEGRATION_NS}IPaper`, targetIri: dblp, label: 'x' })
    expect(o).toMatchObject({ kind: 'joins', queriedAs: 'IPaper' })
  })

  it('properties replay property alignments only, and both already under one says nothing changes', () => {
    const model = [accepted(`${acm}/title`, `${semantic}/name`, 'title', 'datatype'), accepted(acm, semantic, 'title')]
    expect(alignmentOutcome(model, { kind: 'datatype', sourceIri: `${acm}/title`, targetIri: `${semantic}/name`, label: 'y' }))
      .toMatchObject({ kind: 'unchanged', queriedAs: 'title' })
  })

  it('a join says its default relationship name until one is typed', () => {
    expect(alignmentOutcome([], { kind: 'join', sourceIri: 'a', targetIri: 'b', label: 'author', relationship: '' }))
      .toMatchObject({ queriedAs: 'author_join' })
    expect(alignmentOutcome([], { kind: 'join', sourceIri: 'a', targetIri: 'b', label: 'author', relationship: 'has author' })?.queriedAs)
      .toBe('has_author')
  })

  describe('a relationship name another accepted join already uses', () => {
    const join = (label: string) => accepted('http://src/c/Customer', 'http://src/k/Country', label, 'join')
    const propose = (label: string, relationship: string) =>
      ({ kind: 'join' as const, sourceIri: 'http://src/o/Order', targetIri: 'http://src/k/Country', label, relationship })

    it('is refused, as the server does on add, naming the join that holds it', () => {
      const o = alignmentOutcome([join('custCountry|hasCountry|forward')], propose('orderCountry', 'hasCountry'))
      expect(o).toMatchObject({ kind: 'refused', queriedAs: null })
      expect(o?.sentence).toBe('The accepted join “custCountry” already uses the relationship name “hasCountry”. Two joins can share a relationship name only when they share a label and connect the same two classes in the same direction, so the server refuses this join when it is added. Type another relationship name.')
    })

    it('is compared as the server mints it: "has country" is has_country', () => {
      expect(alignmentOutcome([join('custCountry|has_country|forward')], propose('orderCountry', 'has country'))?.kind).toBe('refused')
    })

    it('covers the default <label>_join name', () => {
      expect(alignmentOutcome([join('other|cust_join|forward')], propose('cust', ''))?.kind).toBe('refused')
    })

    it('is allowed when both joins share the label too, compared as the server mints it', () => {
      expect(alignmentOutcome([join('custCountry|hasCountry|forward')], propose('custCountry', 'hasCountry'))?.kind).toBe('new')
      expect(alignmentOutcome([join('cust Country|hasCountry|forward')], propose('cust_Country', 'hasCountry'))?.kind).toBe('new')
      expect(alignmentOutcome([join('cust')], propose('cust', ''))?.kind).toBe('new')
    })

    it('is not refused for a suggestion that holds the name', () => {
      const suggested = { ...join('custCountry|hasCountry|forward'), status: 'SUGGESTED' as const }
      expect(alignmentOutcome([suggested], propose('orderCountry', 'hasCountry'))?.kind).toBe('new')
    })
  })

  it('refuses, as the server does on add, a second class of one dataset under one concept', () => {
    const src = (ds: string, cls: string) => `${SOURCE_NS}${ds}/${cls}`
    const model = [accepted(src('acm', 'acm'), src('dblp', 'dblp'), 'Paper')]
    const o = alignmentOutcome(model, { kind: 'class', sourceIri: src('dblp', 'dblp.conference'), targetIri: src('acm', 'acm'), label: 'Paper' })
    expect(o).toMatchObject({ kind: 'refused', queriedAs: null })
    expect(o?.sentence).toBe('dblp and dblp.conference are both classes of one dataset, and one integrated class cannot take two classes of one dataset: the server refuses this alignment when it is added.')
    // Through a shared label as well as a shared end, and for two columns of one class.
    expect(alignmentOutcome(model, { kind: 'class', sourceIri: src('dblp', 'venue'), targetIri: src('other', 'x'), label: 'Paper' })?.kind).toBe('refused')
    const columns = [accepted(src('acm', 'acm/title'), src('dblp', 'dblp/title'), 'title', 'datatype')]
    expect(alignmentOutcome(columns, { kind: 'datatype', sourceIri: src('acm', 'acm/name'), targetIri: src('dblp', 'dblp/title'), label: 'title' }))
      .toMatchObject({ kind: 'refused', sentence: 'name and title are both columns of class acm, and one integrated property cannot take two columns of one source class: the server refuses this alignment when it is added.' })
    // A class of another dataset still joins.
    expect(alignmentOutcome(model, { kind: 'class', sourceIri: src('sem', 'paper'), targetIri: src('acm', 'acm'), label: 'Paper' })?.kind).toBe('joins')
  })

  it('says nothing for an empty label', () => {
    expect(alignmentOutcome([], { kind: 'class', sourceIri: acm, targetIri: semantic, label: ' ' })).toBeNull()
  })
})

describe('existingLabels', () => {
  it('offers each accepted label of the kind once, a join by its name', () => {
    const model = [accepted(acm, semantic, 'IPaper'), accepted(dblp, acm, 'IPaper'), accepted('a', 'b', 'k|rel|forward', 'join')]
    expect(existingLabels(model, 'class')).toEqual(['IPaper'])
    expect(existingLabels(model, 'join')).toEqual(['k'])
  })
})
