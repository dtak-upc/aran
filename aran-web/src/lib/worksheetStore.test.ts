import { describe, expect, it, vi } from 'vitest';
import {
  accessSummary, bindingOf, conflictCopyTitle, copyTitle, isVersionConflict, openedWorksheet, originNote, productOrigin, saveBody,
} from './worksheetStore';
import {
  hasUnsavedChanges, worksheetKey, initialWorksheet, makeTab, readOnly, saveWorksheet, savedTabText, tabsSignature, worksheetReducer,
  type Worksheet, type WorksheetTab,
} from './worksheetTabs';
import type { Worksheet as SavedWorksheet } from '../services/types';

const saved = (over: Partial<SavedWorksheet> = {}): SavedWorksheet => ({
  id: 'w1', projectId: 'p1', title: 'Monthly papers', ownerId: 'u1', ownerName: 'Ada', ownedByCaller: true,
  version: 3, createdAt: '2026-09-30T10:00:00Z', updatedAt: '2026-09-30T10:15:00Z',
  tabs: [
    {
      id: 't1', title: 'Papers', lang: 'oql', oql: 'SELECT IPaper.title FROM IPaper', sql: '',
      lastRun: { ranAt: '2026-09-30T10:15:00.000Z', lang: 'oql', rowCount: 1000, hasMore: true, plannedMs: 412, ranMs: 35, schemaVersion: 3, access: 'MIXED' },
    },
    { id: 't2', title: 'Debug', lang: 'sql', oql: '', sql: 'SELECT * FROM acm_papers' },
  ],
  ...over,
});

describe('a saved worksheet opens bound, and saves back what it opened (W-B9)', () => {
  it('opens on its tabs, bound at its version, on the tab asked for', () => {
    const ws = openedWorksheet(saved(), 't2');
    expect(ws.tabs.map((t) => t.title)).toEqual(['Papers', 'Debug']);
    expect(ws.activeId).toBe('t2');
    expect(ws.binding).toMatchObject({ id: 'w1', projectId: 'p1', version: 3, ownedByCaller: true, savedTabIds: ['t1', 't2'] });
    expect(ws.tabs[0].lastRun).toMatchObject({ rowCount: 1000, hasMore: true, plannedMs: 412, access: 'MIXED' });
    expect(openedWorksheet(saved(), 'gone').activeId).toBe('t1');
  });

  it('a save sends text and run metadata — never the run\'s text, never a row', () => {
    const ws = openedWorksheet(saved());
    const body = saveBody('  Renamed  ', ws.tabs);
    expect(body.title).toBe('Renamed');
    expect(body.tabs[0]).toEqual({
      id: 't1', title: 'Papers', lang: 'oql', oql: 'SELECT IPaper.title FROM IPaper', sql: '',
      lastRun: { ranAt: '2026-09-30T10:15:00.000Z', lang: 'oql', rowCount: 1000, hasMore: true, plannedMs: 412, ranMs: 35, schemaVersion: 3, access: 'MIXED' },
    });
    expect(JSON.stringify(body)).not.toContain('"rows"');
    expect(body.tabs[1].lastRun).toBeNull();
  });

  it('is unchanged when opened; typing makes it unsaved; running a query does not', () => {
    let ws = openedWorksheet(saved());
    expect(hasUnsavedChanges(ws)).toBe(false);
    ws = worksheetReducer(ws, { type: 'ran', id: 't1', meta: { text: 'x', lang: 'oql', schemaVersion: 3, ranAt: 9, rowCount: 1, hasMore: false } });
    expect(hasUnsavedChanges(ws)).toBe(false);
    ws = worksheetReducer(ws, { type: 'setText', id: 't1', lang: 'oql', text: 'SELECT IPaper.year FROM IPaper' });
    expect(hasUnsavedChanges(ws)).toBe(true);
  });

  it('a save binds to what was SENT: a keystroke made while it was in flight stays unsaved', () => {
    let ws = openedWorksheet(saved());
    ws = worksheetReducer(ws, { type: 'setText', id: 't1', lang: 'oql', text: 'edit one' });
    const sent = ws.tabs;
    ws = worksheetReducer(ws, { type: 'setText', id: 't1', lang: 'oql', text: 'edit two' });
    ws = worksheetReducer(ws, { type: 'bind', binding: bindingOf(saved({ version: 4 }), sent) });
    expect(ws.binding?.version).toBe(4);
    expect(hasUnsavedChanges(ws)).toBe(true);
  });

  it('unsaved scratch tabs count as unsaved work only when they hold text', () => {
    const blank: Worksheet = { tabs: [makeTab('Query 1')], activeId: '' };
    expect(hasUnsavedChanges(blank)).toBe(false);
    expect(hasUnsavedChanges({ ...blank, tabs: [makeTab('Query 1', 'sql', 'SELECT 1')] })).toBe(true);
  });
});

describe('another member\'s worksheet is read-only here (§4.3 S9)', () => {
  const theirs = () => openedWorksheet(saved({ ownedByCaller: false, ownerName: 'Ada' }));

  it('its text, its tab set and its builder tab cannot change', () => {
    const ws = theirs();
    expect(readOnly(ws)).toBe(true);
    expect(worksheetReducer(ws, { type: 'setText', id: 't1', lang: 'oql', text: 'mine' })).toBe(ws);
    expect(worksheetReducer(ws, { type: 'close', id: 't1' })).toBe(ws);
    expect(worksheetReducer(ws, { type: 'builderWrite', id: 't1', text: 'mine' })).toBe(ws);
    expect(hasUnsavedChanges(ws)).toBe(false);
  });

  it('a tab opened from outside starts a worksheet of the user\'s own, unsaved — theirs is left as it is (R2)', () => {
    const ws = worksheetReducer(theirs(), { type: 'open', title: 'From history', lang: 'oql', text: 'SELECT A.* FROM A' });
    expect(ws.binding).toBeNull();
    expect(ws.tabs).toHaveLength(1);
    expect(ws.tabs[0]).toMatchObject({ title: 'From history' });
    expect(readOnly(ws)).toBe(false);
    expect(worksheetReducer(theirs(), { type: 'new' }).binding).toBeNull();
  });

  it('switching its tabs and tiers is reading, not editing', () => {
    const ws = worksheetReducer(theirs(), { type: 'select', id: 't2' });
    expect(ws.activeId).toBe('t2');
    expect(worksheetReducer(ws, { type: 'setLang', id: 't2', lang: 'oql' }).tabs[1].lang).toBe('oql');
  });
});

describe('what a product may record as its origin (W-B10)', () => {
  /** The run on screen: the saved tab's own text, run whole. */
  const ranSaved = { text: 'SELECT IPaper.title FROM IPaper', lang: 'oql' as const, scope: 'all' as const };

  it('the bound worksheet and a tab it holds as saved, with the query the product publishes', () => {
    expect(productOrigin(openedWorksheet(saved()), 't1', 'p1', ranSaved)).toEqual({ originWorksheetId: 'w1', originTabId: 't1' });
    // A statement of a saved tab still came from it: the tab holds that statement.
    const many = openedWorksheet(saved({ tabs: [{ ...saved().tabs[0], oql: 'SELECT IPaper.title FROM IPaper;\nSELECT IPaper.year FROM IPaper' }] }));
    expect(productOrigin(many, 't1', 'p1', { text: 'SELECT IPaper.year FROM IPaper', lang: 'oql', scope: 'statement' }))
      .toEqual({ originWorksheetId: 'w1', originTabId: 't1' });
  });

  it('the worksheet only, for a tab opened since the last save', () => {
    const ws = worksheetReducer(openedWorksheet(saved()), { type: 'open', id: 't9', title: 'New', lang: 'oql', text: 'x' });
    expect(productOrigin(ws, 't9', 'p1', { text: 'x', lang: 'oql', scope: 'all' })).toEqual({ originWorksheetId: 'w1' });
  });

  it('the worksheet only, for a saved tab edited and run since — its saved text is not the product\'s query', () => {
    const edited = worksheetReducer(openedWorksheet(saved()), { type: 'setText', id: 't1', lang: 'oql', text: 'SELECT IPaper.year FROM IPaper' });
    const ranEdit = { text: 'SELECT IPaper.year FROM IPaper', lang: 'oql' as const, scope: 'all' as const };
    expect(productOrigin(edited, 't1', 'p1', ranEdit)).toEqual({ originWorksheetId: 'w1' });
    // Nor when the tier that ran is not the one saved with that text.
    expect(productOrigin(openedWorksheet(saved()), 't1', 'p1', { ...ranSaved, lang: 'sql' })).toEqual({ originWorksheetId: 'w1' });
    // Once saved with it, the tab is recorded.
    const resaved = worksheetReducer(edited, { type: 'bind', binding: bindingOf(saved({ version: 4 }), edited.tabs) });
    expect(productOrigin(resaved, 't1', 'p1', ranEdit)).toEqual({ originWorksheetId: 'w1', originTabId: 't1' });
  });

  it('nothing for unsaved tabs, or for a product saved to another project', () => {
    expect(productOrigin({ tabs: [makeTab('Q')], activeId: '' }, 'x', 'p1', ranSaved)).toBeNull();
    expect(productOrigin(openedWorksheet(saved()), 't1', 'p2', ranSaved)).toBeNull();
  });

  it('the dialog says which, or why not — and what would change it', () => {
    expect(originNote(openedWorksheet(saved()), 't1', 'p1', ranSaved)).toBe('It will record that it came from worksheet “Monthly papers”, tab “Papers”.');
    const unsavedTab = worksheetReducer(openedWorksheet(saved()), { type: 'open', id: 't9', title: 'New', lang: 'oql', text: 'x' });
    const ranX = { text: 'x', lang: 'oql' as const, scope: 'all' as const };
    expect(originNote(unsavedTab, 't9', 'p1', ranX)).toContain('This tab is not saved in it yet');
    // A worksheet-only origin leaves no trace once the worksheet is deleted (the FK nulls it and
    // no tab id remains): the dialog says so before the choice, not after.
    expect(originNote(unsavedTab, 't9', 'p1', ranX)).toContain('if the worksheet is deleted later, the product will no longer say where it came from');
    const edited = worksheetReducer(openedWorksheet(saved()), { type: 'setText', id: 't1', lang: 'oql', text: 'SELECT IPaper.year FROM IPaper' });
    expect(originNote(edited, 't1', 'p1', { text: 'SELECT IPaper.year FROM IPaper', lang: 'oql', scope: 'all' }))
      .toContain('saved there with a different query than the one this product publishes');
    expect(originNote(openedWorksheet(saved()), 't1', 'p2', ranSaved)).toContain('another project than “Monthly papers”');
    expect(originNote({ tabs: [makeTab('Q')], activeId: '' }, 'x', 'p1', ranSaved)).toContain('Save the worksheet first');
  });
});

describe('small rules', () => {
  it('summarises how a run read its sources', () => {
    expect(accessSummary(undefined)).toBeNull();
    expect(accessSummary([{ view: 'u_a', classIri: null, datasetId: 'a', access: 'MATERIALIZED' }])).toBe('MATERIALIZED');
    expect(accessSummary([
      { view: 'u_a', classIri: null, datasetId: 'a', access: 'MATERIALIZED' },
      { view: 'u_b', classIri: null, datasetId: 'b', access: 'FEDERATED' },
    ])).toBe('MIXED');
    expect(accessSummary([{ view: 'u_a', classIri: null, datasetId: 'a', access: 'UNKNOWN' }])).toBeNull();
  });

  it('names copies within the store\'s 200-character cap', () => {
    expect(copyTitle('X')).toBe('Copy of X');
    expect(conflictCopyTitle('X')).toBe('X (my copy)');
    expect(conflictCopyTitle('y'.repeat(200))).toHaveLength(200);
    expect(copyTitle('y'.repeat(200))).toHaveLength(200);
  });

  it('tells a version conflict from any other refusal', () => {
    expect(isVersionConflict({ errorCode: 'VERSION_CONFLICT' })).toBe(true);
    expect(isVersionConflict({ errorCode: 'NAME_TAKEN' })).toBe(false);
    expect(isVersionConflict(null)).toBe(false);
  });
});

describe('the browser keeps the binding with the tabs, so a reload keeps both', () => {
  function memoryStore() {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); }, m };
  }
  const me = { tenantId: 't1', userId: 'u-me' };

  it('round-trips the binding, edits and all', () => {
    const store = memoryStore();
    const ws = worksheetReducer(openedWorksheet(saved()), { type: 'setText', id: 't1', lang: 'oql', text: 'edited' });
    saveWorksheet(ws, me, store);
    const back = initialWorksheet(null, me, store);
    expect(back.binding).toEqual(ws.binding);
    expect(hasUnsavedChanges(back)).toBe(true);
  });

  it('drops a malformed binding and keeps the tabs as unsaved work, never misbound', () => {
    const store = memoryStore();
    const tab = makeTab('Query 1', 'oql', 'SELECT A.* FROM A');
    store.setItem(worksheetKey(me)!, JSON.stringify({ version: 1, tabs: [tab], activeId: tab.id, binding: { id: 'w1' } }));
    const back = initialWorksheet(null, me, store);
    expect(back.binding ?? null).toBeNull();
    expect(back.tabs[0].buffers.oql).toBe('SELECT A.* FROM A');
  });

  it('a shared link opens beside a saved worksheet’s blank tab, not over it', () => {
    const store = memoryStore();
    saveWorksheet(openedWorksheet(saved({ tabs: [{ id: 't1', title: 'Blank', lang: 'oql', oql: '', sql: '' }] })), me, store);
    const ws = initialWorksheet({ text: 'SELECT B.* FROM B', lang: 'oql' }, me, store);
    expect(ws.tabs.map((t) => t.title)).toEqual(['Blank', 'Shared query']);
    expect(ws.binding?.id).toBe('w1');
  });
});

describe('the signature is computed once per tabs array, and one tab per keystroke (C1)', () => {
  const rowOf = (t: WorksheetTab) => [t.id, t.title, t.lang, t.buffers.oql, t.buffers.sql];

  it('reads the same as serializing every tab, and is not serialized again for the same tabs', () => {
    const tabs = [makeTab('A', 'oql', 'SELECT A.x FROM A'), makeTab('B', 'sql', 'SELECT 1'), makeTab('C')];
    // A keystroke: a new array in which one tab is new.
    const next = [tabs[0], { ...tabs[1], buffers: { ...tabs[1].buffers, sql: 'SELECT 2' } }, tabs[2]];
    const expected = [JSON.stringify(tabs.map(rowOf)), JSON.stringify(next.map(rowOf))];
    const spy = vi.spyOn(JSON, 'stringify');
    try {
      const first = tabsSignature(tabs);
      expect(spy).toHaveBeenCalledTimes(3);
      expect(first).toBe(expected[0]);
      spy.mockClear();
      expect(tabsSignature(tabs)).toBe(first);
      expect(spy).not.toHaveBeenCalled();
      // Only the tab the keystroke changed is serialized.
      expect(tabsSignature(next)).toBe(expected[1]);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('parses a saved version once, however many times the dialog asks for a tab of it', () => {
    let ws = openedWorksheet(saved());
    ws = worksheetReducer(ws, { type: 'setText', id: 't1', lang: 'oql', text: 'edited' });
    const binding = ws.binding!;
    const spy = vi.spyOn(JSON, 'parse');
    try {
      for (let i = 0; i < 5; i++) {
        expect(savedTabText(binding, 't1', 'oql')).toBe('SELECT IPaper.title FROM IPaper');
        originNote(ws, 't1', binding.projectId, { text: 'edited', lang: 'oql', scope: 'all' });
        expect(hasUnsavedChanges(ws)).toBe(true);
      }
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });
});
