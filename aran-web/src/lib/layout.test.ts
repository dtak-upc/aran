import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { APP_MIN_WIDTH, BREAKPOINTS, shellModeFor } from './layout'

/**
 * The shell's responsive contract (D1; audit J8-F15, J7-F22): which window width gets which shell,
 * and the one declared minimum width. The numbers live in `layout.ts`; the stylesheets that must
 * agree with them are read here, so a breakpoint edited in one place and not the other fails.
 */

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

describe('shellModeFor', () => {
  it('is the labelled rail from 1280 px, the icon rail from 768 px, a drawer below', () => {
    expect(shellModeFor(1920)).toBe('full')
    expect(shellModeFor(1440)).toBe('full')
    expect(shellModeFor(1280)).toBe('full')
    expect(shellModeFor(1279)).toBe('icons')
    expect(shellModeFor(1024)).toBe('icons')
    expect(shellModeFor(768)).toBe('icons')
    expect(shellModeFor(767)).toBe('drawer')
    expect(shellModeFor(390)).toBe('drawer')
    expect(shellModeFor(APP_MIN_WIDTH)).toBe('drawer')
  })

  it('leaves the Playwright suite\'s 1280 px desktop viewport on the full rail', () => {
    // Desktop Chrome's default viewport is 1280 x 720; the suite's page objects assume the labels.
    expect(shellModeFor(1280)).toBe('full')
  })
})

describe('the numbers agree with the stylesheets', () => {
  it('the declared minimum width is the CSS custom property the shell\'s min-width reads', () => {
    expect(read('../index.css')).toMatch(new RegExp(`--app-min-width:\\s*${APP_MIN_WIDTH}px`))
  })

  it('the administration shell becomes tabs at the width the workspace becomes a drawer', () => {
    expect(read('../layouts/admin-shell.css')).toContain(`@media (max-width: ${BREAKPOINTS.drawer - 1}px)`)
  })

  it('the breakpoints are Tailwind\'s md and xl, so the `md:` and `xl:` utilities say the same', () => {
    expect(BREAKPOINTS.drawer).toBe(768)
    expect(BREAKPOINTS.rail).toBe(1280)
  })
})
