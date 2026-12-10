import { describe, expect, it } from 'vitest';
import { isApple, isShortcutLetter, shortcut } from './shortcuts';

describe('platform-correct shortcut hints', () => {
  it('names ⌘ on Apple platforms and Ctrl elsewhere, the way CodeMirror binds Mod', () => {
    expect(isApple({ platform: 'MacIntel', userAgent: '' })).toBe(true);
    expect(isApple({ platform: 'Win32', userAgent: '' })).toBe(false);
    expect(isApple({ platform: '', userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' })).toBe(false);
    expect(shortcut('run', true)).toBe('⌘↵');
    expect(shortcut('run', false)).toBe('Ctrl+Enter');
    expect(shortcut('runStatement', false)).toBe('Ctrl+Alt+Enter');
  });

  it('suggests with Ctrl+Space on every platform — ⌘Space is Spotlight', () => {
    expect(shortcut('suggest', true)).toBe('⌃Space');
    expect(shortcut('suggest', false)).toBe('Ctrl+Space');
  });
});

describe('isShortcutLetter', () => {
  it('reads the letter a Latin layout names, wherever the key sits', () => {
    expect(isShortcutLetter({ key: 's', code: 'KeyS' }, 's')).toBe(true);
    expect(isShortcutLetter({ key: 'S', code: 'KeyS' }, 's')).toBe(true);
    // Dvorak: the key labelled S is QWERTY's semicolon; the one in S's place types "o".
    expect(isShortcutLetter({ key: 's', code: 'Semicolon' }, 's')).toBe(true);
    expect(isShortcutLetter({ key: 'o', code: 'KeyS' }, 's')).toBe(false);
  });

  it('falls back to the physical key on a non-Latin layout, as browsers do', () => {
    expect(isShortcutLetter({ key: 'ы', code: 'KeyS' }, 's')).toBe(true);
    expect(isShortcutLetter({ key: 'σ', code: 'KeyS' }, 's')).toBe(true);
    expect(isShortcutLetter({ key: 'и', code: 'KeyB' }, 'b')).toBe(true);
    expect(isShortcutLetter({ key: 'ы', code: 'KeyD' }, 's')).toBe(false);
  });
});
