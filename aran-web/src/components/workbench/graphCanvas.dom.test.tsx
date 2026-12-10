import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import type { WorkbenchClass, MappedEdge } from '@/lib/workbenchModel'
import { edgeKey } from '@/lib/workbenchModel'
import { GraphCanvas } from './GraphCanvas'

/**
 * The schema map draws its text on the skin's tokens (D2, review of UD1): an edge label on the
 * join the query uses was `#E8B339`, about 1.9:1 on the light skin's white card, and the lasso
 * hint `#5DA8F8`, about 2.4:1. axe does not read SVG text, so the contract is held here — the
 * label follows `--warning` and the hint `--info`, which `tokenContrast.test` holds to 4.5:1 on
 * the card in both skins.
 */

function cls(name: string): WorkbenchClass {
  return {
    iri: `http://ex.org/${name}`, name, intView: `int_${name}`, rowCount: 10, enforcedConstraintCount: 0,
    sources: [], fields: [],
  } as unknown as WorkbenchClass
}

const EDGE: MappedEdge = { name: 'hasAuthor', from: 'Int_acm', to: 'Int_researchers' }
const CATALOG = {
  classes: [cls('Int_acm'), cls('Int_researchers')],
  edges: [EDGE],
}

describe('GraphCanvas — text on tokens', () => {
  it('an edge label the query uses is in the warning token; an idle one stays muted', () => {
    const { rerender } = render(<GraphCanvas catalogData={CATALOG} />)
    const idle = screen.getByText('hasAuthor')
    expect(idle.getAttribute('style')).toContain('var(--muted-foreground)')

    rerender(
      <GraphCanvas catalogData={CATALOG}
        highlight={{ classes: {}, edges: { [edgeKey(EDGE, 0)]: true } }} />,
    )
    const active = screen.getByText('hasAuthor')
    expect(active.getAttribute('style')).toContain('var(--warning)')
    expect(active.getAttribute('style')).not.toMatch(/#[0-9a-f]{6}/i)
  })

  it('the lasso hint is in the info token', async () => {
    render(<GraphCanvas catalogData={CATALOG} />)
    fireEvent.click(screen.getByTitle('Draw area to select nodes'))
    const hint = await screen.findByText(/drag to select/)
    expect(hint.getAttribute('style')).toContain('var(--info)')
  })
})

describe('GraphCanvas — a class card', () => {
  it('says its row count is an estimate, as the schema list does', () => {
    render(<GraphCanvas catalogData={CATALOG} />)
    expect(screen.getAllByText('0 props · ~10 rows est.')).toHaveLength(2)
  })
})
