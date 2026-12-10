import { OQL_KEYWORDS } from './oqlKeywords';
import type { QueryFailure } from './queryFailure';

/**
 * check-oql's refusals as findings in the text, and how a suggested name is written into it —
 * free of CodeMirror on purpose, so the worksheet shell can use them without pulling the editor's
 * chunk into its own (UI Tier B0's condition 1: the editor is a lazy chunk of its own).
 */

const KEYWORDS = new Set(OQL_KEYWORDS);
const BARE = /^[A-Za-z_]\w*$/;

/**
 * A name as the editor writes it: bare when OQL reads it as a name wherever it stands, else
 * double-quoted with `""` for a quote (audit §4.3 S3: "names that are not bare identifiers insert
 * quoted"). A keyword-spelled name is quoted too — keywords are contextual in OQL, so bare it is a
 * name in some positions and a clause in others, and a quoted name is a name everywhere.
 */
export function oqlName(name: string): string {
  return BARE.test(name) && !KEYWORDS.has(name.toUpperCase()) ? name : `"${name.replace(/"/g, '""')}"`;
}

/** A did-you-mean replacement for a finding: the text to put over the finding's span. */
export interface QuickFix {
  label: string;
  insert: string;
}

/**
 * One check-oql finding — a span of the text that was checked, a severity, the server's message
 * verbatim, and the did-you-mean replacements. The editor draws it (a squiggle, a gutter mark, the
 * fixes as actions); the status bar lists it under `oql-diagnostic`. Never `oql-error`: that id is
 * a Run's or an Explain's failure.
 */
export interface CheckFinding {
  from: number;
  to: number;
  severity: 'error' | 'warning' | 'info';
  heading: string;
  message: string;
  line: number | null;
  column: number | null;
  fixes: QuickFix[];
}

/** The failure kinds that are about the text — anything else says nothing about the query. */
export const TEXT_FAILURES: ReadonlyArray<QueryFailure['kind']> = ['syntax', 'unknown-name', 'not-in-path', 'refused'];

/**
 * check-oql's refusal as findings. A refusal the server located (a parse position, or the name it
 * refused) is one finding at that span; one it did not locate says nothing in the editor — the
 * status bar still reports it. A refusal that is not about the text (no schema, no connection)
 * is no finding at all: nothing in the query is wrong.
 */
export function checkFindings(failure: QueryFailure): CheckFinding[] {
  if (!TEXT_FAILURES.includes(failure.kind) || !failure.span) return [];
  const fixes = failure.span.to > failure.span.from
    ? failure.alternatives.map((a) => ({ label: a, insert: oqlName(a) }))
    : [];
  return [{
    from: failure.span.from,
    to: failure.span.to,
    severity: 'error',
    heading: failure.heading,
    message: failure.message,
    line: failure.line,
    column: failure.column,
    fixes,
  }];
}
