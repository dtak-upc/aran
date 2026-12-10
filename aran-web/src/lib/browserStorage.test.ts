import { afterEach, describe, expect, it, vi } from 'vitest';
import { readStored, readStoredJson, removeStored, storageOrNull, writeStored } from './browserStorage';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

const blocked = {
  getItem: () => { throw new Error('blocked'); },
  setItem: () => { throw new Error('quota'); },
  removeItem: () => { throw new Error('blocked'); },
};

describe('browserStorage', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('reads, writes and removes through the store it finds at call time', () => {
    vi.stubGlobal('localStorage', memoryStorage());
    expect(writeStored('k', '{"a":1}')).toBe(true);
    expect(readStored('k')).toBe('{"a":1}');
    expect(readStoredJson('k')).toEqual({ a: 1 });
    removeStored('k');
    expect(readStored('k')).toBeNull();
  });

  it('never throws when the store is absent, and says the write did not take', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(storageOrNull()).toBeNull();
    expect(readStored('k')).toBeNull();
    expect(readStoredJson('k')).toBeNull();
    expect(writeStored('k', 'v')).toBe(false);
    expect(() => removeStored('k')).not.toThrow();
  });

  it('never throws when every access is refused', () => {
    vi.stubGlobal('localStorage', blocked);
    expect(readStored('k')).toBeNull();
    expect(writeStored('k', 'v')).toBe(false);
    expect(() => removeStored('k')).not.toThrow();
  });

  it('reads a value that does not parse, or an empty one, as nothing', () => {
    const store = memoryStorage();
    vi.stubGlobal('localStorage', store);
    store.setItem('bad', '{not json');
    store.setItem('empty', '');
    expect(readStoredJson('bad')).toBeNull();
    expect(readStoredJson('empty')).toBeNull();
  });
});
