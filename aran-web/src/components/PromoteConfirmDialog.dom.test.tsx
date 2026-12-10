import { describe, expect, it } from 'vitest'
import { screen, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { server } from '@/test/server'
import { renderAt } from '@/test/routing'
import { PromoteConfirmDialog } from './PromoteConfirmDialog'
import type { PromoteImpact, PromoteImpactProduct } from '@/services/types'

/**
 * A promote changes what every query of the project reads, so its confirmation says what it takes
 * with it — read from the server, which knows which products and rules read what the draft removes
 * or changes — and says so plainly when there is nothing, or when it could not be read.
 */

const INT = 'http://www.essi.upc.edu/DTIM/NextiaDI/integration/'

const impact = (over: Partial<PromoteImpact> = {}): PromoteImpact => ({
  versionId: 'd7', versionNumber: 7, activeVersionNumber: 6, canPromote: true, promoteRefusal: null,
  products: [], rules: [], ...over,
})

const product = (name: string, over: Partial<PromoteImpactProduct> = {}): PromoteImpactProduct => ({
  id: `p-${name}`, name, accessMode: 'VIRTUAL', effect: null, turnsStale: false, classIris: [], ...over,
})

const VERSIONS = [
  { id: 'a6', projectId: 'p1', versionNumber: 6, status: 'ACTIVE' },
  { id: 'd7', projectId: 'p1', versionNumber: 7, status: 'DRAFT' },
]

function open(answer: () => Response, versions = VERSIONS) {
  server.use(
    http.get('/api/schema/versions', () => HttpResponse.json(versions)),
    http.get('/api/schema/versions/a6/diff/d7', () => HttpResponse.json(
      { addedClasses: [], removedClasses: [`${INT}Venue`], changedClasses: [] })),
    http.get('/api/schema/versions/d7/promote-impact', answer),
  )
  renderAt('/alignments', [['/alignments', (
    <PromoteConfirmDialog open projectId="p1" draft={{ id: 'd7', versionNumber: 7 }} busy={false} error={null}
      onConfirm={() => {}} onCancel={() => {}} />
  )]])
  return screen.findByRole('alertdialog', { name: 'Promote v7 (this project)' })
}

const confirm = () => screen.getByTestId('promote-confirm-confirm')

describe('the promote confirmation says what the promote takes with it', () => {
  it('names a product that stops working with a link, the rest it reaches, the rules it ends and the stale count', async () => {
    const dialog = await open(() => HttpResponse.json(impact({
      products: [
        product('venues_live', { effect: 'STOPS_WORKING', classIris: [`${INT}Venue`] }),
        product('venue_copy', { accessMode: 'MATERIALIZED', effect: 'REFRESH_FAILS', turnsStale: true, classIris: [`${INT}Venue`] }),
        product('authors', { effect: 'READS_CHANGED_CLASS', classIris: [`${INT}Author`] }),
        product('papers', { accessMode: 'MATERIALIZED', turnsStale: true }),
      ],
      rules: [{ id: 'r1', classIri: `${INT}Venue`, expression: '"city" IS NOT NULL' }],
    })))
    const section = await within(dialog).findByRole('region', { name: 'What this takes with it' })
    expect(within(section).getByRole('link', { name: 'venues_live' })).toHaveAttribute('href', '/products/p-venues_live')
    expect(section).toHaveTextContent('venues_live (virtual) stops working: it reads Venue, which this removes.')
    expect(section).toHaveTextContent('venue_copy reads Venue, which this removes: it keeps serving its snapshot, and its next refresh fails.')
    expect(section).toHaveTextContent('authors (virtual) reads Author, which this changes.')
    expect(section).toHaveTextContent('2 materialized products of this project turn stale until refreshed.')
    expect(section).toHaveTextContent('The enforced rule "city" IS NOT NULL on Venue, which this removes, stops applying.')
    expect(confirm()).toBeEnabled()
  })

  it('caps a long list with a count of the rest', async () => {
    const many = Array.from({ length: 8 }, (_, i) => product(`v${i}`, { effect: 'STOPS_WORKING', classIris: [`${INT}Venue`] }))
    const dialog = await open(() => HttpResponse.json(impact({ products: many })))
    const section = await within(dialog).findByRole('region', { name: 'What this takes with it' })
    expect(within(section).getAllByRole('link')).toHaveLength(5)
    expect(section).toHaveTextContent('and 3 more')
  })

  it('says in one sentence that nothing is taken when nothing is', async () => {
    const dialog = await open(() => HttpResponse.json(impact()))
    const section = await within(dialog).findByRole('region', { name: 'What this takes with it' })
    expect(section).toHaveTextContent('No product or enforced rule of this project reads what this removes or changes.')
    expect(confirm()).toBeEnabled()
  })

  it('says the impact could not be read, and leaves the promote to the person', async () => {
    const dialog = await open(() => HttpResponse.json({ title: 'Bad', detail: 'The query engine is not answering.' }, { status: 503 }))
    const section = await within(dialog).findByRole('region', { name: 'What this takes with it' })
    expect(await within(section).findByText(/could not be read/)).toBeInTheDocument()
    expect(section).toHaveTextContent('The query engine is not answering.')
    expect(confirm()).toBeEnabled()
  })

  it('offers no promote the server would refuse, and says why', async () => {
    const dialog = await open(() => HttpResponse.json(impact({
      canPromote: false,
      promoteRefusal: 'This draft was superseded by a newer compile of the same integration model.',
    })))
    // The server's sentence on its own: it already says what is refused.
    expect((await within(dialog).findByTestId('promote-confirm-refusal')).textContent)
      .toBe('This draft was superseded by a newer compile of the same integration model.')
    expect(confirm()).toBeDisabled()
  })

  it('says a version that is already active is live, and offers no promote even when the impact is unread', async () => {
    const dialog = await open(
      () => HttpResponse.json({ title: 'Bad', detail: 'The query engine is not answering.' }, { status: 503 }),
      [{ id: 'a6', projectId: 'p1', versionNumber: 6, status: 'HISTORICAL' }, { id: 'd7', projectId: 'p1', versionNumber: 7, status: 'ACTIVE' }],
    )
    expect(await within(dialog).findByTestId('promote-confirm-already-active'))
      .toHaveTextContent('v7 is already this project’s active schema: there is nothing to promote.')
    await within(dialog).findByText(/could not be read/)
    // Never "replaces this project's active schema v7" with itself.
    expect(dialog).not.toHaveTextContent('replaces this project')
    expect(confirm()).toBeDisabled()
  })
})
