import { vi } from 'vitest'

/**
 * A window width for a jsdom test (D1). jsdom has no layout and no `matchMedia`, so the shell
 * reads as the full desktop one; a test that is about the icon rail or the drawer says how wide
 * the window is, and can resize it. Only `(min-width: Npx)` queries are answered — anything else
 * (`prefers-color-scheme`) reads as not matching, as in a light, unprompted browser.
 *
 * Restore with `vi.unstubAllGlobals()` in the test's `afterEach`.
 */
export function stubViewport(width: number): { resize: (next: number) => void } {
  let current = width
  const listeners = new Set<() => void>()
  const make = (query: string): MediaQueryList => {
    const min = /min-width:\s*(\d+)px/.exec(query)
    return {
      get matches() {
        return min ? current >= Number(min[1]) : false
      },
      media: query,
      onchange: null,
      addEventListener: (_type: string, cb: () => void) => { listeners.add(cb) },
      removeEventListener: (_type: string, cb: () => void) => { listeners.delete(cb) },
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => true,
    } as unknown as MediaQueryList
  }
  vi.stubGlobal('matchMedia', make)
  window.matchMedia = make
  return {
    resize(next) {
      current = next
      for (const cb of [...listeners]) cb()
    },
  }
}
