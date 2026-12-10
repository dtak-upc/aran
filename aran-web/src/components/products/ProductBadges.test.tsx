import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { AccessBadge, StatusBadge } from './ProductBadges'
import type { DataProductStatus } from '@/services/types'

/**
 * A product's chips are on the products list, the product page, a cube's row and — since C1 — the
 * dataset, class and repository pages. The palette's -400 shades on a 15% tint read below WCAG AA
 * on the light skin (emerald-400 on white is ~2.5:1), so the chips take the skin's tokens, whose
 * light and dark values are chosen for contrast (review of C1).
 */
const PALE = /\btext-(emerald|amber|rose|red|sky|violet|purple|green)-(50|100|200|300|400)\b/

describe('the product chips', () => {
  it('every status is on a token, never a pale palette shade', () => {
    const tone: Record<DataProductStatus, string> = {
      DRAFT: 'text-muted-foreground',
      MATERIALIZING: 'text-primary',
      READY: 'text-success',
      STALE: 'text-warning',
      FAILED: 'text-error',
    }
    for (const [status, cls] of Object.entries(tone) as [DataProductStatus, string][]) {
      const html = renderToStaticMarkup(<StatusBadge status={status} />)
      expect(html, status).toContain(cls)
      expect(html, status).not.toMatch(PALE)
    }
  })

  it('both access modes are on tokens', () => {
    for (const mode of ['MATERIALIZED', 'VIRTUAL'] as const) {
      expect(renderToStaticMarkup(<AccessBadge mode={mode} />), mode).not.toMatch(PALE)
    }
  })
})
