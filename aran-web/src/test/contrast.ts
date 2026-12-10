/// <reference types="node" />
import { readFileSync } from 'node:fs'

// WCAG 2.x contrast arithmetic over the skins' tokens, read from `index.css` — one copy for the
// token-contrast tests, each of which keeps its own pairs, surfaces and thresholds.

export type Rgb = [number, number, number]

const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8')

/**
 * The `--name: #hex` declarations of the first block opened by `selector` (`:root` is Graphite,
 * the dark skin; `.light` is Field Notes). A missing block throws rather than reading as a skin
 * with no tokens.
 */
export function skinTokens(selector: ':root' | '.light'): Record<string, string> {
  const start = css.indexOf(`${selector} {`)
  if (start < 0) throw new Error(`no ${selector} block in index.css`)
  const body = css.slice(start, css.indexOf('}', start))
  const out: Record<string, string> = {}
  for (const m of body.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) out[m[1]] = m[2]
  return out
}

export const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb

export function luminance([r, g, b]: Rgb): number {
  const lin = (c: number) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

export function contrastRatio(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/** `fg` at `alpha` painted over the opaque `bg`, as the browser composites `bg-token/NN`. */
export const over = (fg: Rgb, alpha: number, bg: Rgb): Rgb => fg.map((c, i) => c * alpha + bg[i] * (1 - alpha)) as Rgb
