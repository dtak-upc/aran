/**
 * The workbench's keyboard shortcuts as a person on this platform presses them (audit §4.3 S1:
 * "platform-correct shortcut hints"). CodeMirror binds `Mod` to ⌘ on Apple platforms and Ctrl
 * elsewhere; the hints follow the same rule, so they never name a key that does nothing.
 * Completion is Ctrl+Space everywhere — ⌘Space is Spotlight's.
 */

export type Shortcut = 'run' | 'runStatement' | 'explain' | 'suggest' | 'panel' | 'save';

const APPLE: Record<Shortcut, string> = {
  run: '⌘↵',
  runStatement: '⌥⌘↵',
  explain: '⇧⌘↵',
  suggest: '⌃Space',
  panel: '⌘B',
  save: '⌘S',
};

const OTHER: Record<Shortcut, string> = {
  run: 'Ctrl+Enter',
  runStatement: 'Ctrl+Alt+Enter',
  explain: 'Ctrl+Shift+Enter',
  suggest: 'Ctrl+Space',
  panel: 'Ctrl+B',
  save: 'Ctrl+S',
};

/** Whether the platform is Apple's, read the way CodeMirror reads it (the user agent's platform). */
export function isApple(nav: Pick<Navigator, 'platform' | 'userAgent'> | undefined = globalThis.navigator): boolean {
  if (!nav) return false;
  return /Mac|iPhone|iPad|iPod/.test(nav.platform || nav.userAgent || '');
}

export function shortcut(which: Shortcut, apple: boolean = isApple()): string {
  return (apple ? APPLE : OTHER)[which];
}

/**
 * Whether a key press is the letter `letter` (a–z) of a Ctrl/⌘ shortcut. A Latin layout names the
 * letter in `key` (Dvorak's ⌘S is the key labelled S, wherever it sits). A non-Latin layout does
 * not — Ctrl+S on a Russian layout is `key: 'ы'` — so there the physical key (`code`) decides, as
 * browsers do for their own shortcuts; otherwise Ctrl+S would fall through to "save page".
 */
export function isShortcutLetter(e: Pick<KeyboardEvent, 'key' | 'code'>, letter: string): boolean {
  const key = e.key.toLowerCase();
  if (key === letter) return true;
  return !/^[a-z]$/.test(key) && e.code === `Key${letter.toUpperCase()}`;
}
