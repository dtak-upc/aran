import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The one theme rule (UI audit J8-F20): a remembered explicit choice wins; with none, the theme is
 * the operating system's and follows it as it changes. Before, the OS preference was ignored and
 * the light skin was forced on a dark-OS user until they found the switch.
 */

type Listener = (e: { matches: boolean }) => void

function fakeOs(dark: boolean) {
  const listeners: Listener[] = []
  const query = {
    matches: dark,
    media: '(prefers-color-scheme: dark)',
    addEventListener: (_: string, l: Listener) => listeners.push(l),
    removeEventListener: () => {},
  }
  vi.stubGlobal('matchMedia', vi.fn(() => query))
  window.matchMedia = globalThis.matchMedia
  return {
    set(next: boolean) {
      query.matches = next
      for (const l of listeners) l({ matches: next })
    },
  }
}

async function freshTheme() {
  vi.resetModules()
  return import('./theme')
}

describe('theme', () => {
  beforeEach(() => {
    document.documentElement.className = ''
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('with no saved choice, follows the operating system — and keeps following it', async () => {
    const os = fakeOs(true)
    const { initTheme, useTheme } = await freshTheme()
    initTheme()
    expect(document.documentElement).toHaveClass('dark')
    expect(document.documentElement).not.toHaveClass('light')
    expect(useTheme.getState()).toMatchObject({ mode: 'dark', explicit: false })

    os.set(false)
    expect(document.documentElement).toHaveClass('light')
    expect(useTheme.getState().mode).toBe('light')
  })

  it('an explicit choice is remembered, wins over the OS, and stops the following', async () => {
    const os = fakeOs(true)
    const { initTheme, useTheme } = await freshTheme()
    initTheme()
    useTheme.getState().setTheme('light')
    expect(localStorage.getItem('aran.ui.theme')).toBe('light')
    expect(document.documentElement).toHaveClass('light')

    os.set(true)
    expect(document.documentElement).toHaveClass('light')
    expect(useTheme.getState()).toMatchObject({ mode: 'light', explicit: true })

    // A reload reads the saved choice, not the OS.
    const again = await freshTheme()
    again.initTheme()
    expect(again.useTheme.getState()).toMatchObject({ mode: 'light', explicit: true })
  })

  it('"System" forgets the choice and follows the OS again', async () => {
    const os = fakeOs(false)
    const { initTheme, useTheme } = await freshTheme()
    initTheme()
    useTheme.getState().setPreference('dark')
    expect(useTheme.getState()).toMatchObject({ mode: 'dark', explicit: true })

    useTheme.getState().setPreference('system')
    expect(localStorage.getItem('aran.ui.theme')).toBeNull()
    expect(useTheme.getState()).toMatchObject({ mode: 'light', explicit: false })
    expect(document.documentElement).toHaveClass('light')
    os.set(true)
    expect(document.documentElement).toHaveClass('dark')
  })

  it("a 'light' the old key holds is nobody's choice — it was written on every start — so the OS wins", async () => {
    // Every browser that opened Aran before C4 holds one (C4 review).
    localStorage.setItem('aran.ui.mode', 'light')
    fakeOs(true)
    const { initTheme, useTheme } = await freshTheme()
    initTheme()
    expect(useTheme.getState()).toMatchObject({ mode: 'dark', explicit: false })
    expect(document.documentElement).toHaveClass('dark')
    expect(localStorage.getItem('aran.ui.mode')).toBeNull()
  })

  it("a 'dark' the old key holds was a choice (light was the default), and moves to the new key", async () => {
    localStorage.setItem('aran.ui.mode', 'dark')
    fakeOs(false)
    const { initTheme, useTheme } = await freshTheme()
    initTheme()
    expect(useTheme.getState()).toMatchObject({ mode: 'dark', explicit: true })
    expect(localStorage.getItem('aran.ui.theme')).toBe('dark')
    expect(localStorage.getItem('aran.ui.mode')).toBeNull()
  })

  it('a light OS and nothing saved is light (the default face)', async () => {
    fakeOs(false)
    const { initTheme, useTheme } = await freshTheme()
    initTheme()
    expect(useTheme.getState().mode).toBe('light')
    expect(document.documentElement).toHaveClass('light')
  })
})

/**
 * index.html decides the theme before any CSS or module loads, so nothing flashes; it must make the
 * same decision theme.ts makes, legacy key included. Run here as the browser runs it.
 */
describe("index.html's first-paint script", () => {
  const html = readFileSync(join(process.cwd(), 'index.html'), 'utf8')
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1]

  function firstPaint(saved: Record<string, string>, osDark: boolean): string {
    document.documentElement.className = ''
    localStorage.clear()
    for (const [k, v] of Object.entries(saved)) localStorage.setItem(k, v)
    fakeOs(osDark)
    new Function(script)()
    vi.unstubAllGlobals()
    return document.documentElement.className
  }

  it.each([
    [{}, true, 'dark'],
    [{}, false, 'light'],
    [{ 'aran.ui.mode': 'light' }, true, 'dark'],
    [{ 'aran.ui.mode': 'dark' }, false, 'dark'],
    [{ 'aran.ui.theme': 'light' }, true, 'light'],
    [{ 'aran.ui.theme': 'dark', 'aran.ui.mode': 'light' }, false, 'dark'],
  ])('saved %o with a dark OS %s paints %s', (saved, osDark, expected) => {
    expect(firstPaint(saved as Record<string, string>, osDark as boolean)).toBe(expected)
  })
})
