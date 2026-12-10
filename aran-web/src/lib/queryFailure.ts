import type { OqlErrorDetail, ProblemDetail } from '@/services/types';
import type { QueryLang } from './workbenchRun';
import { lineColOf, locateName, wordEnd } from './oqlText';
import { wireList } from './wireJson';

/**
 * One failed Run or Explain, read for the error card (audit §4.3 S5, J5-F15): what kind of
 * failure it was, where in the query, the engine's own words, what would have resolved, and the
 * reference a support request quotes.
 *
 * The engine's message is kept VERBATIM — the card adds a heading and a location, never a
 * paraphrase (v34 asserts on `Expected literal`, and the docs' error table quotes the messages).
 * A refused SQL habit's hint arrives at the end of that message and, apart, in the detail; the card
 * puts it on a line of its own ({@link failureMessageAndHint}).
 */

export type FailureKind =
  | 'syntax'
  | 'unknown-name'
  | 'not-in-path'
  | 'refused'
  | 'no-schema'
  /** A Run with no project chosen, refused in the client: no schema was named, so none was asked. */
  | 'no-project'
  | 'sql-rejected'
  | 'execution'
  | 'timeout'
  | 'network'
  | 'signed-out'
  | 'forbidden'
  | 'licence'
  | 'server';

export interface QueryFailure {
  kind: FailureKind;
  heading: string;
  /** The engine's (or the transport's) sentence, unchanged. */
  message: string;
  errorCode: string | null;
  /** `X-Correlation-ID` — shown for the failures a user cannot explain themselves. */
  reference: string | null;
  /** Where in `text` the failure is, when the server said or the refused name can be found. */
  span: { from: number; to: number } | null;
  line: number | null;
  column: number | null;
  /** The name or literal the server refused, as the query wrote it. */
  token: string | null;
  /** Names that would have resolved, closest to `token` first (did-you-mean). */
  alternatives: string[];
  /** What the query language writes instead of a refused SQL habit, as the server worded it. */
  hint: string | null;
  /** The hint points at SQL mode: the query language has no form for what was written. */
  suggestsSql: boolean;
  /** What was sent — a location is an offset into this, not into whatever the editor holds now. */
  text: string;
  lang: QueryLang;
}

/** The fields of `ApiError` this reads, structurally, so the module stays free of `api.ts`. */
interface ApiErrorLike {
  kind?: string;
  status?: number;
  errorCode?: string | null;
  correlationId?: string | null;
  problem?: ProblemDetail | null;
  message?: string;
}

/**
 * The structured half of an `INVALID_OQL` refusal (W-B2), off the 422 body's `data`. Every value
 * is a string on the wire; a malformed one is dropped rather than trusted.
 */
export function oqlErrorDetail(problem: ProblemDetail | null | undefined): OqlErrorDetail {
  const data = (problem?.data ?? {}) as Record<string, unknown>;
  const str = (k: string) => (typeof data[k] === 'string' ? (data[k] as string) : undefined);
  const stage = str('stage');
  return {
    stage: stage === 'parse' || stage === 'lower' || stage === 'plan' ? stage : undefined,
    position: str('position'),
    line: str('line'),
    column: str('column'),
    token: str('token'),
    alternatives: str('alternatives'),
    hint: str('hint'),
    sqlMode: str('sqlMode'),
  };
}

function parseAlternatives(raw: string | undefined): string[] {
  return (wireList<unknown>(raw) ?? []).filter((a): a is string => typeof a === 'string');
}

/** Edit distance, case-insensitive — only to order suggestions, never to decide what is valid. */
function distance(a: string, b: string): number {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[y.length];
}

/** The server's alternatives, closest to the refused name first, at most `max`. */
export function rankAlternatives(token: string | null, alternatives: string[], max = 5): string[] {
  const unique = [...new Set(alternatives)];
  if (!token) return unique.slice(0, max);
  return unique
    .map((a, i) => ({ a, i, d: distance(token, a) }))
    .sort((p, q) => p.d - q.d || p.i - q.i)
    .slice(0, max)
    .map((p) => p.a);
}

/**
 * Where an `INVALID_OQL` points, as an offset range into `text`: the parser's position (W-B2 —
 * an offset into the text as sent), widened to the token there; else the refused name, found in
 * the text. Null when neither is known.
 */
export function oqlFailureSpan(text: string, detail: OqlErrorDetail): { from: number; to: number } | null {
  if (detail.position !== undefined && /^\d+$/.test(detail.position)) {
    const at = Math.min(Number(detail.position), text.length);
    return { from: at, to: Math.max(at, wordEnd(text, at)) };
  }
  if (detail.token) return locateName(text, detail.token);
  return null;
}

function oqlKind(detail: OqlErrorDetail, message: string): FailureKind {
  if (detail.stage === 'parse') return 'syntax';
  // W-B8's hop refusal is a planner one, but what it says is the lowering's "not in FROM".
  if (/not in (the )?FROM/i.test(message)) return 'not-in-path';
  if (/^(Unknown |Ambiguous )|has no property/.test(message)) return 'unknown-name';
  if (detail.stage === 'lower') return 'not-in-path';
  return 'refused';
}

const HEADINGS: Record<FailureKind, string> = {
  syntax: 'Syntax error',
  'unknown-name': 'Unknown name',
  'not-in-path': 'Not in the FROM path',
  refused: 'The query was refused',
  'no-schema': 'No schema promoted',
  'no-project': 'No project chosen',
  'sql-rejected': 'SQL rejected',
  execution: 'Execution failed',
  timeout: 'No answer',
  network: 'Could not reach Aran',
  'signed-out': 'Signed out',
  forbidden: 'Not allowed',
  licence: 'License limit reached',
  server: 'Aran hit an unexpected error',
};

/**
 * Read a caught failure of a Run or Explain.
 *
 * `deadlineSeconds` names the client deadline the request had, so a timeout's heading states it
 * ("No answer after 150 s") instead of a number that could drift from `http.ts`'s table.
 */
export function queryFailureOf(
  error: unknown,
  sent: { text: string; lang: QueryLang },
  deadlineSeconds: number,
): QueryFailure {
  const e = (error ?? {}) as ApiErrorLike;
  const message = typeof e.message === 'string' && e.message ? e.message : 'The query failed.';
  const errorCode = e.errorCode ?? e.problem?.errorCode ?? null;
  let kind: FailureKind;
  let span: QueryFailure['span'] = null;
  let token: string | null = null;
  let alternatives: string[] = [];
  let hint: string | null = null;
  let suggestsSql = false;

  if (errorCode === 'INVALID_OQL') {
    const detail = oqlErrorDetail(e.problem);
    kind = oqlKind(detail, message);
    span = oqlFailureSpan(sent.text, detail);
    token = detail.token ?? null;
    alternatives = rankAlternatives(token, parseAlternatives(detail.alternatives));
    hint = detail.hint || null;
    suggestsSql = hint !== null && detail.sqlMode === 'true';
  } else if (errorCode === 'NO_SCHEMA') kind = 'no-schema';
  else if (errorCode === 'INVALID_SQL') kind = 'sql-rejected';
  else if (errorCode === 'QUERY_ENGINE_ERROR') kind = 'execution';
  else if (e.kind === 'no-project') kind = 'no-project';
  else if (e.kind === 'timeout') kind = 'timeout';
  else if (e.kind === 'network') kind = 'network';
  else if (e.kind === 'unauthenticated') kind = 'signed-out';
  else if (e.kind === 'forbidden') kind = 'forbidden';
  else if (e.kind === 'licence') kind = 'licence';
  else if (e.kind === 'server') kind = 'server';
  else kind = 'refused';

  const where = span ? lineColOf(sent.text, span.from) : null;
  // A reference only where the user cannot explain the failure themselves — a fault, an engine
  // failure, a request nobody answered (the `errorReference` rule of lib/errors.ts, J8-F4).
  const quotable: FailureKind[] = ['execution', 'server', 'timeout', 'network'];
  return {
    kind,
    // A neighbour that is down is a server-side failure, but not an unexpected one: the sentence
    // under it says to try again shortly, which "unexpected error" above it would contradict.
    heading: kind === 'timeout' ? `No answer after ${deadlineSeconds} s`
      : errorCode === 'DEPENDENCY_UNAVAILABLE' ? 'A service Aran needs is not reachable'
        : HEADINGS[kind],
    message,
    errorCode,
    reference: quotable.includes(kind) ? e.correlationId ?? null : null,
    span,
    line: where?.line ?? null,
    column: where?.column ?? null,
    token,
    alternatives,
    hint,
    suggestsSql,
    text: sent.text,
    lang: sent.lang,
  };
}

/**
 * The server's words and the hint as two lines. The hint is taken off the end of the message only
 * when the message ends with it, so the card never drops a word the server sent.
 */
export function failureMessageAndHint(failure: QueryFailure): { message: string; hint: string | null } {
  const hint = failure.hint ?? null;
  if (hint && failure.message.endsWith(` ${hint}`)) {
    return { message: failure.message.slice(0, -(hint.length + 1)), hint };
  }
  return { message: failure.message, hint };
}

/** Said in a SQL tab's schema list, and when a statement there names a product. */
export const PRODUCTS_NOT_IN_SQL_TAB = 'Data products are not readable in a SQL tab: read one on its Preview tab or over JDBC.';

/**
 * What a SQL tab's statement could not read, in words the engine's catalog error does not have:
 * the tab reads only the tables its schema list shows, so a dataset outside the active schema and
 * every data product fail with an error that names neither cause.
 */
export function sqlTableNote(failure: QueryFailure): string | null {
  if (failure.lang !== 'sql' || failure.kind !== 'execution') return null;
  if (/schema "products" does not exist/.test(failure.message)) return PRODUCTS_NOT_IN_SQL_TAB;
  const table = /Catalog Error: Table with name (\S+?) does not exist/.exec(failure.message);
  if (!table) return null;
  return `There is no table ${table[1]} here. A SQL tab reads the source tables and int_ views listed under Schema; `
    + 'a dataset is listed there once it is enrolled, and the schema rebuilt and promoted, on Alignments.';
}
