import { describe, expect, it } from 'vitest';
import { startExamples } from './workbenchExamples';
import type { CatalogClass, QueryCatalog } from '../services/types';

const NS = 'http://ex.org/';

function cls(name: string, rowCount: number, cols: Array<[string, string]>): CatalogClass {
  return {
    iri: NS + name, name, intView: `int_${name}`, rowCount, enforcedConstraintCount: 0,
    sources: [{
      datasetId: `ds-${name}`, wrapperSql: 'SELECT * FROM ${SNAPSHOT}', intView: `int_${name}`, rowCount,
      columns: cols.map(([prop, sqlType]) => ({ global: NS + prop, globalName: prop, source: NS + 'src/' + prop, sqlType })),
    }],
  } as unknown as CatalogClass;
}

const CATALOG = {
  empty: false, schemaVersionId: 'v1', versionNumber: 1,
  classes: [
    cls('Papers', 40, [['author_ref', 'VARCHAR'], ['year', 'BIGINT'], ['title', 'VARCHAR']]),
    cls('Researchers', 20, [['rid', 'VARCHAR'], ['full_name', 'VARCHAR']]),
  ],
  joinProperties: [{
    iri: NS + 'written_by', name: 'written_by', leftClass: 'Papers', rightClass: 'Researchers',
    leftCol: NS + 'author_ref', rightCol: NS + 'rid',
  }],
  objectProperties: [],
} as unknown as QueryCatalog;

describe('the join starter', () => {
  it('selects a readable column of each side, not the join keys, so the rows show the join worked', () => {
    const hop = startExamples(CATALOG, 'oql').find((e) => e.title.includes('over written_by'));
    expect(hop?.text).toBe('SELECT Papers.title, Researchers.full_name\nFROM Papers -[written_by]-> Researchers');
  });

  it('falls back to the first property when a class has only its key', () => {
    const only = {
      ...CATALOG,
      classes: [CATALOG.classes[0], cls('Researchers', 20, [['rid', 'VARCHAR']])],
    } as QueryCatalog;
    const hop = startExamples(only, 'oql').find((e) => e.title.includes('over written_by'));
    expect(hop?.text).toBe('SELECT Papers.title, Researchers.rid\nFROM Papers -[written_by]-> Researchers');
  });
});
