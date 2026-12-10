import { describe, expect, it } from 'vitest';
import {
  LEGACY_WORKSHEET_KEY, MAX_TABS, MAX_TEXT, activeTab, canRestore, initialWorksheet, worksheetKey, makeTab, nextTitle, saveWorksheet, tabText,
  tooLargeToKeep, utf8Length, withLiveText, worksheetReducer, type Worksheet,
} from './worksheetTabs';

function memoryStore(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); },
    removeItem: (k: string) => { m.delete(k); }, m,
  };
}

/** The signed-in user and tenant, and their own tabs key. */
const ME = { tenantId: 't1', userId: 'u-me' };
const KEY = worksheetKey(ME)!;

function sheet(...texts: string[]): Worksheet {
  const tabs = texts.map((t, i) => makeTab(`Query ${i + 1}`, 'oql', t));
  return { tabs, activeId: tabs[0].id };
}

describe('the worksheet tabs (audit §4.3 S1)', () => {
  it('each tab keeps one buffer per tier: switching to SQL shows the SQL text, and back (J5-F5)', () => {
    let ws = sheet('SELECT A.x FROM A');
    const id = ws.activeId;
    ws = worksheetReducer(ws, { type: 'setLang', id, lang: 'sql' });
    expect(tabText(activeTab(ws))).toBe('');
    ws = worksheetReducer(ws, { type: 'setText', id, lang: 'sql', text: 'SELECT * FROM acm LIMIT 5' });
    ws = worksheetReducer(ws, { type: 'setLang', id, lang: 'oql' });
    expect(tabText(activeTab(ws))).toBe('SELECT A.x FROM A');
    expect(activeTab(ws).buffers.sql).toBe('SELECT * FROM acm LIMIT 5');
  });

  it('new and open add a tab and select it; nothing replaces another tab\'s text (R2)', () => {
    let ws = sheet('SELECT A.x FROM A');
    const first = ws.activeId;
    ws = worksheetReducer(ws, { type: 'open', title: 'From history', lang: 'sql', text: 'SELECT 1' });
    expect(ws.tabs).toHaveLength(2);
    expect(activeTab(ws)).toMatchObject({ title: 'From history', lang: 'sql' });
    expect(tabText(ws.tabs.find((t) => t.id === first)!)).toBe('SELECT A.x FROM A');
    ws = worksheetReducer(ws, { type: 'new' });
    expect(activeTab(ws).title).toBe('Query 2');
  });

  it('closing selects the neighbour; closing the last leaves one blank tab; restore puts it back where it was', () => {
    let ws = sheet('a', 'b', 'c');
    const [a, b] = ws.tabs;
    ws = worksheetReducer(ws, { type: 'select', id: b.id });
    ws = worksheetReducer(ws, { type: 'close', id: b.id });
    expect(ws.tabs.map((t) => tabText(t))).toEqual(['a', 'c']);
    expect(tabText(activeTab(ws))).toBe('c');
    ws = worksheetReducer(ws, { type: 'restore', tab: b, index: 1 });
    expect(ws.tabs.map((t) => tabText(t))).toEqual(['a', 'b', 'c']);
    expect(ws.activeId).toBe(b.id);

    let one = sheet('only');
    one = worksheetReducer(one, { type: 'close', id: one.activeId });
    expect(one.tabs).toHaveLength(1);
    expect(tabText(one.tabs[0])).toBe('');
    one = worksheetReducer(one, { type: 'restore', tab: a, index: 0 });
    expect(one.tabs.map((t) => tabText(t))).toEqual(['a']);
  });

  it('restore refuses a full worksheet instead of overfilling it — a reload would drop a tab (A5)', () => {
    let ws: Worksheet = { tabs: Array.from({ length: MAX_TABS }, (_, i) => makeTab(`Query ${i + 1}`, 'oql', `q${i}`)), activeId: '' };
    ws = { ...ws, activeId: ws.tabs[0].id };
    const closed = ws.tabs[3];
    ws = worksheetReducer(ws, { type: 'close', id: closed.id });
    expect(canRestore(ws)).toBe(true);
    ws = worksheetReducer(ws, { type: 'new' });
    expect(ws.tabs).toHaveLength(MAX_TABS);
    expect(canRestore(ws)).toBe(false);
    expect(worksheetReducer(ws, { type: 'restore', tab: closed, index: 3 })).toBe(ws);

    // The blank tab closing the only tab left behind is replaced, not counted.
    let one = sheet('only');
    const only = one.tabs[0];
    one = worksheetReducer(one, { type: 'close', id: only.id });
    expect(canRestore(one)).toBe(true);
  });

  it("restore keeps a blank tab the user opened themselves", () => {
    let ws = sheet('a', '');
    const [a] = ws.tabs;
    ws = worksheetReducer(ws, { type: 'close', id: a.id });
    ws = worksheetReducer(ws, { type: 'restore', tab: a, index: 0 });
    expect(ws.tabs).toHaveLength(2);
  });

  it('numbers new tabs past the highest in use, and stops at the store cap', () => {
    expect(nextTitle(sheet('a', 'b').tabs)).toBe('Query 3');
    let ws: Worksheet = { tabs: Array.from({ length: MAX_TABS }, () => makeTab('t')), activeId: '' };
    ws = { ...ws, activeId: ws.tabs[0].id };
    expect(worksheetReducer(ws, { type: 'new' })).toBe(ws);
  });

  it('records run metadata, never rows', () => {
    let ws = sheet('SELECT A.x FROM A');
    ws = worksheetReducer(ws, {
      type: 'ran', id: ws.activeId,
      meta: { text: 'SELECT A.x FROM A', lang: 'oql', schemaVersion: 3, ranAt: 1, rowCount: 1000, hasMore: true },
    });
    const store = memoryStore();
    saveWorksheet(ws, ME, store);
    const saved = store.m.get(KEY)!;
    expect(saved).toContain('"rowCount":1000');
    expect(saved).not.toContain('rows"');
  });
});

describe('the tabs are kept per user and tenant, as the history is (§4.3 S9)', () => {
  const BEN = { tenantId: 't1', userId: 'u-ben' };

  it('under the owner\'s own key; another user of the same browser opens a blank worksheet', () => {
    const store = memoryStore();
    saveWorksheet(sheet('SELECT Mine.x FROM Mine'), ME, store);
    expect([...store.m.keys()]).toEqual(['aran:wb:tabs:t1:u-me']);
    expect(tabText(activeTab(initialWorksheet(null, ME, store)))).toBe('SELECT Mine.x FROM Mine');
    expect(tabText(activeTab(initialWorksheet(null, BEN, store)))).toBe('');
    expect(tabText(activeTab(initialWorksheet(null, { tenantId: 't2', userId: 'u-me' }, store)))).toBe('');
  });

  it('with the user or the tenant unknown, reads nothing and writes nothing', () => {
    const legacy = JSON.stringify({ version: 1, tabs: [makeTab('Old', 'oql', 'SELECT Old.x FROM Old')] });
    const store = memoryStore({ [LEGACY_WORKSHEET_KEY]: legacy, [KEY]: JSON.stringify({ version: 1, tabs: [makeTab('Q', 'oql', 'mine')] }) });
    for (const owner of [null, undefined, {}, { tenantId: 't1' }, { userId: 'u-me' }]) {
      expect(tabText(activeTab(initialWorksheet(null, owner, store)))).toBe('');
      saveWorksheet(sheet('SELECT Leak.x FROM Leak'), owner, store);
    }
    expect([...store.m.keys()].sort()).toEqual([LEGACY_WORKSHEET_KEY, KEY].sort());
    expect(store.m.get(LEGACY_WORKSHEET_KEY)).toBe(legacy);
  });

  it('migrates the browser-wide tabs once — to the first owner known here — and removes them', () => {
    const old = makeTab('Old', 'oql', 'SELECT Old.x FROM Old');
    const store = memoryStore({ [LEGACY_WORKSHEET_KEY]: JSON.stringify({ version: 1, tabs: [old], activeId: old.id }) });
    expect(activeTab(initialWorksheet(null, ME, store))).toMatchObject({ id: old.id, title: 'Old' });
    expect(store.m.has(LEGACY_WORKSHEET_KEY)).toBe(false);
    // Kept at once under the owner's key: a reload before the next keystroke still finds them.
    expect(store.m.get(KEY)).toContain('SELECT Old.x FROM Old');
    expect(tabText(activeTab(initialWorksheet(null, ME, store)))).toBe('SELECT Old.x FROM Old');
    expect(tabText(activeTab(initialWorksheet(null, BEN, store)))).toBe('');
  });
});

describe('initialWorksheet — what the page opens on', () => {
  it('round-trips the saved worksheet', () => {
    const ws = sheet('a', 'b');
    const store = memoryStore();
    saveWorksheet(ws, ME, store);
    expect(initialWorksheet(null, ME, store)).toEqual(ws);
  });

  it('migrates the pre-worksheet draft (aran:ws) into the first tab, once', () => {
    const store = memoryStore({ 'aran:ws': JSON.stringify({ query: 'SELECT Old.x FROM Old', layout: 'explore', queryLimit: 100 }) });
    const ws = initialWorksheet(null, ME, store);
    // Taken by this owner and removed: a second account on this browser does not get it too.
    expect(store.m.has('aran:ws')).toBe(false);
    expect(tabText(activeTab(initialWorksheet(null, { tenantId: 't1', userId: 'u-ben' }, store)))).toBe('');
    expect(tabText(activeTab(ws))).toBe('SELECT Old.x FROM Old');
    saveWorksheet(ws, ME, store);
    store.m.set('aran:ws', JSON.stringify({ query: 'ignored now' }));
    expect(tabText(activeTab(initialWorksheet(null, ME, store)))).toBe('SELECT Old.x FROM Old');
  });

  it('a malformed last run is dropped and its tab kept — never a strip that crashes on every reload (A6)', () => {
    const raw = { version: 1, tabs: [{ id: 'a', title: 'Q', lang: 'oql', buffers: { oql: 'x' }, lastRun: {} }] };
    const ws = initialWorksheet(null, ME, memoryStore({ [KEY]: JSON.stringify(raw) }));
    expect(ws.tabs.map((t) => [t.id, t.title, tabText(t), t.lastRun])).toEqual([['a', 'Q', 'x', null]]);

    for (const lastRun of [
      { lang: 'oql', ranAt: 1, rowCount: '7', hasMore: false, schemaVersion: 3 },
      { lang: 'cypher', ranAt: 1, rowCount: 7, hasMore: false, schemaVersion: 3 },
      { lang: 'oql', ranAt: 1, rowCount: 7, hasMore: 'no', schemaVersion: null },
      'ran yesterday',
    ]) {
      const one = { version: 1, tabs: [{ id: 'a', title: 'Q', lang: 'oql', buffers: { oql: 'x' }, lastRun }] };
      expect(initialWorksheet(null, ME, memoryStore({ [KEY]: JSON.stringify(one) })).tabs[0].lastRun).toBeNull();
    }

    // A well-formed one is kept, its optional facts read as "not reported" when they are not numbers.
    const good = { version: 1, tabs: [{ id: 'a', title: 'Q', lang: 'oql', buffers: { oql: 'x' }, lastRun: {
      text: 'x', lang: 'oql', ranAt: 5, rowCount: 7, hasMore: true, schemaVersion: null, plannedMs: 'soon', access: 'FEDERATED',
    } }] };
    expect(initialWorksheet(null, ME, memoryStore({ [KEY]: JSON.stringify(good) })).tabs[0].lastRun).toEqual({
      text: 'x', lang: 'oql', ranAt: 5, rowCount: 7, hasMore: true, schemaVersion: null, plannedMs: null, ranMs: null, access: 'FEDERATED',
    });
  });

  it('a shared link opens a tab of its own and never replaces the draft (R2, J5-F7)', () => {
    const store = memoryStore();
    saveWorksheet(sheet('SELECT Mine.x FROM Mine'), ME, store);
    const ws = initialWorksheet({ text: 'SELECT Shared.y FROM Shared', lang: 'oql' }, ME, store);
    expect(ws.tabs.map((t) => [t.title, tabText(t)])).toEqual([
      ['Query 1', 'SELECT Mine.x FROM Mine'],
      ['Shared query', 'SELECT Shared.y FROM Shared'],
    ]);
    expect(activeTab(ws).title).toBe('Shared query');
  });

  it('a shared SQL link opens in the SQL tier; into a fresh browser it takes the one blank tab', () => {
    const ws = initialWorksheet({ text: 'SELECT * FROM acm', lang: 'sql' }, ME, memoryStore());
    expect(ws.tabs).toHaveLength(1);
    expect(activeTab(ws)).toMatchObject({ title: 'Shared query', lang: 'sql' });
    expect(activeTab(ws).buffers.sql).toBe('SELECT * FROM acm');
  });

  it('opening the same link again selects the tab that already holds it', () => {
    const store = memoryStore();
    saveWorksheet(initialWorksheet({ text: 'SELECT S.y FROM S', lang: 'oql' }, ME, store), ME, store);
    const again = initialWorksheet({ text: 'SELECT S.y FROM S', lang: 'oql' }, ME, store);
    expect(again.tabs).toHaveLength(1);
  });

  it('a corrupt store or no storage at all still opens on one blank tab', () => {
    expect(initialWorksheet(null, ME, memoryStore({ [KEY]: '{not json' })).tabs).toHaveLength(1);
    expect(initialWorksheet(null, ME, memoryStore({ [KEY]: JSON.stringify({ version: 1, tabs: [{ id: 1 }] }) })).tabs).toHaveLength(1);
    expect(initialWorksheet(null, ME, null).tabs).toHaveLength(1);
  });

  it('the builder rewrites a tab it opened only until the first keystroke there (R2)', () => {
    let ws = sheet('SELECT A.x FROM A');
    const typed = ws.activeId;
    ws = worksheetReducer(ws, { type: 'open', title: 'Builder query', lang: 'oql', text: 'SELECT B.* FROM B', origin: 'builder' });
    const built = ws.activeId;
    ws = worksheetReducer(ws, { type: 'builderWrite', id: built, text: 'SELECT B.y FROM B' });
    expect(activeTab(ws).buffers.oql).toBe('SELECT B.y FROM B');
    // Never a tab the builder did not open.
    ws = worksheetReducer(ws, { type: 'builderWrite', id: typed, text: 'SELECT B.y FROM B' });
    expect(ws.tabs[0].buffers.oql).toBe('SELECT A.x FROM A');
    // A keystroke detaches it for good, across a reload too.
    ws = worksheetReducer(ws, { type: 'setText', id: built, lang: 'oql', text: 'SELECT B.y FROM B WHERE B.y = 1' });
    ws = worksheetReducer(ws, { type: 'builderWrite', id: built, text: 'SELECT B.* FROM B' });
    expect(activeTab(ws).buffers.oql).toBe('SELECT B.y FROM B WHERE B.y = 1');
    const store = memoryStore();
    saveWorksheet(ws, ME, store);
    const back = initialWorksheet(null, ME, store);
    expect(back.tabs[1]).toMatchObject({ origin: 'builder', touched: true });
  });
});

describe('the cap is 64 KB of UTF-8, counted as the server counts it (W-B9)', () => {
  it('utf8Length agrees with an encoder, a lone surrogate as U+FFFD', () => {
    for (const s of ['', 'abc', 'é', '語', '😀', 'SELECT ñ, 語, 😀 FROM x', 'a\uD800b', '\uDC00']) {
      expect(utf8Length(s)).toBe(new TextEncoder().encode(s).length);
    }
  });

  it('a CJK tab is over the cap at a third of the characters an ASCII one may hold', () => {
    const tab = (text: string) => makeTab('Q', 'oql', text);
    expect(tooLargeToKeep(tab('x'.repeat(MAX_TEXT)))).toBe(false);
    expect(tooLargeToKeep(tab('x'.repeat(MAX_TEXT + 1)))).toBe(true);
    expect(tooLargeToKeep(tab('語'.repeat(21_845)))).toBe(false);
    expect(tooLargeToKeep(tab('語'.repeat(21_846)))).toBe(true);
    expect(tooLargeToKeep(tab(`${'x'.repeat(MAX_TEXT - 1)}😀`))).toBe(true);
  });
});

describe('the 64 KB cap is on what is kept, never on what the editor holds (W-B9, R2)', () => {
  const big = `SELECT A.x FROM A WHERE A.x = '${'y'.repeat(MAX_TEXT)}'`;

  it('typing, a builder write and a tab opened from outside keep every character', () => {
    let ws = sheet('');
    ws = worksheetReducer(ws, { type: 'setText', id: ws.activeId, lang: 'oql', text: big });
    expect(tabText(activeTab(ws))).toBe(big);
    expect(tooLargeToKeep(activeTab(ws))).toBe(true);
    ws = worksheetReducer(ws, { type: 'open', title: 'Builder query', lang: 'oql', text: big, origin: 'builder' });
    expect(tabText(activeTab(ws))).toHaveLength(big.length);
    ws = worksheetReducer(ws, { type: 'builderWrite', id: ws.activeId, text: `${big} ` });
    expect(tabText(activeTab(ws))).toHaveLength(big.length + 1);
    expect(tabText(makeTab('Shared query', 'sql', big))).toBe(big);
  });

  it('an oversized tab is stored as its last version that fitted, never as a cut copy', () => {
    const store = memoryStore();
    let ws = sheet('SELECT A.x FROM A', 'SELECT B.y FROM B');
    saveWorksheet(ws, ME, store);
    const id = ws.activeId;
    ws = worksheetReducer(ws, { type: 'setText', id, lang: 'oql', text: big });
    saveWorksheet(ws, ME, store);
    const saved = store.m.get(KEY)!;
    expect(saved).not.toContain('yyyy');
    const back = initialWorksheet(null, ME, store);
    expect(back.tabs.map((t) => tabText(t))).toEqual(['SELECT A.x FROM A', 'SELECT B.y FROM B']);
  });

  it('a tab trimmed back under the cap is kept as it is now, though its last run was larger', () => {
    const store = memoryStore();
    let ws = sheet(big);
    const id = ws.activeId;
    ws = worksheetReducer(ws, { type: 'ran', id, meta: { text: big, lang: 'oql', schemaVersion: 3, ranAt: 5, rowCount: 7, hasMore: false } });
    ws = worksheetReducer(ws, { type: 'setText', id, lang: 'oql', text: 'SELECT A.x FROM A' });
    expect(tooLargeToKeep(activeTab(ws))).toBe(false);
    saveWorksheet(ws, ME, store);
    expect(store.m.get(KEY)).not.toContain('yyyy');
    const back = activeTab(initialWorksheet(null, ME, store));
    expect(tabText(back)).toBe('SELECT A.x FROM A');
    // Still says when it ran and what it returned.
    expect(back.lastRun).toMatchObject({ ranAt: 5, rowCount: 7 });
  });

  it('an oversized tab that never fitted is left out; a worksheet of nothing else keeps one blank tab', () => {
    const store = memoryStore({ 'aran:ws': JSON.stringify({ query: 'SELECT Old.x FROM Old' }) });
    let ws = sheet('SELECT A.x FROM A');
    ws = worksheetReducer(ws, { type: 'open', title: 'Pasted', lang: 'oql', text: big });
    saveWorksheet(ws, ME, store);
    expect(initialWorksheet(null, ME, store).tabs.map((t) => t.title)).toEqual(['Query 1']);

    const only = { tabs: [makeTab('Query 1', 'oql', big)], activeId: '' };
    only.activeId = only.tabs[0].id;
    saveWorksheet(only, ME, store);
    const reloaded = initialWorksheet(null, ME, store);
    // Not the pre-worksheet draft: an empty entry would have read as "no worksheet yet".
    expect(reloaded.tabs.map((t) => tabText(t))).toEqual(['']);
  });
});

describe('withLiveText — the editor\'s buffer laid over the last render', () => {
  it('writes the buffer into its tab, in its tier', () => {
    const ws = sheet('SELECT A.x FROM A');
    const id = ws.tabs[0].id;
    const live = withLiveText(ws, { tabId: id, lang: 'sql', text: 'SELECT 1' });
    expect(live.tabs[0].buffers.sql).toBe('SELECT 1');
    expect(live.tabs[0].buffers.oql).toBe('SELECT A.x FROM A');
  });

  it('hands back the same worksheet object with no buffer, or when the buffer\'s tab is gone', () => {
    const ws = sheet('SELECT A.x FROM A');
    expect(withLiveText(ws, null)).toBe(ws);
    expect(withLiveText(ws, undefined)).toBe(ws);
    expect(withLiveText(ws, { tabId: 'closed', lang: 'oql', text: 'x' })).toBe(ws);
  });
});
