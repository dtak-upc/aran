import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  saveHistory, loadHistory,
  savePositions, loadPositions, buildShareUrl, getSharedQuery, clearShareParam,
  workbenchQueryPath, worksheetPath, getWorksheetLink, clearWorksheetLink,
} from './workbenchStorage';

// Node test environment: back localStorage with a Map and window.location
// with a fixed URL, matching what the browser provides.
const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v); },
  removeItem: (k: string) => { store.delete(k); },
});

function stubLocation(href: string) {
  vi.stubGlobal('window', { location: new URL(href) });
}

beforeEach(() => {
  store.clear();
  stubLocation('http://localhost:5173/workbench');
});

describe('history', () => {
  const ok = (query: string, lang: 'oql' | 'sql' = 'oql') => ({ query, lang, status: 'ok' as const });
  const me = { tenantId: 't1', userId: 'u-me' };

  it('round-trips, dedupes, and caps at 20 entries', () => {
    saveHistory(ok('SELECT A.*'), me);
    saveHistory(ok('SELECT B.*'), me);
    saveHistory(ok('SELECT A.*'), me); // dedupe: moves to front
    const hist = loadHistory(me);
    expect(hist.map(h => h.query)).toEqual(['SELECT A.*', 'SELECT B.*']);

    for (let i = 0; i < 25; i++) saveHistory(ok(`SELECT C${i}.*`), me);
    expect(loadHistory(me)).toHaveLength(20);
  });

  it('records the tier, so a SQL entry reopens as SQL; the same text in two tiers is two entries (J5-F18)', () => {
    saveHistory(ok('SELECT * FROM acm', 'sql'), me);
    saveHistory(ok('SELECT * FROM acm', 'oql'), me);
    saveHistory(ok('SELECT * FROM acm', 'sql'), me);
    expect(loadHistory(me).map(h => [h.query, h.lang])).toEqual([
      ['SELECT * FROM acm', 'sql'], ['SELECT * FROM acm', 'oql'],
    ]);
  });

  it('keeps how the run ended, its row count, its timings and its schema version — never its rows (S9)', () => {
    saveHistory({ query: 'SELECT A.x FROM A', lang: 'oql', status: 'ok', rowCount: 1000, hasMore: true, plannedMs: 12, ranMs: 35, schemaVersion: 3 }, me);
    saveHistory({ query: 'SELECT B.y FROM B', lang: 'oql', status: 'error', error: 'Unknown name', schemaVersion: 3 }, me);
    expect(loadHistory(me)).toEqual([
      expect.objectContaining({ query: 'SELECT B.y FROM B', status: 'error', error: 'Unknown name' }),
      expect.objectContaining({ status: 'ok', rowCount: 1000, hasMore: true, plannedMs: 12, ranMs: 35, schemaVersion: 3 }),
    ]);
    expect(JSON.stringify(loadHistory(me))).not.toContain('"rows"');
  });

  it('is kept per user and tenant, under the frozen aran: prefix', () => {
    const ana = { tenantId: 't1', userId: 'u-ana' };
    const ben = { tenantId: 't1', userId: 'u-ben' };
    saveHistory(ok('SELECT A.*'), ana);
    expect(store.has('aran:wb:history:t1:u-ana')).toBe(true);
    expect(loadHistory(ana).map((h) => h.query)).toEqual(['SELECT A.*']);
    expect(loadHistory(ben)).toEqual([]);
  });

  it('migrates the legacy browser-wide list once — to the first owner — and removes it', () => {
    store.set('aran:qhist', JSON.stringify([{ query: 'SELECT Old.* FROM Old', ts: 1, label: 'SELECT Old.* FROM Old' }]));
    const ana = { tenantId: 't1', userId: 'u-ana' };
    expect(loadHistory(ana)).toEqual([expect.objectContaining({ query: 'SELECT Old.* FROM Old', lang: 'oql' })]);
    expect(store.has('aran:qhist')).toBe(false);
    expect(loadHistory({ tenantId: 't1', userId: 'u-ben' })).toEqual([]);
    expect(loadHistory(ana)).toHaveLength(1);
  });

  it('ignores blank queries and corrupt stored JSON', () => {
    saveHistory(ok('   '), me);
    expect(loadHistory(me)).toEqual([]);
    store.set('aran:qhist', '{not json');
    expect(loadHistory(me)).toEqual([]);
    store.set('aran:wb:history:t1:u-me', '{not json');
    expect(loadHistory(me)).toEqual([]);
  });

  it('with the user or the tenant unknown, reads nothing, writes nothing and migrates nothing (B5)', () => {
    const legacy = JSON.stringify([{ query: 'SELECT Old.* FROM Old', ts: 1, label: 'SELECT Old.* FROM Old' }]);
    store.set('aran:qhist', legacy);
    for (const owner of [undefined, {}, { tenantId: 't1' }, { userId: 'u-ana' }, { tenantId: 't1', userId: null }]) {
      expect(loadHistory(owner)).toEqual([]);
      saveHistory(ok('SELECT A.*'), owner);
    }
    // No browser-wide key, and the legacy list is still there for the owner who signs in.
    expect([...store.keys()]).toEqual(['aran:qhist']);
    expect(store.get('aran:qhist')).toBe(legacy);
    expect(loadHistory({ tenantId: 't1', userId: 'u-ana' })).toHaveLength(1);
  });
});


describe('positions', () => {
  it('round-trips per-key node positions', () => {
    expect(loadPositions('v1')).toBeNull();
    savePositions('v1', { Artist: { x: 1, y: 2 } });
    expect(loadPositions('v1')).toEqual({ Artist: { x: 1, y: 2 } });
    expect(loadPositions('v2')).toBeNull();
  });
});

describe('share URLs', () => {
  it('encodes the query into ?q= and decodes it back, unicode included', () => {
    const query = 'SELECT Artist.name -- Miró ✓';
    const url = buildShareUrl(query);
    stubLocation(url);
    expect(getSharedQuery()?.text ?? null).toBe(query);
  });

  it('returns null when no q param is present', () => {
    expect(getSharedQuery()?.text ?? null).toBeNull();
  });

  it('carries the tier: a SQL link reopens as SQL, a link without one is OQL (J5-F18)', () => {
    stubLocation(buildShareUrl('SELECT * FROM acm', 'sql'));
    expect(getSharedQuery()).toEqual({ text: 'SELECT * FROM acm', lang: 'sql', version: null });
    stubLocation(buildShareUrl('SELECT A.x FROM A'));
    expect(getSharedQuery()).toEqual({ text: 'SELECT A.x FROM A', lang: 'oql', version: null });
  });

  it('carries the schema version it was shared from as v (S9)', () => {
    const url = buildShareUrl('SELECT A.x FROM A', 'oql', 3);
    expect(new URL(url).searchParams.get('v')).toBe('3');
    stubLocation(url);
    expect(getSharedQuery()).toEqual({ text: 'SELECT A.x FROM A', lang: 'oql', version: 3 });
    stubLocation(url.replace('v=3', 'v=nonsense'));
    expect(getSharedQuery()?.version).toBeNull();
  });
});


describe('opening a shared link (J5-F7)', () => {
  it('consumes ?q= once, so a reload does not apply it again', () => {
    const calls: string[] = [];
    const url = buildShareUrl('SELECT A.x FROM A', 'sql', 4);
    vi.stubGlobal('window', {
      location: new URL(url),
      history: { state: null, replaceState: (_s: unknown, _t: string, u: string) => { calls.push(u); } },
    });
    clearShareParam();
    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toContain('q=');
    expect(calls[0]).not.toContain('lang=');
    expect(calls[0]).not.toContain('v=');
    expect(calls[0]).toContain('/workbench');
  });
});

describe('links from a data product to the workbench (W-B10, §4.3 S10)', () => {
  it('"Open in workbench" opens the definition in a tab named after the product, warned against its version', () => {
    const path = workbenchQueryPath("SELECT P.title FROM P WHERE P.x = 'é'", 'papers by year', 2);
    stubLocation(`http://localhost:5173${path}`);
    expect(getSharedQuery()).toEqual({ text: "SELECT P.title FROM P WHERE P.x = 'é'", lang: 'oql', version: 2, title: 'papers by year' });
  });

  it('a share link without a title still opens as before', () => {
    stubLocation(buildShareUrl('SELECT A.x FROM A'));
    expect(getSharedQuery()).not.toHaveProperty('title');
  });

  it('"From worksheet X" names the worksheet, its project and its tab, and is consumed once', () => {
    const path = worksheetPath('p1', 'w1', 't2');
    stubLocation(`http://localhost:5173${path}`);
    expect(getWorksheetLink()).toEqual({ worksheetId: 'w1', projectId: 'p1', tabId: 't2' });

    const calls: string[] = [];
    vi.stubGlobal('window', {
      location: new URL(`http://localhost:5173${path}&keep=1`),
      history: { state: null, replaceState: (_s: unknown, _t: string, u: string) => { calls.push(u); } },
    });
    clearWorksheetLink();
    expect(calls).toEqual(['/oql?keep=1']);
    stubLocation('http://localhost:5173/oql?worksheet=w1');
    expect(getWorksheetLink()).toBeNull();
  });
});
