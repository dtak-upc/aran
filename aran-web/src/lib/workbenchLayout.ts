/**
 * The worksheet shell's remembered layout (audit §4.3 S1): the left panel's width (220–480 px,
 * 280 by default) and whether it is collapsed to its 40 px rail, and the editor's height above the
 * results splitter. Kept per browser in try/catch localStorage under an `aran:wb:` key — a
 * preference, not a record, so a blocked or corrupt store only means the defaults.
 */
import { storageOrNull, type KeyValueStore } from './browserStorage';

export const LEFT_MIN = 220;
export const LEFT_MAX = 480;
export const LEFT_DEFAULT = 280;
export const EDITOR_MIN = 96;
export const EDITOR_DEFAULT = 220;
/** Below this width the left panel starts as a rail (§4.3 S1: 1024–1279 px). */
export const RAIL_BELOW = 1280;
/** Below this width the left panel is an overlay drawer rather than a column. */
export const DRAWER_BELOW = 1024;

export const LAYOUT_KEY = 'aran:wb:layout';

export interface WorkbenchLayout {
  left: number;
  collapsed: boolean;
  editor: number;
}

export function clampLeft(px: number): number {
  return Math.round(Math.min(LEFT_MAX, Math.max(LEFT_MIN, px)));
}

/** The editor's height, leaving the results at least `minResults` of `available`. */
export function clampEditor(px: number, available = Number.POSITIVE_INFINITY, minResults = 120): number {
  const max = Math.max(EDITOR_MIN, available - minResults);
  return Math.round(Math.min(max, Math.max(EDITOR_MIN, px)));
}

type LayoutStore = Pick<KeyValueStore, 'getItem' | 'setItem'>;

/**
 * The stored layout, else the defaults for this viewport: a narrow window starts with the left
 * panel as a rail, so the editor gets the room; a stored choice wins over that.
 */
export function loadLayout(viewportWidth: number, storage: LayoutStore | null = storageOrNull()): WorkbenchLayout {
  const fallback: WorkbenchLayout = { left: LEFT_DEFAULT, collapsed: viewportWidth < RAIL_BELOW, editor: EDITOR_DEFAULT };
  try {
    const raw = storage?.getItem(LAYOUT_KEY);
    if (!raw) return fallback;
    const v = JSON.parse(raw) as Partial<WorkbenchLayout>;
    return {
      left: typeof v.left === 'number' && Number.isFinite(v.left) ? clampLeft(v.left) : fallback.left,
      collapsed: typeof v.collapsed === 'boolean' ? v.collapsed : fallback.collapsed,
      editor: typeof v.editor === 'number' && Number.isFinite(v.editor) ? clampEditor(v.editor) : fallback.editor,
    };
  } catch {
    return fallback;
  }
}

export function saveLayout(layout: WorkbenchLayout, storage: LayoutStore | null = storageOrNull()): void {
  try {
    storage?.setItem(LAYOUT_KEY, JSON.stringify(layout));
  } catch {
    // Unavailable or full: the layout is a preference, restored best-effort.
  }
}
