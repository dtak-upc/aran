import { describe, it, expect } from 'vitest';
import {
  buildOql, formatPredicate, fmtHaving,
  getCatalogData, edgeKey, opsForType, OPS_BY_TYPE,
  orderOptions, havingOptions, nonNumericAggregates, pruneBuild, filterGroups, insertIntoGroup, removeFromGroup, ident,
  builderType, hopOptions, literalProblem, whyNoHops,
  BuildState, Predicate,
} from './workbenchModel';
import type { QueryCatalog } from '../services/types';

// Minimal two-class catalog: Artist -[created]-> Artwork
const catalog: QueryCatalog = {
  empty: false,
  schemaVersionId: 'v1',
  versionNumber: 1,
  classes: [
    {
      iri: 'http://ex/Artist', name: 'Artist', intView: 'int_Artist',
      rowCount: 10, enforcedConstraintCount: 0,
      sources: [{
        datasetId: 'ds1', wrapperSql: 'SELECT 1', intView: 'int_Artist', rowCount: 10,
        columns: [
          { globalName: 'id', sourceName: 'id' } as never,
          { globalName: 'name', sourceName: 'name' } as never,
        ],
      }],
    },
    {
      iri: 'http://ex/Artwork', name: 'Artwork', intView: 'int_Artwork',
      rowCount: 50, enforcedConstraintCount: 0,
      sources: [{
        datasetId: 'ds2', wrapperSql: 'SELECT 1', intView: 'int_Artwork', rowCount: 50,
        columns: [
          { globalName: 'id', sourceName: 'id' } as never,
          { globalName: 'title', sourceName: 'title' } as never,
        ],
      }],
    },
  ],
  joinProperties: [{
    iri: 'http://ex/created', name: 'created',
    leftClass: 'Artist', rightClass: 'Artwork',
    leftCol: 'id', rightCol: 'artist_id',
  }],
  objectProperties: [],
};

const emptyState = (): BuildState => ({
  classes: {}, fields: {}, joins: [], filters: [], orders: [],
  distinct: false, aggregates: {}, having: [],
});

describe('getCatalogData', () => {
  it('derives classes, fields, and keyed edges', () => {
    const { classes, edges, classByName } = getCatalogData(catalog);
    expect(classes.map(c => c.name)).toEqual(['Artist', 'Artwork']);
    expect(classByName['Artist'].fields.map(f => f.name)).toEqual(['id', 'name']);
    // No type recorded is "unknown", never "string"; and no key glyph — nothing is verified unique.
    expect(classByName['Artist'].fields[0]).toEqual({ name: 'id', type: 'unknown', sqlType: null });
    expect(edges).toHaveLength(1);
    expect(edges[0]._key).toBe(edgeKey(edges[0], 0));
  });

  it('draws join properties only — an object property is not a path OQL can run', () => {
    const withObject: QueryCatalog = {
      ...catalog,
      objectProperties: [{ iri: 'http://ex/livedIn', name: 'livedIn', domainClass: 'Artist', rangeClass: 'Artwork' }],
    };
    expect(getCatalogData(withObject).edges).toEqual([
      { name: 'created', from: 'Artist', to: 'Artwork', _key: 'Artist.created.Artwork#0' },
    ]);
  });

  it('returns empty shapes for a null or empty catalog', () => {
    expect(getCatalogData(null).classes).toEqual([]);
    expect(getCatalogData({ ...catalog, empty: true }).edges).toEqual([]);
  });
});

describe('buildOql', () => {
  it('returns empty string with no classes selected', () => {
    expect(buildOql(emptyState())).toBe('');
  });

  // The `LIMIT 100` these pins used to end with is retired deliberately (UI Tier B3, audit §4.3
  // S8 and §4.5): the builder writes no LIMIT — the server pages every result at 1,000 rows — and
  // the one it appended silently capped every export and data product built from its text at 100
  // rows (inventory #1, J5-F14). The test below pins that it is gone.
  it('selects Class.* when no fields are picked', () => {
    const oql = buildOql({ ...emptyState(), classes: { Artist: true } });
    expect(oql).toBe('SELECT Artist.*\nFROM Artist');
  });

  it('writes no LIMIT, whatever the query (§4.3 S8)', () => {
    const { edges } = getCatalogData(catalog);
    const oql = buildOql({
      ...emptyState(), classes: { Artist: true, Artwork: true }, joins: edges, distinct: true,
      orders: [{ id: 'o', cls: 'Artist', field: 'name', dir: 'ASC' }],
    });
    expect(oql).not.toMatch(/LIMIT/i);
  });

  it('builds a join chain FROM the anchor class', () => {
    const { edges } = getCatalogData(catalog);
    const oql = buildOql({
      ...emptyState(),
      classes: { Artist: true, Artwork: true },
      fields: { 'Artist.name': true, 'Artwork.title': true },
      joins: edges,
    });
    expect(oql).toContain('FROM Artist -[created]-> Artwork');
    expect(oql).toContain('SELECT Artist.name, Artwork.title');
  });

  it('adds WHERE with AND/OR connectors in order', () => {
    const filters: Predicate[] = [
      { id: '1', cls: 'Artist', field: 'name', type: 'string', op: '=', value: 'Miró' },
      { id: '2', cls: 'Artist', field: 'name', type: 'string', op: '=', value: 'Dalí', or: true },
    ];
    const oql = buildOql({ ...emptyState(), classes: { Artist: true }, filters });
    expect(oql).toContain("WHERE Artist.name = 'Miró'\n  OR Artist.name = 'Dalí'");
  });

  it('emits GROUP BY for non-aggregated fields when aggregates exist, plus HAVING', () => {
    const oql = buildOql({
      ...emptyState(),
      classes: { Artwork: true },
      fields: { 'Artwork.title': true, 'Artwork.id': true },
      aggregates: { 'Artwork.id': 'COUNT' },
      having: [{ id: 'h1', fn: 'COUNT', field: 'Artwork.id', op: '>', value: '3' }],
    });
    expect(oql).toContain('COUNT(Artwork.id) AS count_id');
    expect(oql).toContain('GROUP BY Artwork.title');
    // HAVING names the aggregate by function and argument (the grammar has no alias form there).
    expect(oql).toContain('HAVING COUNT(Artwork.id) > 3');
  });

  // OqlPlanner refuses a star beside an aggregate ("SELECT Artist.* is neither aggregated nor in
  // the GROUP BY list."), and a join or a filter puts a class on the canvas with no picked field.
  // OqlPlannerTest.builderAggregateOverAFilterOnlyJoinedClassPlans plans this exact text.
  it('omits Class.* for a joined, filter-only class when the query aggregates', () => {
    const { edges } = getCatalogData(catalog);
    const state: BuildState = {
      ...emptyState(),
      classes: { Artist: true, Artwork: true },
      fields: { 'Artwork.title': true, 'Artwork.id': true },
      aggregates: { 'Artwork.id': 'COUNT' },
      joins: edges,
      filters: [{ id: 'f1', cls: 'Artist', field: 'name', type: 'string', op: '=', value: 'Miró' }],
    };
    const oql = buildOql(state);
    expect(oql).not.toContain('.*');
    expect(oql).toBe(
      'SELECT Artwork.title, COUNT(Artwork.id) AS count_id\n'
      + 'FROM Artist -[created]-> Artwork\n'
      + "WHERE Artist.name = 'Miró'\n"
      + 'GROUP BY Artwork.title');
    // Without an aggregate the star is legal and still emitted — only the aggregate drops it.
    expect(buildOql({ ...state, aggregates: {} })).toContain('SELECT Artist.*, Artwork.title, Artwork.id');
  });

  it('honors DISTINCT and ORDER BY', () => {
    const oql = buildOql({
      ...emptyState(),
      classes: { Artist: true },
      distinct: true,
      orders: [{ id: 'o1', cls: 'Artist', field: 'name', dir: 'DESC' }],
    });
    expect(oql).toContain('SELECT DISTINCT');
    expect(oql).toContain('ORDER BY Artist.name DESC');
  });
});

describe('formatPredicate', () => {
  const base = { id: 'x', cls: 'Artist', field: 'name' };

  it('quotes strings, not numbers', () => {
    expect(formatPredicate({ ...base, type: 'string', op: '=', value: 'a' })).toBe("Artist.name = 'a'");
    expect(formatPredicate({ ...base, type: 'decimal', op: '>', value: 5 })).toBe('Artist.name > 5');
  });

  it('renders IS NULL operators without a value', () => {
    expect(formatPredicate({ ...base, type: 'string', op: 'IS NULL', value: null })).toBe('Artist.name IS NULL');
  });

  it('quotes a string-typed range comparison and leaves a numeric one bare', () => {
    expect(formatPredicate({ ...base, type: 'date', op: '>=', value: '2020-01-01' })).toBe("Artist.name >= '2020-01-01'");
    expect(formatPredicate({ ...base, type: 'decimal', op: '<=', value: '9' })).toBe('Artist.name <= 9');
  });
});

describe('fmtHaving', () => {
  it('uses * when no field is set', () => {
    expect(fmtHaving({ id: 'h', fn: 'COUNT', field: null, op: '>=', value: '2' })).toBe('COUNT(*) >= 2');
    expect(fmtHaving({ id: 'h', fn: 'AVG', field: 'Artwork.id', op: '<', value: '7' })).toBe('AVG(Artwork.id) < 7');
  });
});

describe('opsForType', () => {
  it('falls back to equality and the null tests for an unknown type', () => {
    expect(opsForType('geometry')).toEqual(['=', '!=', 'IS NULL', 'IS NOT NULL']);
    expect(opsForType('unknown')).toEqual(['=', '!=', 'IS NULL', 'IS NOT NULL']);
    expect(opsForType('string')).toContain('IS NULL');
    expect(opsForType('integer')).toContain('>=');
  });

  it('offers no operator the OQL parser refuses', () => {
    // OqlParser's comparison operators, plus its two null tests — nothing else parses.
    const parseable = new Set(['=', '!=', '<>', '<', '<=', '>', '>=', 'IS NULL', 'IS NOT NULL']);
    for (const type of [...Object.keys(OPS_BY_TYPE), 'geometry']) {
      for (const op of opsForType(type)) {
        expect(parseable.has(op), `${type} offers ${op}`).toBe(true);
      }
    }
  });
});

// ── J5-F2 / J5-F9: HAVING and ORDER BY offer only what the planner accepts ──────────────────

const aggState = (): BuildState => ({
  ...emptyState(),
  classes: { Artwork: true },
  fields: { 'Artwork.title': true, 'Artwork.id': true },
  aggregates: { 'Artwork.id': 'COUNT' },
})

describe('COUNT(*) AS n and aliased aggregates (J5-F9)', () => {
  it('builds "titles by row count, most first" — walkthrough Q4 was unbuildable', () => {
    // OqlPlannerTest.builderCountAllOrderedByAliasPlans plans this exact text.
    const oql = buildOql({
      ...emptyState(),
      classes: { Artwork: true },
      fields: { 'Artwork.title': true },
      countAll: true,
      orders: [{ id: 'o1', cls: '', field: '', alias: 'n', dir: 'DESC' }],
    })
    expect(oql).toBe(
      'SELECT Artwork.title, COUNT(*) AS n\n'
      + 'FROM Artwork\n'
      + 'GROUP BY Artwork.title\n'
      + 'ORDER BY n DESC')
  })

  it('keeps two aggregates over same-named properties apart', () => {
    const { edges } = getCatalogData(catalog)
    const oql = buildOql({
      ...emptyState(),
      classes: { Artist: true, Artwork: true },
      fields: { 'Artist.id': true, 'Artwork.id': true },
      aggregates: { 'Artist.id': 'COUNT', 'Artwork.id': 'COUNT' },
      joins: edges,
    })
    expect(oql).toContain('COUNT(Artist.id) AS count_id')
    expect(oql).toContain('COUNT(Artwork.id) AS count_id_2')
  })
})

describe('orderOptions — ORDER BY lists SELECT outputs only (J5-F9)', () => {
  it('offers every column of a class selected whole, and nothing from outside the query', () => {
    const opts = orderOptions({ ...emptyState(), classes: { Artist: true } }, getCatalogData(catalog))
    expect(opts.map(o => o.label)).toEqual(['Artist.id', 'Artist.name'])
  })

  it('offers only the picked fields when fields are picked', () => {
    const opts = orderOptions({ ...emptyState(), classes: { Artwork: true }, fields: { 'Artwork.title': true } }, getCatalogData(catalog))
    expect(opts.map(o => o.label)).toEqual(['Artwork.title'])
  })

  it('offers group keys and aggregate aliases once the query aggregates — never an unaggregated field', () => {
    const opts = orderOptions({ ...aggState(), countAll: true }, getCatalogData(catalog))
    expect(opts.map(o => o.label)).toEqual(['Artwork.title', 'count_id', 'n'])
    expect(opts.find(o => o.label === 'n')?.alias).toBe('n')
  })
})

describe('havingOptions — HAVING only with an aggregate (J5-F2)', () => {
  it('offers nothing when the query does not aggregate: the planner has no groups to filter', () => {
    expect(havingOptions({ ...emptyState(), classes: { Artwork: true }, fields: { 'Artwork.title': true } })).toEqual([])
  })

  it("offers exactly the SELECT list's aggregates — COUNT(*) only when it is selected", () => {
    expect(havingOptions(aggState()).map(o => o.label)).toEqual(['COUNT(Artwork.id)'])
    expect(havingOptions({ ...aggState(), countAll: true }).map(o => o.label))
      .toEqual(['COUNT(Artwork.id)', 'COUNT(*)'])
  })

  // HAVING's literal is a number: `MIN(Artwork.title) > 5` is VARCHAR against an integer, which
  // DuckDB refuses when the query runs.
  const typed = getCatalogData({
    ...catalog,
    classes: catalog.classes.map(c => c.name !== 'Artwork' ? c : {
      ...c,
      sources: [{ ...c.sources[0], columns: [
        { globalName: 'id', sourceName: 'id', sqlType: 'INTEGER' } as never,
        { globalName: 'title', sourceName: 'title', sqlType: 'VARCHAR' } as never,
        { globalName: 'made', sourceName: 'made', sqlType: 'DATE' } as never,
      ] }],
    }),
  })
  const minMax: BuildState = {
    ...emptyState(),
    classes: { Artwork: true },
    fields: { 'Artwork.title': true, 'Artwork.id': true, 'Artwork.made': true },
    aggregates: { 'Artwork.title': 'MIN', 'Artwork.id': 'MAX', 'Artwork.made': 'MAX' },
    countAll: true,
  }

  it('given the catalog, offers MIN/MAX only over a numeric column; COUNT always', () => {
    expect(havingOptions(minMax, typed).map(o => o.label)).toEqual(['MAX(Artwork.id)', 'COUNT(*)'])
    expect(nonNumericAggregates(minMax, typed)).toEqual(['MIN(Artwork.title)', 'MAX(Artwork.made)'])
  })

  it('prunes a HAVING whose aggregate stopped being a number', () => {
    const pruned = pruneBuild({ ...minMax, having: [
      { id: 'h1', fn: 'MIN', field: 'Artwork.title', op: '>', value: '5' },
      { id: 'h2', fn: 'MAX', field: 'Artwork.id', op: '>', value: '5' },
    ] }, typed)
    expect(pruned.having.map(h => h.id)).toEqual(['h2'])
  })
})

describe('pruneBuild — clauses that stopped being valid leave with their cause', () => {
  it('drops HAVING and alias orders once the aggregate they named is removed', () => {
    const pruned = pruneBuild({
      ...aggState(),
      aggregates: {},
      having: [{ id: 'h', fn: 'COUNT', field: 'Artwork.id', op: '>', value: '1' }],
      orders: [{ id: 'o', cls: '', field: '', alias: 'count_id', dir: 'DESC' }],
    }, getCatalogData(catalog))
    expect(pruned.having).toEqual([])
    expect(pruned.orders).toEqual([])
  })

  it('keeps an order on a column that is still an output', () => {
    const state = { ...emptyState(), classes: { Artist: true }, orders: [{ id: 'o', cls: 'Artist', field: 'name', dir: 'ASC' as const }] }
    expect(pruneBuild(state, getCatalogData(catalog)).orders).toHaveLength(1)
  })
})

describe('literals and names are written so they parse (J5-F9 builder honesty)', () => {
  const base = { id: 'x', cls: 'Artist', field: 'name' }

  it("escapes a quote inside a string literal instead of ending it early", () => {
    expect(formatPredicate({ ...base, type: 'string', op: '=', value: "O'Brien" })).toBe("Artist.name = 'O''Brien'")
  })

  it('never invents a 0 for an empty or non-numeric number — the server says what is wrong', () => {
    expect(formatPredicate({ ...base, type: 'decimal', op: '>', value: '' })).toBe("Artist.name > ''")
    expect(formatPredicate({ ...base, type: 'decimal', op: '>', value: '12abc' })).toBe("Artist.name > '12abc'")
    expect(formatPredicate({ ...base, type: 'decimal', op: '>', value: '12.5' })).toBe('Artist.name > 12.5')
  })

  it('writes booleans as keywords', () => {
    expect(formatPredicate({ ...base, type: 'boolean', op: '=', value: 'true' })).toBe('Artist.name = TRUE')
  })

  it('quotes a name that is not a bare identifier', () => {
    expect(ident('title')).toBe('title')
    expect(ident('first-name')).toBe('"first-name"')
    expect(ident('a"b')).toBe('"a""b"')
    expect(formatPredicate({ id: 'x', cls: 'Artist', field: 'first-name', type: 'string', op: 'IS NULL', value: null }))
      .toBe('Artist."first-name" IS NULL')
  })
})

describe('WHERE as OR-groups (J5-F8)', () => {
  const f = (id: string, or = false): Predicate => ({ id, cls: 'Artist', field: 'name', type: 'string', op: '=', value: id, or })

  it('reads the filters the way the parser binds them: AND tighter than OR', () => {
    // venue = VLDB AND year = 2023 OR year = 2024  ≡  (VLDB AND 2023) OR 2024
    expect(filterGroups([f('a'), f('b'), f('c', true)]).map(g => g.map(p => p.id))).toEqual([['a', 'b'], ['c']])
    expect(filterGroups([])).toEqual([])
  })

  it('adds a condition to the end of its own group, keeping every other group intact', () => {
    const next = insertIntoGroup([f('a'), f('b', true), f('c')], 0, f('new'))
    expect(filterGroups(next).map(g => g.map(p => p.id))).toEqual([['a', 'new'], ['b', 'c']])
  })

  it('starts a new OR group past the last one', () => {
    const next = insertIntoGroup([f('a')], 1, f('new'))
    expect(filterGroups(next).map(g => g.map(p => p.id))).toEqual([['a'], ['new']])
  })

  // The group boundary lives in its head's `or` flag, so dropping the head by id alone folded the
  // rest of that group into the previous one: (venue) OR (year AND title), minus year, became
  // venue AND title — fewer rows than either condition the user kept.
  it('removing the head of an OR group keeps the rest of that group OR-ed', () => {
    const groups = [
      { id: 'venue', cls: 'Paper', field: 'venue', type: 'string', op: '=', value: 'VLDB' },
      { id: 'year', cls: 'Paper', field: 'year', type: 'string', op: '=', value: '2023', or: true },
      { id: 'title', cls: 'Paper', field: 'title', type: 'string', op: '=', value: 'X' },
    ] as Predicate[]
    const next = removeFromGroup(groups, 'year')
    expect(filterGroups(next).map(g => g.map(p => p.id))).toEqual([['venue'], ['title']])
    expect(buildOql({ ...emptyState(), classes: { Paper: true }, filters: next }))
      .toContain("WHERE Paper.venue = 'VLDB'\n  OR Paper.title = 'X'")
  })

  it('removing the first condition overall hands the head to the next one in its group', () => {
    const next = removeFromGroup([f('a'), f('b'), f('c', true)], 'a')
    expect(filterGroups(next).map(g => g.map(p => p.id))).toEqual([['b'], ['c']])
    expect(next[0].or).toBe(false)
  })

  it('removing a whole one-condition group leaves the neighbouring groups as they were', () => {
    const next = removeFromGroup([f('a'), f('b', true), f('c', true), f('d')], 'b')
    expect(filterGroups(next).map(g => g.map(p => p.id))).toEqual([['a'], ['c', 'd']])
  })

  it('removing a condition inside a group touches nothing else', () => {
    const next = removeFromGroup([f('a'), f('b'), f('c', true), f('d')], 'd')
    expect(filterGroups(next).map(g => g.map(p => p.id))).toEqual([['a', 'b'], ['c']])
    expect(removeFromGroup([f('a')], 'zz').map(p => p.id)).toEqual(['a'])
  })
})

// The textarea's completion (J5-F3) went with the textarea: the worksheet editor's completion
// rules are tested over an EditorState in components/workbench/oqlLanguage.test.ts.

// ── UI Tier B3 (§4.3 S8): typed literals, the join path, blocked states ───────────────────

describe('literals are typed from the catalog (W-B4)', () => {
  it('maps the engine\'s types to the builder\'s, and says "unknown" for none', () => {
    expect(builderType('VARCHAR')).toBe('string');
    expect(builderType('BIGINT')).toBe('integer');
    expect(builderType('INTEGER')).toBe('integer');
    expect(builderType('DECIMAL(18,3)')).toBe('decimal');
    expect(builderType('DOUBLE')).toBe('decimal');
    expect(builderType('BOOLEAN')).toBe('boolean');
    expect(builderType('DATE')).toBe('date');
    expect(builderType('TIMESTAMP WITH TIME ZONE')).toBe('datetime');
    expect(builderType(undefined)).toBe('unknown');
    expect(builderType('BLOB')).toBe('unknown');
  });

  it('takes a typed column from the catalog', () => {
    const typed = { ...catalog, classes: [{ ...catalog.classes[0], sources: [{ ...catalog.classes[0].sources[0],
      columns: [{ global: 'g:year', globalName: 'year', source: 's:year', sqlType: 'BIGINT' }] }] }] } as QueryCatalog;
    expect(getCatalogData(typed).classByName['Artist'].fields[0]).toEqual({ name: 'year', type: 'integer', sqlType: 'BIGINT' });
  });

  it('writes each type the way the engine reads it: numbers bare, dates quoted, a picker\'s date-time normalised', () => {
    const base = { id: 'x', cls: 'Paper', field: 'f' };
    expect(formatPredicate({ ...base, type: 'integer', op: '>=', value: '2023' })).toBe('Paper.f >= 2023');
    expect(formatPredicate({ ...base, type: 'date', op: '>', value: '2024-03-01' })).toBe("Paper.f > '2024-03-01'");
    expect(formatPredicate({ ...base, type: 'datetime', op: '<', value: '2024-03-01T09:30' })).toBe("Paper.f < '2024-03-01 09:30:00'");
    expect(formatPredicate({ ...base, type: 'boolean', op: '=', value: 'false' })).toBe('Paper.f = FALSE');
    expect(formatPredicate({ ...base, type: 'unknown', op: '=', value: "it's" })).toBe("Paper.f = 'it''s'");
  });

  it('says why a value is not a literal of its type, before the server has to', () => {
    expect(literalProblem('integer', '12.5')).toBe('A whole number, like 2024.');
    expect(literalProblem('integer', '2024')).toBeNull();
    expect(literalProblem('decimal', 'abc')).toBe('A number, like 9.5.');
    // Numbers to Number() and to a number input, but not to OqlParser's lexer.
    for (const v of ['.5', '1e3', '+5']) expect(literalProblem('decimal', v)).toContain('plain digits, like 0.5 or 1000');
    expect(literalProblem('decimal', '-0.5')).toBeNull();
    expect(literalProblem('date', '01/03/2024')).toContain('yyyy-MM-dd');
    expect(literalProblem('datetime', '2024-03-01T09:30')).toBeNull();
    expect(literalProblem('boolean', 'yes')).toBe('true or false.');
    expect(literalProblem('string', '')).toBe('Give a value.');
    expect(literalProblem('string', 'anything')).toBeNull();
  });
});

describe('the FROM path: join properties only, either direction, never a class twice (W-B8)', () => {
  const three: QueryCatalog = {
    ...catalog,
    classes: [...catalog.classes, { ...catalog.classes[0], iri: 'http://ex/Museum', name: 'Museum', intView: 'int_Museum' }],
    joinProperties: [
      ...catalog.joinProperties,
      { iri: 'http://ex/exhibits', name: 'exhibits', leftClass: 'Museum', rightClass: 'Artwork', leftCol: 'm', rightCol: 'a', tier: 'HYPOTHESIS' },
      { iri: 'http://ex/knows', name: 'knows', leftClass: 'Artist', rightClass: 'Artist', leftCol: 'a', rightCol: 'b' },
    ],
    objectProperties: [{ iri: 'http://ex/livedIn', name: 'livedIn', domainClass: 'Artist', rangeClass: 'Museum' }],
  };

  it('offers hops from any class in the path, against a property\'s direction too, with its tier', () => {
    expect(hopOptions(three, ['Artist']).map(h => h.key)).toEqual(['Artist.created.Artwork']);
    expect(hopOptions(three, ['Artwork']).map(h => `${h.from}.${h.property}.${h.to}:${h.tier}`))
      .toEqual(['Artwork.created.Artist:null', 'Artwork.exhibits.Museum:HYPOTHESIS']);
    // Never back into the path, never the self-join, never the object property.
    expect(hopOptions(three, ['Artist', 'Artwork', 'Museum'])).toEqual([]);
  });

  it('writes the path in the order the hops were added, from its anchor — a star included', () => {
    const oql = buildOql({
      ...emptyState(), from: 'Artwork', classes: { Artwork: true, Artist: true, Museum: true },
      joins: [
        { name: 'created', from: 'Artwork', to: 'Artist' },
        { name: 'exhibits', from: 'Artwork', to: 'Museum' },
      ],
    });
    expect(oql).toContain('FROM Artwork -[created]-> Artist -[exhibits]-> Museum');
  });

  it('explains a class it cannot join from, naming object properties and self-joins', () => {
    const lonely: QueryCatalog = { ...three, joinProperties: three.joinProperties.filter(j => j.name === 'knows') };
    const why = whyNoHops(lonely, ['Artist']);
    expect(why).toContain('No join property leads from Artist to another class');
    expect(why).toContain('livedIn is an object property, which OQL cannot join through');
    expect(why).toContain('knows joins a class to itself, which OQL refuses');
    expect(whyNoHops(three, ['Artist'])).toBeNull();
  });
});
