import { describe, expect, it } from 'vitest'
import { EditorState } from '@codemirror/state'
import { CompletionContext, insertCompletionText, type CompletionResult } from '@codemirror/autocomplete'
import type { QueryCatalog } from '@/services/types'
import { queryFailureOf } from '@/lib/queryFailure'
import { minimalChange, oqlCompletions, sqlSchema } from './oqlLanguage'
import { checkFindings, oqlName } from '@/lib/oqlFindings'

/**
 * The worksheet editor's OQL rules (audit §4.3 S3), tested over an `EditorState` in Node — no DOM,
 * no browser (audit §4.5: "completion sources are tested over an EditorState in Node").
 */

const CATALOG = {
  empty: false, schemaVersionId: 'v2', versionNumber: 2,
  classes: [
    {
      iri: 'x:IPaper', name: 'IPaper', intView: 'int_IPaper', rowCount: 55, enforcedConstraintCount: 0,
      sources: [{
        datasetId: 'ds-acm', wrapperSql: '', intView: 'int_IPaper', rowCount: 40,
        sourceTable: 'acm_papers', sourceColumns: ['paper_id', 'title'],
        columns: [
          { global: 'x:title', globalName: 'title', source: 'title', sqlType: 'VARCHAR' },
          { global: 'x:year', globalName: 'year', source: 'year', sqlType: 'BIGINT' },
          { global: 'x:first-name', globalName: 'first-name', source: 'fn' },
        ],
      }],
    },
    {
      iri: 'x:Int_researchers', name: 'Int_researchers', intView: 'int_Int_researchers', rowCount: 20, enforcedConstraintCount: 0,
      sources: [{
        datasetId: 'ds-res', wrapperSql: '', intView: 'int_Int_researchers', rowCount: 20,
        columns: [{ global: 'x:name', globalName: 'name', source: 'full_name' }],
      }],
    },
    {
      iri: 'x:Org', name: 'Org', intView: 'int_Org', rowCount: 5, enforcedConstraintCount: 0,
      sources: [{ datasetId: 'ds-org', wrapperSql: '', intView: 'int_Org', rowCount: 5, columns: [] }],
    },
  ],
  joinProperties: [
    { iri: 'x:hasAuthor', name: 'hasAuthor', leftClass: 'IPaper', rightClass: 'Int_researchers', leftCol: 'x:a', rightCol: 'x:r', tier: 'HYPOTHESIS' },
    { iri: 'x:cites', name: 'cites', leftClass: 'IPaper', rightClass: 'IPaper', leftCol: 'x:c', rightCol: 'x:pid' },
    { iri: 'x:worksAt', name: 'worksAt', leftClass: 'Int_researchers', rightClass: 'Org', leftCol: 'x:o', rightCol: 'x:oid' },
    { iri: 'x:publishedBy', name: 'publishedBy', leftClass: 'Org', rightClass: 'IPaper', leftCol: 'x:p', rightCol: 'x:pid' },
  ],
  objectProperties: [{ iri: 'x:venueOf', name: 'venueOf', domainClass: 'IPaper', rangeClass: 'Int_researchers' }],
} as QueryCatalog

const source = oqlCompletions(() => CATALOG)

/** Completion at the end of `doc` (or at `|`), implicit unless `explicit`. */
function complete(doc: string, explicit = false): { state: EditorState; result: CompletionResult | null } {
  const pos = doc.includes('|') ? doc.indexOf('|') : doc.length
  const state = EditorState.create({ doc: doc.replace('|', '') })
  return { state, result: source(new CompletionContext(state, pos, explicit)) as CompletionResult | null }
}

const labels = (r: CompletionResult | null) => r?.options.map((o) => o.label) ?? null

describe('OQL completion (audit §4.3 S3)', () => {
  it("after `Class.` lists that class's properties with their catalog types, `*` last", () => {
    const { result } = complete('SELECT IPaper.')
    expect(labels(result)).toEqual(['title', 'year', 'first-name', '*'])
    expect(result!.options.map((o) => o.detail)).toEqual(['VARCHAR', 'BIGINT', 'type unknown', 'every property'])
    expect(result!.options.at(-1)!.boost).toBeLessThan(0)
  })

  it('accepting a property replaces the fragment typed so far — in the current document (J5-F3)', () => {
    const { state, result } = complete('SELECT IPaper.ti')
    const title = result!.options.find((o) => o.label === 'title')!
    const next = state.update(insertCompletionText(state, title.apply as string, result!.from, state.doc.length))
    expect(next.state.doc.toString()).toBe('SELECT IPaper.title')
  })

  it('a name that is not a bare identifier — or is spelled like a keyword — inserts quoted', () => {
    const { result } = complete('SELECT IPaper.')
    expect(result!.options.find((o) => o.label === 'first-name')!.apply).toBe('"first-name"')
    expect(oqlName('year')).toBe('year')
    expect(oqlName('select')).toBe('"select"')
    expect(oqlName('say "hi"')).toBe('"say ""hi"""')
  })

  it('completes after a quoted class name, and replaces a half-typed quoted property', () => {
    const cat = { ...CATALOG, classes: [{ ...CATALOG.classes[0], name: 'my class' }] } as QueryCatalog
    const src = oqlCompletions(() => cat)
    const state = EditorState.create({ doc: 'SELECT "my class"."fir' })
    const result = src(new CompletionContext(state, state.doc.length, false)) as CompletionResult
    expect(result.from).toBe('SELECT "my class".'.length)
    const fix = result.options.find((o) => o.label === 'first-name')!
    const next = state.update(insertCompletionText(state, fix.apply as string, result.from, state.doc.length))
    expect(next.state.doc.toString()).toBe('SELECT "my class"."first-name"')
  })

  it('after `-[` offers the join properties hopping from the path — no self-join, no object property', () => {
    const { result } = complete('SELECT IPaper.title FROM IPaper -[')
    // publishedBy reaches IPaper from Org: W-B8 resolves a reversed hop, so it hops from the path too.
    expect(labels(result)).toEqual(['hasAuthor', 'publishedBy'])
    expect(result!.options[0].detail).toBe('IPaper → Int_researchers')
    expect(result!.options[1].detail).toBe('IPaper → Org')
    // The trust tier is said where the choice is made (J4-F17).
    expect(result!.options[0].info).toMatch(/multiply rows/)
  })

  it('after a second `-[` hops from any class in the path, never back to one already in it', () => {
    const { result } = complete('SELECT IPaper.title FROM IPaper -[hasAuthor]-> Int_researchers -[')
    // worksAt: Int_researchers → Org; publishedBy: IPaper → Org (a star hop, W-B8); hasAuthor is
    // gone — both its ends are in the path.
    expect(labels(result)).toEqual(['worksAt', 'publishedBy'])
  })

  it('narrows as the property is typed, from the start of the typed fragment', () => {
    const { result } = complete('SELECT IPaper.title FROM IPaper -[ha')
    expect(result!.from).toBe('SELECT IPaper.title FROM IPaper -['.length)
    expect(result!.validFor instanceof RegExp && result!.validFor.test('has')).toBe(true)
  })

  it('opens by itself nowhere else — Enter after a class name must stay a newline', () => {
    expect(complete('SELECT IPaper.title FROM IPaper').result).toBeNull()
    expect(complete('SELECT I').result).toBeNull()
    expect(complete("SELECT IPaper.title FROM IPaper WHERE IPaper.title = 'e.g.").result).toBeNull()
  })

  it('on request (Ctrl+Space) offers classes before keywords', () => {
    const { result } = complete('SELECT I', true)
    const l = labels(result)!
    expect(l.slice(0, 3)).toEqual(['IPaper', 'Int_researchers', 'Org'])
    expect(l).toContain('SELECT')
    expect(result!.from).toBe('SELECT '.length)
  })

  it("on request after `]->` offers the class the hop's property reaches", () => {
    const { result } = complete('SELECT IPaper.title FROM IPaper -[hasAuthor]-> ', true)
    expect(labels(result)).toEqual(['Int_researchers'])
  })

  it('offers nothing without a promoted schema', () => {
    const empty = oqlCompletions(() => ({ ...CATALOG, empty: true }))
    const state = EditorState.create({ doc: 'SELECT IPaper.' })
    expect(empty(new CompletionContext(state, state.doc.length, true))).toBeNull()
  })
})

describe("check-oql's refusal as editor findings", () => {
  const refusal = (errorMessage: string, data: Record<string, string>) =>
    Object.assign(new Error(errorMessage), {
      kind: 'invalid', status: 422, errorCode: 'INVALID_OQL',
      problem: { title: '', detail: '', status: 422, errorCode: 'INVALID_OQL', errorMessage, data },
    })

  it('an unknown name is one finding over the name, with the alternatives as quick-fixes', () => {
    const text = 'SELECT Paper.title FROM Paper'
    const failure = queryFailureOf(
      refusal('Unknown class: Paper', { stage: 'plan', token: 'Paper', alternatives: '["IPaper","Int_researchers"]' }),
      { text, lang: 'oql' }, 30,
    )
    const [f] = checkFindings(failure)
    expect(f).toMatchObject({ from: 7, to: 12, severity: 'error', message: 'Unknown class: Paper', line: 1, column: 8 })
    expect(f.fixes.map((x) => x.label)).toEqual(['IPaper', 'Int_researchers'])
  })

  it('a parse error at the end of the text is a point, with nothing to replace', () => {
    const text = 'SELECT IPaper.title FROM'
    const failure = queryFailureOf(
      refusal('Expected a class name at position 24, got the end of the query', { stage: 'parse', position: '24' }),
      { text, lang: 'oql' }, 30,
    )
    expect(checkFindings(failure)).toEqual([expect.objectContaining({ from: 24, to: 24, fixes: [] })])
  })

  it('a refusal that is not about the text is no finding (no schema, no connection)', () => {
    const noSchema = Object.assign(new Error('No active global schema'), { errorCode: 'NO_SCHEMA', kind: 'invalid' })
    expect(checkFindings(queryFailureOf(noSchema, { text: 'SELECT A.x FROM A', lang: 'oql' }, 30))).toEqual([])
    const offline = Object.assign(new Error('Could not reach Aran'), { kind: 'network' })
    expect(checkFindings(queryFailureOf(offline, { text: 'SELECT A.x FROM A', lang: 'oql' }, 30))).toEqual([])
  })
})

describe('a change from outside the editor is one small edit', () => {
  it('replaces only what differs', () => {
    expect(minimalChange('SELECT a FROM A', 'SELECT a, b FROM A')).toEqual({ from: 8, to: 8, insert: ', b' })
    expect(minimalChange('abc', 'abc')).toBeNull()
    expect(minimalChange('abc', '')).toEqual({ from: 0, to: 3, insert: '' })
    expect(minimalChange('aaa', 'aa')).toEqual({ from: 2, to: 3, insert: '' })
  })
})

describe('SQL tier schema', () => {
  it('names the sources-tier tables with their columns and the int_ views', () => {
    expect(sqlSchema(CATALOG)).toEqual({
      int_IPaper: [], acm_papers: ['paper_id', 'title'], int_Int_researchers: [], int_Org: [],
    })
  })
})
