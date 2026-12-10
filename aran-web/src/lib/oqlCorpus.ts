import type { QueryCatalog } from '../services/types';
import { buildOql, type BuildState, type MappedEdge } from './workbenchModel';
import { oqlName } from './oqlFindings';
import { formatOql } from './oqlText';
import { startExamples } from './workbenchExamples';
import { pathStatement, shortestPath } from './schemaPath';

/**
 * Every OQL statement the UI writes — the blank tab's examples, the builder, Format, a name
 * written by a completion or a did-you-mean, and the schema map's path tool — generated over
 * catalogs with awkward names, for the
 * query engine's parser to read (`FrontendOqlCorpusTest`, the `E2eOqlCorpusTest` precedent). The
 * browser has no OQL grammar of its own (D6): this is how "what the frontend writes parses, and
 * names what it meant" is checked against the one grammar there is.
 *
 * The generated list is checked in as `oqlCorpus.generated.json` and compared by
 * `oqlCorpus.test.ts`; a generator change that alters a statement fails there until the file is
 * regenerated (`UPDATE_OQL_CORPUS=1 npx vitest run src/lib/oqlCorpus.test.ts`) — and then fails
 * the Java test if the new statement does not parse.
 */

export interface CorpusEntry {
  /** Which UI path wrote it. */
  source: string;
  oql: string;
  /** The class names the writer meant, unquoted — the parse must name exactly these. */
  classes: string[];
}

function catalogOf(
  classes: Array<{ name: string; props: string[]; rows?: number; table?: string }>,
  joins: Array<{ name: string; left: string; right: string }>,
): QueryCatalog {
  return {
    empty: false,
    schemaVersionId: 'v1',
    versionNumber: 1,
    classes: classes.map((c) => ({
      iri: `urn:x:${c.name}`,
      name: c.name,
      intView: `int_${c.name.replace(/[^A-Za-z0-9_]/g, '_')}`,
      rowCount: c.rows ?? 0,
      enforcedConstraintCount: 0,
      sources: [{
        datasetId: `ds-${c.name}`,
        wrapperSql: '',
        intView: `int_${c.name}`,
        rowCount: c.rows ?? 0,
        sourceTable: c.table,
        columns: c.props.map((p) => ({ global: `urn:x:${p}`, globalName: p, source: `urn:s:${p}` })),
      }],
    })),
    joinProperties: joins.map((j) => ({
      iri: `urn:x:${j.name}`, name: j.name, leftClass: j.left, rightClass: j.right, leftCol: 'urn:x:l', rightCol: 'urn:x:r',
    })),
    objectProperties: [],
  };
}

/** The demo scenario's shape, and one where every name needs care. */
const CATALOGS: Record<string, QueryCatalog> = {
  plain: catalogOf(
    [
      { name: 'IPaper', props: ['title', 'year', 'venue'], rows: 55, table: 'acm_papers' },
      { name: 'Int_researchers', props: ['full_name', 'affiliation'], rows: 20 },
    ],
    [{ name: 'hasAuthor', left: 'IPaper', right: 'Int_researchers' }],
  ),
  awkward: catalogOf(
    [
      { name: 'Order', props: ['select', 'first-name', 'total'], rows: 9 },
      { name: 'my class', props: ['from', 'a"quote'], rows: 3 },
    ],
    [{ name: 'placed by', left: 'Order', right: 'my class' }],
  ),
  /** B3's three-class chain: a path walks hasAffiliation against its declared direction (W-B8). */
  chain: catalogOf(
    [
      { name: 'Int_acm', props: ['title'], rows: 40 },
      { name: 'Int_researchers', props: ['full_name', 'affiliation_ref'], rows: 20 },
      { name: 'Int_affiliations', props: ['country'], rows: 2 },
    ],
    [
      { name: 'hasAuthor', left: 'Int_acm', right: 'Int_researchers' },
      { name: 'hasAffiliation', left: 'Int_researchers', right: 'Int_affiliations' },
    ],
  ),
};

function edge(name: string, from: string, to: string): MappedEdge {
  return { name, from, to, _key: `${from}.${name}.${to}#0` };
}

const EMPTY: Required<BuildState> = {
  from: '', classes: {}, fields: {}, joins: [], filters: [], orders: [], distinct: false, aggregates: {}, having: [], countAll: false,
};

/** Builder states that exercise every clause the builder writes, over plain and awkward names. */
function builderStates(): Array<{ name: string; state: Required<BuildState>; classes: string[] }> {
  return [
    { name: 'one class, every property', classes: ['IPaper'], state: { ...EMPTY, classes: { IPaper: true } } },
    {
      name: 'a join, picked fields, OR-groups with an escaped quote, DISTINCT, ORDER BY',
      classes: ['IPaper', 'Int_researchers'],
      state: {
        ...EMPTY,
        classes: { IPaper: true, Int_researchers: true },
        fields: { 'IPaper.title': true, 'Int_researchers.full_name': true },
        joins: [edge('hasAuthor', 'IPaper', 'Int_researchers')],
        filters: [
          { id: 'f1', cls: 'Int_researchers', field: 'affiliation', type: 'string', op: '=', value: "O'Brien Lab" },
          { id: 'f2', cls: 'IPaper', field: 'year', type: 'integer', op: '>=', value: 2023 },
          { id: 'f3', cls: 'IPaper', field: 'venue', type: 'string', op: 'IS NULL', value: null, or: true },
        ],
        orders: [{ id: 'o1', cls: 'IPaper', field: 'title', dir: 'ASC' }],
        distinct: true,
      },
    },
    {
      name: 'an aggregate per group, COUNT(*) AS n, HAVING and ORDER BY an alias',
      classes: ['IPaper'],
      state: {
        ...EMPTY,
        classes: { IPaper: true },
        fields: { 'IPaper.venue': true, 'IPaper.year': true },
        aggregates: { 'IPaper.year': 'MAX' },
        countAll: true,
        having: [{ id: 'h1', fn: 'COUNT', field: null, op: '>', value: '5' }],
        orders: [{ id: 'o1', cls: 'IPaper', field: '', dir: 'DESC', alias: 'n' }],
      },
    },
    {
      name: 'typed literals: a date, a date-time from a picker, a boolean, a decimal',
      classes: ['IPaper'],
      state: {
        ...EMPTY,
        from: 'IPaper',
        classes: { IPaper: true },
        fields: { 'IPaper.title': true },
        filters: [
          { id: 'f1', cls: 'IPaper', field: 'published', type: 'date', op: '>=', value: '2024-03-01' },
          { id: 'f2', cls: 'IPaper', field: 'indexed_at', type: 'datetime', op: '<', value: '2024-03-01T09:30' },
          { id: 'f3', cls: 'IPaper', field: 'open_access', type: 'boolean', op: '=', value: 'true', or: true },
          { id: 'f4', cls: 'IPaper', field: 'score', type: 'decimal', op: '>', value: '9.5' },
        ],
      },
    },
    {
      name: 'a star path from its anchor, one hop against its property\'s direction (W-B8)',
      classes: ['Int_researchers', 'Int_acm', 'Int_affiliations'],
      state: {
        ...EMPTY,
        from: 'Int_researchers',
        classes: { Int_researchers: true, Int_acm: true, Int_affiliations: true },
        joins: [edge('hasAuthor', 'Int_researchers', 'Int_acm'), edge('hasAffiliation', 'Int_researchers', 'Int_affiliations')],
        countAll: true,
        fields: { 'Int_affiliations.country': true },
        orders: [{ id: 'o1', cls: '', field: '', dir: 'DESC', alias: 'n' }],
      },
    },
    {
      name: 'awkward names: keyword-spelled, dashed, spaced and quoted',
      classes: ['Order', 'my class'],
      state: {
        ...EMPTY,
        classes: { Order: true, 'my class': true },
        fields: { 'Order.first-name': true, 'Order.select': true, 'my class.a"quote': true },
        joins: [edge('placed by', 'Order', 'my class')],
        filters: [{ id: 'f1', cls: 'Order', field: 'total', type: 'integer', op: '<', value: 10 }],
      },
    },
  ];
}

export function generatedOqlCorpus(): CorpusEntry[] {
  const out: CorpusEntry[] = [];
  const add = (source: string, oql: string, classes: string[]) => {
    out.push({ source, oql, classes });
    const formatted = formatOql(oql);
    if (formatted !== oql) out.push({ source: `${source} → Format`, oql: formatted, classes });
  };

  for (const [name, catalog] of Object.entries(CATALOGS)) {
    for (const ex of startExamples(catalog, 'oql')) {
      const classes = catalog.classes.map((c) => c.name).filter((c) => ex.text.includes(oqlName(c)));
      add(`start example (${name}): ${ex.title}`, ex.text, classes);
    }
    // What a completion or a did-you-mean writes: each class and property name, as written.
    for (const cls of catalog.classes) {
      for (const col of cls.sources[0].columns) {
        add(`completion (${name}): ${cls.name}.${col.globalName}`,
          `SELECT ${oqlName(cls.name)}.${oqlName(col.globalName)} FROM ${oqlName(cls.name)}`, [cls.name]);
      }
    }
    for (const jp of catalog.joinProperties) {
      add(`completion (${name}): -[${jp.name}]->`,
        `SELECT ${oqlName(jp.leftClass)}.* FROM ${oqlName(jp.leftClass)} -[${oqlName(jp.name)}]-> ${oqlName(jp.rightClass)}`,
        [jp.leftClass, jp.rightClass]);
    }
  }
  // The schema map's path tool: every ordered pair of classes with a path between them.
  for (const [name, catalog] of Object.entries(CATALOGS)) {
    for (const a of catalog.classes) {
      for (const b of catalog.classes) {
        const path = shortestPath(catalog, a.name, b.name);
        if (!path) continue;
        add(`path tool (${name}): ${a.name} → ${b.name}`, pathStatement(path), [a.name, ...path.map((h) => h.to)]);
      }
    }
  }
  for (const b of builderStates()) add(`builder: ${b.name}`, buildOql(b.state), b.classes);
  return out;
}
