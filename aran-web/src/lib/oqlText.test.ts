import { describe, expect, it } from 'vitest';
import {
  formatOql, fromPathBefore, jdbcGraphStatement, lineColOf, locateName, pythonSnippet, statementAt,
  tokenizeOql, wordEnd,
} from './oqlText';

/** The non-blank tokens, which is everything a query means (OQL is whitespace-insensitive). */
const meaning = (q: string) => tokenizeOql(q).filter((t) => t.kind !== 'ws').map((t) => `${t.kind}:${t.text}`);

const QUERIES = [
  'SELECT IPaper.title FROM IPaper',
  "SELECT IPaper.title, Int_researchers.name FROM IPaper -[hasAuthor]-> Int_researchers WHERE Int_researchers.name = 'O''Brien' AND IPaper.\"first-name\" = 'x;y'",
  'SELECT Paper.venue, COUNT(*) AS n FROM Paper GROUP BY Paper.venue HAVING COUNT(*) > 5 ORDER BY n DESC LIMIT 10',
  'select a.x from a -[p]-> b -[q]-> c where a.x = 1 or b.y is not null',
  'SELECT Order.from FROM Order WHERE Order.from = -5',
  'SELECT DISTINCT P.* FROM P ORDER BY P.limit ASC',
  'SELECT A.x FROM A -[p] -> B',
];

describe('tokenizeOql — lexical only, and lossless', () => {
  it('concatenating the tokens gives the text back, whatever it holds', () => {
    for (const q of [...QUERIES, "SELECT 'unclosed", 'SELECT "half', '', '  \n ;; ']) {
      expect(tokenizeOql(q).map((t) => t.text).join('')).toBe(q);
    }
  });

  it("reads '' inside a string and \"\" inside a quoted name as escapes, not ends", () => {
    const kinds = tokenizeOql("'O''Brien' \"a\"\"b\"").filter((t) => t.kind !== 'ws');
    expect(kinds.map((t) => [t.kind, t.text])).toEqual([['string', "'O''Brien'"], ['quoted', '"a""b"']]);
  });

  it('keeps a minus after an operator with its number — the server lexes `= -5` that way', () => {
    expect(meaning('WHERE A.x = -5')).toContain('number:-5');
    expect(meaning('FROM A -[p]-> B')).toContain('hopOpen:-[');
  });
});

describe('statementAt — "Run statement at cursor"', () => {
  const text = "SELECT A.x FROM A;\nSELECT B.y FROM B WHERE B.y = 'a;b';\n\nSELECT C.z FROM C";

  it('returns the statement the caret is in, trimmed, with its offsets', () => {
    const second = statementAt(text, text.indexOf('B.y ='));
    expect(second?.text).toBe("SELECT B.y FROM B WHERE B.y = 'a;b'");
    expect(text.slice(second!.from, second!.to)).toBe(second!.text);
    expect(statementAt(text, text.length)?.text).toBe('SELECT C.z FROM C');
  });

  it('never splits on a ; inside a string literal', () => {
    expect(statementAt(text, text.indexOf("'a;b'") + 2)?.text).toContain("'a;b'");
  });

  it('a caret right after a ; or on a blank statement means the statement before it', () => {
    expect(statementAt(text, text.indexOf(';') + 1)?.text).toBe('SELECT A.x FROM A');
    expect(statementAt(text, text.indexOf('\n\n') + 1)?.text).toBe("SELECT B.y FROM B WHERE B.y = 'a;b'");
  });

  it('is null when there is nothing to run', () => {
    expect(statementAt('  ;\n; ', 2)).toBeNull();
    expect(statementAt('', 0)).toBeNull();
  });
});

describe('locations', () => {
  it('lineColOf counts 1-based lines and columns, as the server reports them (W-B2)', () => {
    const text = 'SELECT A.x\nFROM A\nWHERE A.x =';
    expect(lineColOf(text, 0)).toEqual({ line: 1, column: 1 });
    expect(lineColOf(text, text.indexOf('WHERE'))).toEqual({ line: 3, column: 1 });
    expect(lineColOf(text, text.length)).toEqual({ line: 3, column: 12 });
  });

  it('locateName finds a refused name bare or quoted, never inside a string', () => {
    const text = "SELECT Paper.title FROM Paper WHERE Paper.title = 'Paper'";
    expect(locateName(text, 'Paper')).toEqual({ from: 7, to: 12 });
    expect(locateName('SELECT "first-name" FROM X', 'first-name')).toEqual({ from: 7, to: 19 });
    expect(locateName("SELECT A.x FROM A WHERE A.x = 'Nope'", 'Nope')).toBeNull();
  });

  it('wordEnd widens a position to the token it points at', () => {
    expect(wordEnd('SELECT Paper.title', 7)).toBe(12);
    expect(wordEnd('SELECT', 6)).toBe(6);
  });
});

describe('fromPathBefore — the classes a hop may start from', () => {
  it('reads the path written so far, quoted names unquoted', () => {
    expect(fromPathBefore('SELECT A.x FROM A -[p]-> "B c" -[', 33)).toEqual(['A', 'B c']);
    expect(fromPathBefore('SELECT A.x FROM A -[', 20)).toEqual(['A']);
  });

  it('knows a class called Where is a name after FROM, and stops at a real WHERE', () => {
    expect(fromPathBefore('SELECT Where.x FROM Where -[', 28)).toEqual(['Where']);
    const q = 'SELECT A.x FROM A -[p]-> B WHERE A.x = 1 AND ';
    expect(fromPathBefore(q, q.length)).toEqual(['A', 'B']);
  });

  it('is empty before any FROM, and does not reach back past a ;', () => {
    expect(fromPathBefore('SELECT A.', 9)).toEqual([]);
    expect(fromPathBefore('SELECT A.x FROM A; SELECT B.', 28)).toEqual([]);
  });
});

describe('formatOql — whitespace only', () => {
  it('never changes a token: the formatted query means what the typed one meant', () => {
    for (const q of QUERIES) {
      expect(meaning(formatOql(q)), q).toEqual(meaning(q));
    }
  });

  it('puts each clause on its own line and indents AND/OR and a multi-hop path', () => {
    expect(formatOql('select a.x from a -[p]-> b -[q]-> c where a.x = 1 or b.y is not null')).toBe(
      'select a.x\nfrom a\n  -[p]-> b\n  -[q]-> c\nwhere a.x = 1\n  or b.y is not null',
    );
    expect(formatOql('SELECT  P.venue ,COUNT( * )  AS n FROM P GROUP BY P.venue ORDER BY n DESC LIMIT 10')).toBe(
      'SELECT P.venue, COUNT(*) AS n\nFROM P\nGROUP BY P.venue\nORDER BY n DESC\nLIMIT 10',
    );
  });

  it('leaves a keyword-spelled name alone: contextual keywords are names in name positions', () => {
    expect(formatOql('SELECT Order.from FROM Order ORDER BY Order.from')).toBe(
      'SELECT Order.from\nFROM Order\nORDER BY Order.from',
    );
  });

  it('is idempotent, and leaves text with an unclosed quote exactly as it was', () => {
    for (const q of QUERIES) expect(formatOql(formatOql(q))).toBe(formatOql(q));
    expect(formatOql("SELECT A.x   FROM A WHERE A.x = 'open")).toBe("SELECT A.x   FROM A WHERE A.x = 'open");
  });
});

describe('snippets for the ⋯ menu', () => {
  it('JDBC: qualifies a class called products or sources with graph., and nothing else (S10-2)', () => {
    expect(jdbcGraphStatement('SELECT products.price FROM products')).toBe(
      'SELECT graph.products.price FROM graph.products',
    );
    expect(jdbcGraphStatement("SELECT A.products FROM A -[p]-> Sources WHERE A.products = 'products.x'")).toBe(
      "SELECT A.products FROM A -[p]-> graph.Sources WHERE A.products = 'products.x'",
    );
    expect(jdbcGraphStatement('SELECT IPaper.title FROM IPaper')).toBe('SELECT IPaper.title FROM IPaper');
  });

  it('Python: aran_client reading its URL and token from the environment, the query verbatim', () => {
    const py = pythonSnippet('SELECT A.x\nFROM A\n');
    expect(py).toContain('import aran_client as aran');
    expect(py).toContain('aran.connect()');
    expect(py).toContain('df = aran.query("""SELECT A.x\nFROM A""")');
    expect(py).not.toMatch(/aran_pat_/);
    // A backslash cannot sit verbatim in a plain triple-quoted literal: escaped instead.
    expect(pythonSnippet("SELECT A.x FROM A WHERE A.x = 'a\\b'")).toContain(`aran.query(${JSON.stringify("SELECT A.x FROM A WHERE A.x = 'a\\b'")})`);
  });

  it('Python: names the project by its handle, or by its id and says why when it has none', () => {
    const named = pythonSnippet('SELECT A.x FROM A', { id: 'p-1', handle: 'research' });
    expect(named).toContain('aran.connect(project_id="research")');
    expect(named).not.toContain('handle yet');
    const unnamed = pythonSnippet('SELECT A.x FROM A', { id: 'p-1' });
    expect(unnamed).toContain('aran.connect(project_id="p-1")');
    expect(unnamed).toContain('has not given the project a handle yet');
  });
});
