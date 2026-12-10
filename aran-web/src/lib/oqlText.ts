import { OQL_KEYWORDS } from './oqlKeywords';

/**
 * What the workbench reads out of OQL text without parsing it.
 *
 * There is no TypeScript OQL parser (D6): the server's `OqlParser` is the only grammar. Everything
 * here is lexical — where a string literal or a quoted name starts and ends, which word sits after
 * `FROM` or `]->` — and every function degrades to "leave the text alone" on input it does not
 * understand. Format changes whitespace only, so it can never change what a query means.
 */

export type OqlTokenKind =
  | 'ws'
  | 'string'   // '…' with '' as an escaped quote
  | 'quoted'   // "…" — a name, never a keyword
  | 'word'
  | 'number'
  | 'hopOpen'  // -[
  | 'hopClose' // ]->
  | 'arrow'    // -> on its own (`] ->` — the server's lexer reads `]` and `->` apart)
  | 'op'       // = != <> < > <= >=
  | 'punct'    // . , ( ) * and anything else
  | 'semi';

export interface OqlToken {
  kind: OqlTokenKind;
  text: string;
  from: number;
  to: number;
  /** A string or quoted name whose closing quote never came. */
  open?: boolean;
}

const KEYWORDS = new Set(OQL_KEYWORDS);

function lastSignificant(tokens: OqlToken[]): OqlToken | undefined {
  for (let i = tokens.length - 1; i >= 0; i--) if (tokens[i].kind !== 'ws') return tokens[i];
  return undefined;
}

/** One pass over the text; concatenating every token's `text` gives the input back. */
export function tokenizeOql(text: string): OqlToken[] {
  const out: OqlToken[] = [];
  let i = 0;
  const push = (kind: OqlTokenKind, end: number, open?: boolean) => {
    out.push({ kind, text: text.slice(i, end), from: i, to: end, ...(open ? { open } : {}) });
    i = end;
  };
  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      push('ws', j);
    } else if (c === "'" || c === '"') {
      let j = i + 1;
      let closed = false;
      while (j < text.length) {
        if (text[j] === c) {
          if (text[j + 1] === c) { j += 2; continue; }
          j++;
          closed = true;
          break;
        }
        j++;
      }
      push(c === "'" ? 'string' : 'quoted', j, !closed);
    } else if (text.startsWith('-[', i)) {
      push('hopOpen', i + 2);
    } else if (text.startsWith(']->', i)) {
      push('hopClose', i + 3);
    } else if (text.startsWith('->', i)) {
      push('arrow', i + 2);
    } else if (c === '-' && /\d/.test(text[i + 1] ?? '') && lastSignificant(out)?.kind === 'op') {
      // `= -5`: the server's lexer reads a minus right after an operator as part of the number,
      // and a space between them would make it a dash — so it is one token here too.
      const m = /^-\d+(?:\.\d+)?/.exec(text.slice(i))!;
      push('number', i + m[0].length);
    } else if (/\d/.test(c)) {
      const m = /^\d+(?:\.\d+)?/.exec(text.slice(i))!;
      push('number', i + m[0].length);
    } else if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_]\w*/.exec(text.slice(i))!;
      push('word', i + m[0].length);
    } else if (/^(?:!=|<>|<=|>=)/.test(text.slice(i, i + 2))) {
      push('op', i + 2);
    } else if (c === '=' || c === '<' || c === '>') {
      push('op', i + 1);
    } else if (c === ';') {
      push('semi', i + 1);
    } else {
      push('punct', i + 1);
    }
  }
  return out;
}

/** A name as the text wrote it, unquoted: `"first-name"` → `first-name`, `Paper` → `Paper`. */
export function nameOf(token: OqlToken): string {
  if (token.kind !== 'quoted') return token.text;
  const body = token.text.slice(1, token.open ? undefined : -1);
  return body.replace(/""/g, '"');
}

/** A token that names something — a bare word or a quoted identifier. */
export function isName(t: OqlToken | undefined): t is OqlToken {
  return !!t && (t.kind === 'word' || t.kind === 'quoted');
}

function isKeyword(t: OqlToken | undefined, kw: string): boolean {
  return !!t && t.kind === 'word' && t.text.toUpperCase() === kw;
}

/**
 * Whether the word at `idx` (an index into `sig`, the tokens without whitespace) stands where a
 * keyword can — keywords are contextual in OQL, so `FROM Order`, `Paper.limit` and `AS from` are
 * names, not clauses. A name position is: before or after a `.`, right after `FROM`, `-[`, `]->`
 * or `AS`.
 */
function inKeywordPosition(sig: OqlToken[], idx: number): boolean {
  const t = sig[idx];
  if (t.kind !== 'word') return false;
  const prev = sig[idx - 1];
  const next = sig[idx + 1];
  if (next && next.kind === 'punct' && next.text === '.') return false;
  if (prev && prev.kind === 'punct' && prev.text === '.') return false;
  if (prev && (prev.kind === 'hopOpen' || prev.kind === 'hopClose')) return false;
  if ((isKeyword(prev, 'FROM') || isKeyword(prev, 'AS')) && inKeywordPosition(sig, idx - 1)) return false;
  return KEYWORDS.has(t.text.toUpperCase());
}

/** A statement and where it sits in the text. */
export interface Statement {
  text: string;
  from: number;
  to: number;
}

/**
 * The statement the caret is in, for "Run statement at cursor" (audit §4.6: split on `;` only
 * outside strings — OQL's lexer skips `;`, so it is a separator the editor may use). A caret
 * right after a `;`, or on a blank statement, belongs to the statement before it. Null when the
 * text holds nothing but separators and whitespace.
 */
export function statementAt(text: string, pos: number): Statement | null {
  const segments: Array<{ from: number; to: number }> = [];
  let start = 0;
  for (const t of tokenizeOql(text)) {
    if (t.kind === 'semi') {
      segments.push({ from: start, to: t.from });
      start = t.to;
    }
  }
  segments.push({ from: start, to: text.length });
  const trimmed = segments.map((s) => {
    const raw = text.slice(s.from, s.to);
    const lead = raw.length - raw.trimStart().length;
    const body = raw.trim();
    return { text: body, from: s.from + lead, to: s.from + lead + body.length, segFrom: s.from, segTo: s.to };
  });
  let at = trimmed.findIndex((s) => pos >= s.segFrom && pos <= s.segTo);
  if (at < 0) at = trimmed.length - 1;
  // A caret in the blank run before a statement's first word — after "…FROM A;", or on an empty
  // line between two statements — means the statement just typed, unless the caret already sits
  // on the line that statement starts on.
  const here = trimmed[at];
  if (at > 0 && (!here.text || (pos < here.from && text.slice(pos, here.from).includes('\n')))) at--;
  for (let i = at; i >= 0; i--) {
    if (trimmed[i].text) return { text: trimmed[i].text, from: trimmed[i].from, to: trimmed[i].to };
  }
  for (let i = at + 1; i < trimmed.length; i++) {
    if (trimmed[i].text) return { text: trimmed[i].text, from: trimmed[i].from, to: trimmed[i].to };
  }
  return null;
}

/** 1-based line and column of `offset`, columns in UTF-16 units like the server's (W-B2). */
export function lineColOf(text: string, offset: number): { line: number; column: number } {
  const at = Math.max(0, Math.min(offset, text.length));
  const before = text.slice(0, at);
  const line = before.split('\n').length;
  const column = at - (before.lastIndexOf('\n') + 1) + 1;
  return { line, column };
}

/**
 * Where a name the server refused sits in the text — the first occurrence written bare as a
 * whole word, or quoted — never inside a string literal. Null when the text does not contain it
 * (the refusal was about text the editor no longer holds).
 */
export function locateName(text: string, name: string): { from: number; to: number } | null {
  for (const t of tokenizeOql(text)) {
    if (isName(t) && nameOf(t) === name) return { from: t.from, to: t.to };
  }
  return null;
}

/** The end of the word (or single character) at `offset` — how wide a squiggle at a position is. */
export function wordEnd(text: string, offset: number): number {
  for (const t of tokenizeOql(text)) {
    if (offset >= t.from && offset < t.to && t.kind !== 'ws') return t.to;
  }
  return Math.min(offset + 1, text.length);
}

/**
 * The classes already in the FROM path before `pos` — what an OQL hop after `-[` may start from
 * (W-B8 resolves a hop against either side's alias wherever it sits in the path), and what it
 * must not add again (OQL refuses a self-join and a class visited twice).
 */
export function fromPathBefore(text: string, pos: number): string[] {
  const sig = tokenizeOql(text.slice(0, pos)).filter((t) => t.kind !== 'ws');
  let fromIdx = -1;
  for (let i = sig.length - 1; i >= 0; i--) {
    if (sig[i].kind === 'semi') break;
    if (isKeyword(sig[i], 'FROM') && inKeywordPosition(sig, i)) { fromIdx = i; break; }
  }
  if (fromIdx < 0) return [];
  const classes: string[] = [];
  for (let i = fromIdx + 1; i < sig.length; i++) {
    const t = sig[i];
    const prev = sig[i - 1];
    if (t.kind === 'word' && inKeywordPosition(sig, i)) break;
    if (isName(t) && (i === fromIdx + 1 || prev.kind === 'hopClose' || prev.kind === 'arrow')) classes.push(nameOf(t));
  }
  return classes;
}

const CLAUSE_STARTS = new Set(['FROM', 'WHERE', 'GROUP', 'HAVING', 'ORDER', 'LIMIT']);

/**
 * OQL laid out one clause per line, hops and AND/OR conditions indented — whitespace only.
 *
 * Every non-blank token comes out exactly as it went in, in the same order (a test checks this),
 * so a formatted query means what the typed one meant; keyword case is left alone because
 * keywords are contextual and a word the formatter took for one may be a name. Text with an
 * unclosed string or quoted name is returned unchanged: its tokens are not known.
 */
export function formatOql(text: string): string {
  const tokens = tokenizeOql(text);
  if (tokens.some((t) => t.open)) return text;
  const sig = tokens.filter((t) => t.kind !== 'ws');
  if (sig.length === 0) return text;
  const hops = sig.filter((t) => t.kind === 'hopOpen').length;
  let out = '';
  let depth = 0;
  for (let i = 0; i < sig.length; i++) {
    const t = sig[i];
    const prev = sig[i - 1];
    const upper = t.kind === 'word' ? t.text.toUpperCase() : '';
    let sep = ' ';
    if (!prev) sep = '';
    else if (prev.kind === 'semi') sep = '\n\n';
    else if (t.kind === 'word' && inKeywordPosition(sig, i) && CLAUSE_STARTS.has(upper) && depth === 0) sep = '\n';
    else if (t.kind === 'word' && inKeywordPosition(sig, i) && (upper === 'AND' || upper === 'OR') && depth === 0) sep = '\n  ';
    else if (t.kind === 'hopOpen' && hops > 1) sep = '\n  ';
    else if (t.kind === 'punct' && (t.text === '.' || t.text === ',' || t.text === ')')) sep = '';
    else if (t.kind === 'semi' || t.kind === 'hopClose') sep = '';
    else if (prev.kind === 'hopOpen') sep = '';
    else if (prev.kind === 'punct' && (prev.text === '.' || prev.text === '(')) sep = '';
    else if (t.kind === 'punct' && t.text === '(' && prev.kind === 'word') sep = '';
    if (t.kind === 'punct' && t.text === '(') depth++;
    if (t.kind === 'punct' && t.text === ')') depth = Math.max(0, depth - 1);
    out += sep + t.text;
  }
  return out;
}

const PRODUCT_OR_SOURCE = /^(products|sources)$/i;

/**
 * The query as a statement for the JDBC `graph` schema (`/api/jdbc`, catalog `aran`).
 *
 * The JDBC router sends any statement mentioning `products.x` or `sources.x` to that schema's
 * engine; OQL over a class really called `products` or `sources` reaches the graph tier only
 * with a `graph.` qualifier (S10-2), which this adds at every place such a class is named — a
 * `Class.` reference, and the class after `FROM` or `]->`. Anything else is sent as typed.
 */
export function jdbcGraphStatement(text: string): string {
  const tokens = tokenizeOql(text);
  const sig = tokens.filter((t) => t.kind !== 'ws');
  const qualify = new Set<number>();
  sig.forEach((t, i) => {
    if (!isName(t) || !PRODUCT_OR_SOURCE.test(nameOf(t))) return;
    const prev = sig[i - 1];
    const next = sig[i + 1];
    const refHead = next?.kind === 'punct' && next.text === '.' && !(prev?.kind === 'punct' && prev.text === '.');
    const pathClass = !!prev && (prev.kind === 'hopClose' || prev.kind === 'arrow' || isKeyword(prev, 'FROM'));
    if (refHead || pathClass) qualify.add(t.from);
  });
  return tokens.map((t) => (qualify.has(t.from) ? `graph.${t.text}` : t.text)).join('');
}

/**
 * The query as Python for the SDK (`aran_client`, docs: tools/python-sdk.md).
 * `aran.connect()` reads `ARAN_URL` and `ARAN_TOKEN`, so no token is pasted into a notebook. A
 * query reads one project's schema, so the snippet names the project it was written in: by its
 * handle, or by its id, with a comment saying why, when the server has not given it a handle. A
 * triple-quoted literal keeps a multi-line query readable; text it cannot hold verbatim (a
 * backslash, three double quotes) is written as an escaped one-line literal instead.
 */
export function pythonSnippet(oql: string, project?: { id: string; handle?: string } | null): string {
  const body = oql.trim();
  const literal = !body.includes('\\') && !body.includes('"""') && !body.endsWith('"')
    ? `"""${body}"""`
    : JSON.stringify(body);
  const connect = project
    ? `aran.connect(project_id=${JSON.stringify(project.handle ?? project.id)})`
    : 'aran.connect()';
  return [
    'import aran_client as aran',
    '',
    ...(project && !project.handle ? ['# This server has not given the project a handle yet, so it is named by its id.'] : []),
    `${connect}  # reads ARAN_URL and ARAN_TOKEN from the environment`,
    `df = aran.query(${literal})`,
    '',
  ].join('\n');
}
