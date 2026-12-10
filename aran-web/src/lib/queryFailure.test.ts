import { describe, expect, it } from 'vitest';
import { failureMessageAndHint, queryFailureOf, rankAlternatives, sqlTableNote } from './queryFailure';

/** An `ApiError` as `invokeQueryEngine` throws it: the 422 OperatorResult parked in `problem`. */
function refusal(errorCode: string, errorMessage: string, data?: Record<string, string>, extra: object = {}) {
  return Object.assign(new Error(errorMessage), {
    name: 'ApiError', status: 422, kind: 'invalid', errorCode, correlationId: 'corr-1',
    problem: { errorCode, errorMessage, data }, ...extra,
  });
}

const sent = (text: string) => ({ text, lang: 'oql' as const });

describe('queryFailureOf — the error card of audit §4.3 S5 (J5-F15)', () => {
  it('a parse error: "Syntax error", line and column from W-B2, the message verbatim', () => {
    const text = 'SELECT A.x\nFROM A\nWHERE A.x =';
    const f = queryFailureOf(
      refusal('INVALID_OQL', 'Expected literal at position 29, got the end of the query',
        { stage: 'parse', position: '29', line: '3', column: '12' }),
      sent(text), 150,
    );
    expect(f.kind).toBe('syntax');
    expect(f.heading).toBe('Syntax error');
    expect(f.message).toBe('Expected literal at position 29, got the end of the query');
    expect([f.line, f.column]).toEqual([3, 12]);
    expect(f.span).toEqual({ from: 29, to: 29 });
    // A domain refusal already says what happened: no reference to quote.
    expect(f.reference).toBeNull();
  });

  it('an unknown class: "Unknown name", located in the text, alternatives closest first', () => {
    const text = 'SELECT Paper.title\nFROM Paper';
    const f = queryFailureOf(
      refusal('INVALID_OQL', "Unknown class 'Paper'. Available: Int_researchers, IPaper",
        { stage: 'plan', token: 'Paper', alternatives: JSON.stringify(['Int_researchers', 'IPaper']) }),
      sent(text), 150,
    );
    expect(f.kind).toBe('unknown-name');
    expect(f.token).toBe('Paper');
    expect(f.alternatives).toEqual(['IPaper', 'Int_researchers']);
    expect(f.span).toEqual({ from: 7, to: 12 });
    expect([f.line, f.column]).toEqual([1, 8]);
  });

  it("W-B8's hop refusal and a lowering refusal read as \"Not in the FROM path\"", () => {
    const hop = queryFailureOf(
      refusal('INVALID_OQL', "Join property 'locatedIn' connects Venue → Country, but 'Venue' is not in the FROM path before 'Country'.",
        { stage: 'plan', token: 'locatedIn' }),
      sent('SELECT P.t FROM P -[locatedIn]-> Country'), 150,
    );
    expect(hop.kind).toBe('not-in-path');
    expect(hop.span).not.toBeNull();
    const lower = queryFailureOf(
      refusal('INVALID_OQL', "class 'X' in ORDER BY is not in FROM; known: [P]", { stage: 'lower', token: 'X' }),
      sent('SELECT P.t FROM P ORDER BY X.y'), 150,
    );
    expect(lower.kind).toBe('not-in-path');
  });

  it('the other planner refusals keep their own words under a neutral heading', () => {
    const f = queryFailureOf(
      refusal('INVALID_OQL', 'HAVING needs an aggregate or GROUP BY — without one the filter has no groups', { stage: 'plan' }),
      sent('SELECT P.t FROM P HAVING COUNT(*) > 1'), 150,
    );
    expect(f.kind).toBe('refused');
    expect(f.heading).toBe('The query was refused');
    expect(f.span).toBeNull();
  });

  it('by errorCode: no schema, SQL rejected, and an engine failure — which carries its reference', () => {
    expect(queryFailureOf(refusal('NO_SCHEMA', 'No active global schema'), sent('x'), 150).heading).toBe('No schema promoted');
    expect(queryFailureOf(refusal('INVALID_SQL', 'only SELECT'), { text: 'DROP x', lang: 'sql' }, 150).kind).toBe('sql-rejected');
    const exec = queryFailureOf(refusal('QUERY_ENGINE_ERROR', 'Conversion Error'), sent('x'), 150);
    expect(exec.heading).toBe('Execution failed');
    expect(exec.reference).toBe('corr-1');
  });

  it('a client deadline names itself, with the reference to find the request in the server log', () => {
    const timeout = Object.assign(new Error('Aran did not answer within 150 s.'), { kind: 'timeout', correlationId: 'corr-9', problem: null });
    const f = queryFailureOf(timeout, sent('SELECT A.x FROM A'), 150);
    expect(f.heading).toBe('No answer after 150 s');
    expect(f.reference).toBe('corr-9');
  });

  it('a service that is down keeps its sentence and is not headed as an unexpected error', () => {
    const sentence = 'The graph store is not reachable right now. Try again shortly; if it keeps happening, whoever runs this server needs to look at it.';
    const down = Object.assign(new Error(sentence), {
      name: 'ApiError', status: 503, kind: 'server', errorCode: 'DEPENDENCY_UNAVAILABLE', correlationId: 'corr-5',
      problem: { status: 503, detail: sentence, errorCode: 'DEPENDENCY_UNAVAILABLE', component: 'GRAPH_STORE' },
    });
    const f = queryFailureOf(down, sent('SELECT A.x FROM A'), 150);
    expect(f.heading).toBe('A service Aran needs is not reachable');
    expect(f.message).toBe(sentence);
    expect(f.reference).toBe('corr-5');
  });

  it('a refused SQL habit: the hint and whether it points at SQL mode, with the message kept whole', () => {
    const said = "Expected a comparison operator at position 48, got 'LIKE'";
    const hint = 'OQL has no LIKE: it compares with =, <>, <, <=, > and >=. To match a pattern, use SQL mode.';
    const f = queryFailureOf(
      refusal('INVALID_OQL', `${said}. ${hint}`, { stage: 'parse', position: '48', hint, sqlMode: 'true' }),
      sent("SELECT P.t FROM P WHERE P.title LIKE 'a%'"), 150,
    );
    expect(f.kind).toBe('syntax');
    expect(f.hint).toBe(hint);
    expect(f.suggestsSql).toBe(true);
    // The squiggle and the status bar read `message`: it keeps the hint.
    expect(f.message).toBe(`${said}. ${hint}`);
    expect(failureMessageAndHint(f)).toEqual({ message: `${said}.`, hint });

    const alias = queryFailureOf(
      refusal('INVALID_OQL', 'Expected the end of the query at position 26, got \'p\'. OQL has no table aliases.',
        { stage: 'parse', hint: 'OQL has no table aliases.', sqlMode: 'false' }),
      sent('SELECT p.t FROM P p'), 150,
    );
    expect(alias.suggestsSql).toBe(false);
  });

  it('a message that does not end with its hint is shown whole, and a refusal without one has none', () => {
    const odd = queryFailureOf(
      refusal('INVALID_OQL', 'Some other words', { stage: 'parse', hint: 'A hint.', sqlMode: 'yes' }),
      sent('x'), 150,
    );
    expect(odd.suggestsSql).toBe(false);
    expect(failureMessageAndHint(odd)).toEqual({ message: 'Some other words', hint: 'A hint.' });

    const plain = queryFailureOf(refusal('INVALID_OQL', 'Expected FROM', { stage: 'parse' }), sent('x'), 150);
    expect(plain.hint).toBeNull();
    expect(plain.suggestsSql).toBe(false);
    expect(failureMessageAndHint(plain)).toEqual({ message: 'Expected FROM', hint: null });
  });

  it('a failure the server did not anticipate reads as one: its sentence as sent, the reference apart to copy', () => {
    const sentence = 'The operation failed on the server. Trying again may work; if it keeps failing, give your administrator this reference: corr-8.';
    const failed = Object.assign(new Error(sentence), {
      name: 'ApiError', status: 500, kind: 'server', errorCode: 'OPERATOR_EXECUTION_FAILURE', correlationId: 'corr-8',
      problem: { errorCode: 'OPERATOR_EXECUTION_FAILURE', errorMessage: sentence },
    });
    const f = queryFailureOf(failed, sent('SELECT A.x FROM A'), 150);
    expect(f.kind).toBe('server');
    expect(f.heading).toBe('Aran hit an unexpected error');
    expect(f.message).toBe(sentence);
    expect(f.reference).toBe('corr-8');
  });

  it('a stale or malformed detail is ignored rather than trusted', () => {
    const f = queryFailureOf(
      refusal('INVALID_OQL', 'Expected FROM', { stage: 'nonsense', position: 'x', alternatives: '{not json' }),
      sent('SELECT A.x'), 150,
    );
    expect(f.kind).toBe('refused');
    expect(f.span).toBeNull();
    expect(f.alternatives).toEqual([]);
  });
});

describe('rankAlternatives', () => {
  it('orders by closeness to the refused name, keeps server order on ties, caps the list', () => {
    expect(rankAlternatives('titel', ['year', 'title', 'venue'])).toEqual(['title', 'year', 'venue']);
    expect(rankAlternatives(null, ['a', 'b', 'a'], 5)).toEqual(['a', 'b']);
    expect(rankAlternatives('x', Array.from({ length: 9 }, (_, i) => `n${i}`))).toHaveLength(5);
  });
});

describe('sqlTableNote — a SQL tab that names a table it cannot read', () => {
  const failed = (message: string, lang: 'oql' | 'sql' = 'sql') =>
    queryFailureOf(refusal('QUERY_ENGINE_ERROR', message), { text: 'SELECT 1', lang }, 150);

  it('an unknown table says what a SQL tab reads and how a dataset gets there', () => {
    expect(sqlTableNote(failed('Query execution failed: Catalog Error: Table with name affiliations does not exist!\n\nLINE 1: SELECT * FROM affiliations')))
      .toBe('There is no table affiliations here. A SQL tab reads the source tables and int_ views listed under Schema; '
        + 'a dataset is listed there once it is enrolled, and the schema rebuilt and promoted, on Alignments.');
  });

  it('a data product says it is read elsewhere', () => {
    expect(sqlTableNote(failed('Query execution failed: Catalog Error: Table with name "products.x" does not exist because schema "products" does not exist.')))
      .toBe('Data products are not readable in a SQL tab: read one on its Preview tab or over JDBC.');
  });

  it('says nothing for another failure, or for the query language', () => {
    expect(sqlTableNote(failed('Query execution failed: Binder Error: Referenced column "x" not found'))).toBeNull();
    expect(sqlTableNote(failed('Query execution failed: Catalog Error: Table with name a does not exist!', 'oql'))).toBeNull();
  });
});
