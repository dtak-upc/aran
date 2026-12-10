/**
 * This browser's `localStorage`, for per-browser conveniences only — a remembered layout, project,
 * dismissal or tour flag, never state the app owes the user. Every access is guarded: the store can
 * be absent (Node, where the unit tests run), blocked or full (private mode), and a convenience must
 * never be why a page fails. It is looked up on each call, never captured at load, so a test can
 * stub it after import.
 */
export type KeyValueStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function storageOrNull(): KeyValueStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** The stored string, or null when there is none or the store cannot be read. */
export function readStored(key: string): string | null {
  try {
    return storageOrNull()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** The stored value parsed as JSON, or null when there is none, it cannot be read or it does not parse. */
export function readStoredJson(key: string): unknown {
  const raw = readStored(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

/** Whether the write took: false when the store is absent, blocked or full. */
export function writeStored(key: string, value: string): boolean {
  try {
    const storage = storageOrNull();
    if (!storage) return false;
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function removeStored(key: string): void {
  try {
    storageOrNull()?.removeItem(key);
  } catch {
    // Absent or blocked: there is nothing this browser could have kept to remove.
  }
}
