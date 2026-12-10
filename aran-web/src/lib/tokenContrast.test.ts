import { describe, expect, it } from 'vitest'
import { CHIP_TONES, type ChipTone } from '@/components/ui/chipTones'
import { contrastRatio, over, rgb, skinTokens, type Rgb } from '@/test/contrast'

/**
 * WCAG 2.2 AA for the design tokens, in both skins (UI audit J8-F11 / J6-F13, D2).
 *
 * The palette used to be checked one component at a time, after a user's screenshot: the light
 * skin's `--success` was 4.33:1 on a white card, `text-emerald-400` 2.5:1, a READY chip's label
 * 1.55–2.72:1. The check now sits on the tokens themselves, read from `index.css`, so a palette
 * edit that drops any pair below its threshold fails here rather than in a contrast audit:
 *
 * - **Text** (1.4.3, 4.5:1): every text token on every surface it is drawn on — the page, a card,
 *   a muted fill, a secondary fill — and each status token on its own 10 % and 15 % tint over the
 *   page and a card, which is what a chip is (`CHIP_TONES`, read from the primitive).
 * - **Filled controls** (4.5:1): the foreground token on the fill it is printed over.
 * - **Non-text** (1.4.11, 3:1): the focus ring and the status colours as a dot or an icon.
 *
 * Known and registered, not asserted: form-field and card hairlines (`--border`, `--input`) are
 * decorative 1.1–1.5:1 lines, and the d3 canvases paint node colours from hex literals.
 */

const SKINS: Array<[name: string, selector: ':root' | '.light']> = [
  ['Field Notes (light, the default)', '.light'],
  ['Graphite (dark)', ':root'],
]

const SURFACES = ['background', 'card', 'muted', 'secondary']
const TEXT_TOKENS = ['foreground', 'muted-foreground', 'primary', 'accent', 'success', 'warning', 'error', 'info']
const STATUS_TOKENS = ['primary', 'success', 'warning', 'error', 'info']

describe.each(SKINS)('%s', (_skin, selector) => {
  const t = skinTokens(selector)
  const at = (name: string): Rgb => {
    expect(t[name], `--${name} in ${selector}`).toMatch(/^#[0-9a-fA-F]{6}$/)
    return rgb(t[name])
  }

  describe('text tokens reach 4.5:1 on every surface', () => {
    for (const text of TEXT_TOKENS) {
      for (const surface of SURFACES) {
        it(`--${text} on --${surface}`, () => {
          expect(contrastRatio(at(text), at(surface))).toBeGreaterThanOrEqual(4.5)
        })
      }
    }
  })

  describe('a status token on its own tint (a chip) reaches 4.5:1', () => {
    for (const token of STATUS_TOKENS) {
      for (const alpha of [0.1, 0.15]) {
        for (const surface of ['card', 'background']) {
          it(`--${token} on --${token} at ${alpha * 100} % over --${surface}`, () => {
            expect(contrastRatio(at(token), over(at(token), alpha, at(surface)))).toBeGreaterThanOrEqual(4.5)
          })
        }
      }
    }
  })

  describe('every Chip tone is a token pair that passes', () => {
    for (const tone of Object.keys(CHIP_TONES) as ChipTone[]) {
      it(`tone "${tone}" (${CHIP_TONES[tone]})`, () => {
        const classes = CHIP_TONES[tone].split(/\s+/)
        const text = classes.find((c) => c.startsWith('text-'))!.slice('text-'.length)
        const fill = classes.find((c) => c.startsWith('bg-'))!.slice('bg-'.length)
        const [fillToken, fillAlpha] = fill.split('/')
        const painted = fillAlpha === undefined
          ? [at(fillToken)]
          : ['card', 'background'].map((s) => over(at(fillToken), Number(fillAlpha) / 100, at(s)))
        for (const bg of painted) expect(contrastRatio(at(text), bg)).toBeGreaterThanOrEqual(4.5)
      })
    }
  })

  describe('a foreground token on its fill reaches 4.5:1', () => {
    it.each([
      ['primary-foreground', 'primary', 'the sign-in button, the jobs count, the skip link'],
      ['accent-foreground', 'accent', 'the admin accents'],
      ['destructive-foreground', 'destructive', 'a job card’s failure box; the drawer’s load error'],
    ])('--%s on --%s (%s)', (text, fill) => {
      expect(contrastRatio(at(text), at(fill))).toBeGreaterThanOrEqual(4.5)
    })
  })

  describe('non-text colour reaches 3:1 (1.4.11)', () => {
    it.each([
      ['ring', 'background'],
      ['ring', 'card'],
      ...STATUS_TOKENS.flatMap((token) => [[token, 'background'], [token, 'card']]),
    ])('--%s on --%s: the focus ring, a status dot, an icon', (a, b) => {
      expect(contrastRatio(at(a), at(b))).toBeGreaterThanOrEqual(3)
    })
  })
})
