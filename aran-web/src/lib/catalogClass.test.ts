import { describe, expect, it } from 'vitest';
import { catalogProperties } from './catalogClass';
import type { CatalogClass, CatalogColumn, CatalogSourceView } from '../services/types';

const G = 'http://x/integration/';

function col(globalName: string, source: string, sqlType: string | null): CatalogColumn {
  return { global: `${G}${globalName}#${source}`, globalName, source, sqlType } as CatalogColumn;
}

function source(datasetId: string, columns: CatalogColumn[]): CatalogSourceView {
  return { datasetId, wrapperSql: '', intView: `src_${datasetId}`, columns, rowCount: 0 };
}

const CLS: CatalogClass = {
  iri: `${G}Paper`, name: 'Paper', intView: 'int_Paper', rowCount: 0, enforcedConstraintCount: 0,
  sources: [
    source('acm', [col('title', 'acm/title', null), col('year', 'acm/year', 'INTEGER')]),
    source('dblp', [col('doi', 'dblp/doi', 'VARCHAR'), col('title', 'dblp/title', 'VARCHAR'), col('year', 'dblp/year', 'BIGINT')]),
  ],
};

describe('catalogProperties — a class\'s properties from its sources\' columns', () => {
  it('lists each global name once, in the order first seen', () => {
    expect(catalogProperties(CLS).map((p) => p.name)).toEqual(['title', 'year', 'doi']);
  });

  it('types a property with the first type a source states, and keeps the first column\'s IRI', () => {
    const title = catalogProperties(CLS).find((p) => p.name === 'title')!;
    expect(title.sqlType).toBe('VARCHAR');
    expect(title.global).toBe(`${G}title#acm/title`);
    expect(catalogProperties(CLS).find((p) => p.name === 'year')!.sqlType).toBe('INTEGER');
  });

  it('names every source column that unfolds to it, and says null when no source states a type', () => {
    expect(catalogProperties(CLS).find((p) => p.name === 'title')!.sources).toEqual(['acm/title', 'dblp/title']);
    const untyped: CatalogClass = { ...CLS, sources: [source('acm', [col('title', 'acm/title', null)])] };
    expect(catalogProperties(untyped)[0].sqlType).toBeNull();
  });

  it('takes a later source\'s type over an empty-string one, and says null when that is all there is', () => {
    const blankFirst: CatalogClass = {
      ...CLS,
      sources: [source('acm', [col('title', 'acm/title', '')]), source('dblp', [col('title', 'dblp/title', 'VARCHAR')])],
    };
    expect(catalogProperties(blankFirst)[0].sqlType).toBe('VARCHAR');
    const blankOnly: CatalogClass = { ...CLS, sources: [source('acm', [col('title', 'acm/title', '')])] };
    expect(catalogProperties(blankOnly)[0].sqlType).toBeNull();
  });
});
