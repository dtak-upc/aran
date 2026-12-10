import { describe, expect, it } from 'vitest';
import {
  EDITOR_DEFAULT, EDITOR_MIN, LAYOUT_KEY, LEFT_DEFAULT, LEFT_MAX, LEFT_MIN, clampEditor, clampLeft, loadLayout, saveLayout,
} from './workbenchLayout';

function memoryStore(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, m };
}

describe('the worksheet layout (audit §4.3 S1)', () => {
  it('the left panel drags between 220 and 480 px', () => {
    expect(clampLeft(100)).toBe(LEFT_MIN);
    expect(clampLeft(900)).toBe(LEFT_MAX);
    expect(clampLeft(300.4)).toBe(300);
  });

  it('the editor keeps a floor and leaves the results room', () => {
    expect(clampEditor(10)).toBe(EDITOR_MIN);
    expect(clampEditor(700, 600)).toBe(480);
  });

  it('a narrow window starts with the panel as a rail; a wide one with it open', () => {
    expect(loadLayout(1200, memoryStore())).toEqual({ left: LEFT_DEFAULT, collapsed: true, editor: EDITOR_DEFAULT });
    expect(loadLayout(1440, memoryStore()).collapsed).toBe(false);
  });

  it('a stored choice wins over the viewport, and survives a round trip', () => {
    const store = memoryStore();
    saveLayout({ left: 360, collapsed: false, editor: 300 }, store);
    expect(loadLayout(1100, store)).toEqual({ left: 360, collapsed: false, editor: 300 });
  });

  it('a corrupt or blocked store means the defaults, never a crash', () => {
    expect(loadLayout(1440, memoryStore({ [LAYOUT_KEY]: '{not json' })).left).toBe(LEFT_DEFAULT);
    expect(loadLayout(1440, memoryStore({ [LAYOUT_KEY]: '{"left":"wide","editor":9999}' })))
      .toEqual({ left: LEFT_DEFAULT, collapsed: false, editor: 9999 });
    const throwing = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
    expect(loadLayout(1440, throwing).left).toBe(LEFT_DEFAULT);
    expect(() => saveLayout({ left: 300, collapsed: false, editor: 200 }, throwing)).not.toThrow();
  });
});
