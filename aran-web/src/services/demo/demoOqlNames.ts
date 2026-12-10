import type { QueryCatalog } from '../types'

/**
 * The one honest check the demo's canned query answers can make: a CLASS the scenario does not
 * have is refused, as the engine refuses it, instead of returning four plausible rows (UI audit
 * J1-F5 — `SELECT IPapr.titel` answered like a query). It is not a parser (D6: no OQL parser in
 * TypeScript) and does not try to be one: it scans for the three places a class is named — after
 * `FROM`, after `->`, and before a dot — and lets everything else through to the canned answer,
 * which the "Simulated results" badge already labels. A refusal the demo makes is always one the
 * engine would make; the converse is not claimed (a query the parser rejects is not refused here
 * unless it also names a class the scenario lacks).
 *
 * It mirrors two of the engine's stages, in their order and their words. The lowering refuses
 * first, and only ever by the FROM path: a class named before a dot in SELECT, WHERE, GROUP BY,
 * HAVING or ORDER BY that the path does not hold (`OqlLowerer`; with no FROM — optional in OQL —
 * the path is the first class SELECT names). The planner refuses after, a class on the path the
 * catalog does not hold (`OqlPlanner.requireClass`). The lowering prints its scope in path order;
 * the engine prints a hash order, which no client may depend on and which a one-class path cannot
 * show.
 *
 * The parser, the stage before them, is NOT mirrored (review 3 of C6). A statement `OqlParser`
 * refuses may be refused here at a later stage, in the lowering's or the planner's words — an
 * alias, `SELECT p.nonsense FROM IPaper p`, which the engine refuses at the trailing `p` (OQL has
 * no aliases), is refused here as the lowering's "class 'p' … is not in FROM" — or answered like
 * any other query: `--` is skipped below, though OQL has no comment syntax (the lexer reads two
 * dashes, and the statement fails to parse). So a refusal the demo makes is one the engine makes
 * too, but not always at the same stage or in the same words.
 *
 * Properties are deliberately NOT checked. A property written against a class (`IPaper.titel`)
 * would be the same kind of honesty, but a half-typed one (`IPaper.ye`) is a state the workbench's
 * own keyboard checks run in the demo (`e2e/demo/cm-gonogo.spec.ts`, J5-F3: Enter after an
 * identifier is a newline), and refusing it made the simulation an obstacle to the editor it hosts.
 * That is left open in the register rather than guessed at here. A half-typed CLASS is not in that
 * position: `SELECT IPap.` is a statement the engine refuses too.
 *
 * The message is the engine's own and the detail is W-B2's, so the failure card, its squiggle and
 * its "did you mean" work as they do live.
 */

/** A refusal the demo scenario makes, in the shape of the 422 a rejected operator invocation sends. */
export class DemoOperatorRefusal extends Error {
  readonly errorCode: string
  /** The operator's `data` — for `INVALID_OQL`, W-B2's stage, token and alternatives. */
  readonly data: Record<string, string>
  constructor(errorCode: string, message: string, data: Record<string, string>) {
    super(message)
    this.name = 'DemoOperatorRefusal'
    this.errorCode = errorCode
    this.data = data
  }
}

interface Tok {
  kind: 'name' | 'arrow' | 'punct'
  text: string
}

/**
 * The query's names and punctuation, with string literals and anything after `--` gone so a name
 * there is never read as a class. OQL has no comments — the engine refuses a `--` at parse — so
 * skipping it only means the demo answers such a statement instead of refusing it, the direction
 * not claimed. A double-quoted identifier is one name (`""` is a quote); a number
 * is its own token so `1999.5` has no name before its dot; an unterminated string eats the rest of
 * the text, because that is what a half-typed literal is.
 */
function scan(oql: string): Tok[] {
  const toks: Tok[] = []
  for (const m of oql.matchAll(/'(?:[^']|'')*(?:'|$)|--[^\n]*|"(?:[^"]|"")+"|"[\s\S]*|->|[A-Za-z_]\w*|\d+(?:\.\d+)?|\S/g)) {
    const t = m[0]
    if (t.startsWith("'") || t.startsWith('--')) continue
    if (t.startsWith('"')) {
      // An unterminated quote (half-typed) names nothing yet.
      if (t.length >= 2 && t.endsWith('"')) toks.push({ kind: 'name', text: t.slice(1, -1).replace(/""/g, '"') })
      continue
    }
    if (t === '->') toks.push({ kind: 'arrow', text: t })
    else toks.push({ kind: /^[A-Za-z_]/.test(t) ? 'name' : 'punct', text: t })
  }
  return toks
}

type Clause = 'SELECT' | 'FROM' | 'WHERE' | 'GROUP BY' | 'HAVING' | 'ORDER BY' | 'LIMIT'

/** A class named before a dot, with the clause it sits in and whether an aggregate's parenthesis holds it. */
interface Qualifier {
  name: string
  clause: Clause
  inAggregate: boolean
}

function read(oql: string): { path: string[]; hasFrom: boolean; qualifiers: Qualifier[] } {
  const toks = scan(oql)
  const path: string[] = []
  const qualifiers: Qualifier[] = []
  let hasFrom = false
  let clause: Clause = 'SELECT'
  const dot = (i: number) => toks[i]?.text === '.'

  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]
    if (t.kind === 'arrow') {
      if (toks[i + 1]?.kind === 'name') path.push(toks[i + 1].text)
      continue
    }
    if (t.kind !== 'name') continue
    // A name directly after a dot is a property, and one directly before a dot is a class — which is
    // why a property spelt like a keyword (`IPaper.order`) and a class spelt like one (`order.x`)
    // are both read as the names they are. Keywords are contextual in OQL (S6-1) and so here.
    if (dot(i - 1)) continue
    if (dot(i + 1)) {
      qualifiers.push({ name: t.text, clause, inAggregate: toks[i - 1]?.text === '(' })
      continue
    }
    const word = t.text.toUpperCase()
    const next = toks[i + 1]?.kind === 'name' ? toks[i + 1].text.toUpperCase() : ''
    if (word === 'FROM') {
      clause = 'FROM'
      hasFrom = true
      if (toks[i + 1]?.kind === 'name') path.push(toks[i + 1].text)
    } else if (word === 'WHERE' || word === 'HAVING' || word === 'LIMIT') {
      clause = word
    } else if ((word === 'GROUP' || word === 'ORDER') && next === 'BY') {
      clause = `${word} BY`
    }
  }
  return { path, hasFrom, qualifiers }
}

const refuse = (message: string, stage: 'lower' | 'plan', token: string, alternatives: string[]) =>
  new DemoOperatorRefusal('INVALID_OQL', message, { stage, token, alternatives: JSON.stringify(alternatives) })

/** `OqlLowerer`'s message for a class outside the path — one wording per clause, as the engine has them. */
function outsidePath(q: Qualifier, scope: string[]): string {
  const known = `[${scope.join(', ')}]`
  switch (q.clause) {
    case 'ORDER BY':
      return `class '${q.name}' in ORDER BY is not in FROM; known: ${known}`
    case 'HAVING':
      return q.inAggregate
        ? `class '${q.name}' referenced in HAVING aggregate is not in FROM`
        : `class '${q.name}' referenced in HAVING is not in FROM; known classes: ${known}`
    default:
      return `class '${q.name}' referenced in ${q.clause} is not in FROM; known classes: ${known}`
  }
}

/** The refusal for `oql` against the demo's catalog, or null when every class it names exists. */
export function demoOqlRefusal(oql: string, catalog: QueryCatalog): DemoOperatorRefusal | null {
  const { path, hasFrom, qualifiers } = read(oql)
  const classNames = catalog.classes.map((c) => c.name)

  // With no FROM the primary class is the first one SELECT names (OqlLowerer.inferPrimaryClass). A
  // FROM that names nothing yet is half-typed: the engine's parse error is not one the demo makes.
  const scope = hasFrom ? path : qualifiers.filter((q) => q.clause === 'SELECT').slice(0, 1).map((q) => q.name)
  if (scope.length > 0) {
    // Lowering first: SELECT, WHERE, GROUP BY, HAVING, ORDER BY, in the order the text gives them.
    const stray = qualifiers.find((q) => q.clause !== 'FROM' && q.clause !== 'LIMIT' && !scope.includes(q.name))
    if (stray) return refuse(outsidePath(stray, scope), 'lower', stray.name, scope)
  }

  // Then the planner: each class of the path, first to last.
  for (const name of scope) {
    if (!classNames.includes(name)) {
      return refuse(`Unknown class '${name}'. Available: ${classNames.join(', ')}`, 'plan', name, classNames)
    }
  }
  return null
}
