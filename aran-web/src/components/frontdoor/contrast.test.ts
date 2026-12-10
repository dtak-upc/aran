import { describe, expect, it } from 'vitest'
import { contrastRatio, over, rgb, skinTokens, type Rgb } from '@/test/contrast'

/**
 * WCAG AA (4.5:1) for the small text the front door puts on tinted panels, in both skins — the
 * owner's standing rule for the UI sessions. Muted text on a 5 % tint of the primary or warning
 * token is the pair this package introduced (the first-run card and the demo notice); the
 * tokens come from index.css and the tint is composited over the page the way the browser paints
 * it, so a token change that drops a pair below AA fails here rather than in an audit.
 */

const SKINS: Array<[name: string, palette: Record<string, string>]> = [
  ['Graphite (dark)', skinTokens(':root')],
  ['Field Notes (light)', skinTokens('.light')],
]

describe('front-door text on its panels', () => {
  const surfaces: Array<[label: string, paint: (p: Record<string, string>) => Rgb]> = [
    ['the page', (p) => rgb(p.background)],
    ['the first-run card (5 % primary over the page)', (p) => over(rgb(p.primary), 0.05, rgb(p.background))],
    ['the demo notice (5 % warning over the page)', (p) => over(rgb(p.warning), 0.05, rgb(p.background))],
    ['the help disclosure (15 % muted over the page)', (p) => over(rgb(p.muted), 0.15, rgb(p.background))],
    ['the failure alert (5 % error over the page)', (p) => over(rgb(p.error), 0.05, rgb(p.background))],
  ]
  const texts = ['foreground', 'muted-foreground', 'primary'] as const

  it('reads every token it needs from both skins', () => {
    for (const [, palette] of SKINS) {
      for (const token of ['background', 'foreground', 'muted-foreground', 'muted', 'primary', 'warning', 'error']) {
        expect(palette[token], token).toMatch(/^#[0-9A-Fa-f]{6}$/)
      }
    }
  })

  for (const [skin, palette] of SKINS) {
    for (const [surface, paint] of surfaces) {
      for (const text of texts) {
        it(`${text} on ${surface} in ${skin}`, () => {
          expect(contrastRatio(rgb(palette[text]), paint(palette))).toBeGreaterThanOrEqual(4.5)
        })
      }
    }
  }
})
