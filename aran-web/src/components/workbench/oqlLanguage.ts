import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language'
import { joinTierNote } from '@/lib/joinTier'
import { tags as t } from '@lezer/highlight'
import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete'
import type { CatalogJoinProperty, QueryCatalog } from '@/services/types'
import { OQL_KEYWORDS } from '@/lib/oqlKeywords'
import { fromPathBefore, isName, nameOf, tokenizeOql, type OqlToken } from '@/lib/oqlText'
import { oqlName } from '@/lib/oqlFindings'
import { catalogProperties } from '@/lib/catalogClass'

/**
 * The worksheet editor's OQL tier as CodeMirror data (audit §4.3 S3): highlighting and completion.
 * No React and no DOM, so every rule is tested over an `EditorState` in Node (audit §4.5).
 *
 * Nothing here parses OQL — the server's `OqlParser` is the only grammar (D6). Highlighting reads
 * token positions, completion reads the words around the caret (`lib/oqlText`), and whether a
 * query is right is check-oql's answer, never this module's.
 */

const KEYWORDS = new Set(OQL_KEYWORDS)

interface TokenState {
  afterDot: boolean
  inHop: boolean
}

/**
 * OQL tokens for highlighting — positions, not grammar: a name before `.` is a class, after it a
 * property, inside `-[ ]->` a relationship; `'strings'` with `''`, `"quoted names"` with `""`,
 * numbers, the arrows. There is no comment token because OQL has no comments. Keywords are the
 * parser's list (`lib/oqlKeywords`, the one list since this editor replaced the textarea's two).
 */
export const oqlLanguage = StreamLanguage.define<TokenState>({
  name: 'oql',
  startState: () => ({ afterDot: false, inHop: false }),
  token(stream, state) {
    if (stream.eatSpace()) return null
    const afterDot = state.afterDot
    state.afterDot = false
    if (stream.match(/'(?:[^']|'')*'?/)) return 'string'
    if (stream.match(/"(?:[^"]|"")*"?/)) {
      if (afterDot) return 'propertyName'
      if (state.inHop) return 'labelName'
      return stream.peek() === '.' ? 'typeName' : 'variableName'
    }
    if (stream.match('-[')) { state.inHop = true; return 'operator' }
    if (stream.match(']->')) { state.inHop = false; return 'operator' }
    if (stream.match(/\d+(?:\.\d+)?/)) return 'number'
    if (stream.match(/[A-Za-z_]\w*/)) {
      if (afterDot) return 'propertyName'
      if (state.inHop) return 'labelName'
      if (stream.peek() === '.') return 'typeName'
      return KEYWORDS.has(stream.current().toUpperCase()) ? 'keyword' : 'variableName'
    }
    if (stream.eat('.')) { state.afterDot = true; return 'punctuation' }
    if (stream.eat('*')) return afterDot ? 'propertyName' : 'operator'
    stream.next()
    return 'operator'
  },
})

/** The Field Notes / Graphite skin's tokens, so the editor follows light and dark with the app. */
export const oqlHighlighting = syntaxHighlighting(HighlightStyle.define([
  { tag: t.keyword, color: 'var(--primary)', fontWeight: '600' },
  { tag: t.typeName, color: 'var(--success)', fontWeight: '500' },
  { tag: t.propertyName, color: 'var(--foreground)' },
  { tag: t.labelName, color: 'var(--primary)' },
  { tag: t.string, color: 'var(--accent)' },
  { tag: t.number, color: 'var(--accent)' },
  { tag: [t.operator, t.punctuation], color: 'var(--muted-foreground)' },
  { tag: t.variableName, color: 'var(--foreground)' },
]))


const PARTIAL_NAME = /^(?:\w*|"(?:[^"]|"")*"?)$/

function significant(tokens: OqlToken[]): OqlToken[] {
  return tokens.filter((tk) => tk.kind !== 'ws')
}

/**
 * A join property as a hop from the path: the end already in the path, the end it adds. Null when
 * it is no hop from here — neither end in the path, both ends in it (the class it would add is
 * already visited), or a self-join (OQL refuses both, `OqlLowerer`).
 */
function hopFrom(jp: CatalogJoinProperty, path: Set<string>): { from: string; to: string } | null {
  if (jp.leftClass === jp.rightClass) return null
  const left = path.has(jp.leftClass)
  const right = path.has(jp.rightClass)
  if (left === right) return null
  return left ? { from: jp.leftClass, to: jp.rightClass } : { from: jp.rightClass, to: jp.leftClass }
}


/**
 * OQL completion, exactly as audit §4.3 S3 states it:
 * - the list opens by itself only after `Class.` or `-[`; anywhere else only on request
 *   (Ctrl+Space — ⌘Space is Spotlight's);
 * - after `Class.`: that class's properties with their catalog types, `*` last;
 * - after `-[`: join properties that hop from a class already in the FROM path to one not yet in
 *   it — never a class already in the path, never a self-join, never an object property (the
 *   planner indexes join properties only). W-B8 resolves a hop against either end wherever it
 *   sits in the path, so every class in the path is a starting point, in either direction;
 * - on request elsewhere: after `]->` the class the hop's property reaches; otherwise classes,
 *   then keywords;
 * - a name that is not a bare identifier inserts quoted.
 *
 * It reads the context's own document, so an accept can never apply to an earlier keystroke's text
 * (J5-F3). Tab accepts and Enter accepts only after the highlight moved — the editor's keymap
 * (`selectOnOpen: false`), not this source.
 */
export function oqlCompletions(getCatalog: () => QueryCatalog | null) {
  return (ctx: CompletionContext): CompletionResult | null => {
    const catalog = getCatalog()
    if (!catalog || catalog.empty) return null
    const before = ctx.state.sliceDoc(0, ctx.pos)
    const tokens = tokenizeOql(before)
    const last = tokens[tokens.length - 1]
    // Inside a string literal nothing is a name; inside an unclosed quoted name only the cases
    // below that expect one apply.
    if (last?.kind === 'string') return null

    const sig = significant(tokens)
    // The name being typed at the caret, if any: a word or a (possibly open) quoted name, with no
    // space between it and the caret.
    const typing = last && (last.kind === 'word' || last.kind === 'quoted') ? last : null
    const at = typing ? sig.length - 1 : sig.length
    const prev = sig[at - 1]
    const from = typing ? typing.from : ctx.pos

    // `Class.` — the class's properties, `*` last.
    if (prev?.kind === 'punct' && prev.text === '.' && isName(sig[at - 2])) {
      const cls = catalog.classes.find((c) => c.name === nameOf(sig[at - 2]))
      if (!cls) return null
      // Each property's type as the catalog states it (W-B4), or that it does not say.
      const options: Completion[] = catalogProperties(cls).map((p) => ({
        label: p.name,
        apply: oqlName(p.name),
        type: 'property',
        detail: p.sqlType ?? 'type unknown',
      }))
      options.push({ label: '*', type: 'constant', detail: 'every property', boost: -99 })
      return { from, options, validFor: PARTIAL_NAME }
    }

    // `-[` — hops from the path.
    if (prev?.kind === 'hopOpen') {
      let path = fromPathBefore(before, ctx.pos)
      if (path.length === 0 && isName(sig[at - 2])) path = [nameOf(sig[at - 2])]
      const inPath = new Set(path)
      const options: Completion[] = []
      for (const jp of catalog.joinProperties) {
        const hop = hopFrom(jp, inPath)
        if (!hop) continue
        options.push({
          label: jp.name,
          apply: oqlName(jp.name),
          type: 'function',
          detail: `${hop.from} → ${hop.to}`,
          info: joinTierNote(jp.tier),
        })
      }
      return { from, options, validFor: PARTIAL_NAME }
    }

    if (!ctx.explicit) return null

    // `]->` — the class the hop's property reaches from the path.
    if (prev?.kind === 'hopClose' || prev?.kind === 'arrow') {
      const inPath = new Set(fromPathBefore(before, ctx.pos))
      const hopName = prev.kind === 'hopClose' ? sig[at - 2] : sig[at - 3]
      const jp = isName(hopName) ? catalog.joinProperties.find((p) => p.name === nameOf(hopName)) : undefined
      const hop = jp ? hopFrom(jp, inPath) : null
      const targets = hop
        ? catalog.classes.filter((c) => c.name === hop.to)
        : catalog.classes.filter((c) => !inPath.has(c.name))
      return {
        from,
        options: targets.map((c) => ({ label: c.name, apply: oqlName(c.name), type: 'class' })),
        validFor: PARTIAL_NAME,
      }
    }

    const options: Completion[] = [
      ...catalog.classes.map((c) => ({ label: c.name, apply: oqlName(c.name), type: 'class' })),
      ...OQL_KEYWORDS.map((k) => ({ label: k, type: 'keyword', boost: -10 })),
    ]
    return { from, options, validFor: PARTIAL_NAME }
  }
}

/**
 * The smallest single replacement that turns `from` into `to`, so a change made outside the
 * editor (the builder updating a tab it owns) is one undoable edit that keeps the caret near where
 * it was, instead of replacing the whole document.
 */
export function minimalChange(from: string, to: string): { from: number; to: number; insert: string } | null {
  if (from === to) return null
  let start = 0
  const max = Math.min(from.length, to.length)
  while (start < max && from.charCodeAt(start) === to.charCodeAt(start)) start++
  let endFrom = from.length
  let endTo = to.length
  while (endFrom > start && endTo > start && from.charCodeAt(endFrom - 1) === to.charCodeAt(endTo - 1)) {
    endFrom--
    endTo--
  }
  return { from: start, to: endFrom, insert: to.slice(start, endTo) }
}

/**
 * The SQL tier's schema for `@codemirror/lang-sql`: the sources-tier tables with their columns
 * (what the catalog already sends) and each class's `int_` view.
 */
export function sqlSchema(catalog: QueryCatalog | null): Record<string, string[]> {
  const schema: Record<string, string[]> = {}
  if (!catalog || catalog.empty) return schema
  for (const cls of catalog.classes) {
    schema[cls.intView] ??= []
    for (const src of cls.sources) {
      if (src.sourceTable) schema[src.sourceTable] = src.sourceColumns ?? []
    }
  }
  return schema
}
