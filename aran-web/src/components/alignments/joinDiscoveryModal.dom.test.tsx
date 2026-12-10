import { describe, expect, it } from 'vitest'
import { useState } from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { JoinDiscoveryModal } from './JoinDiscoveryModal'
import { parseDiscoveryResult } from '@/lib/joinDiscovery'
import { useAuthStore } from '@/stores/authStore'

/**
 * The dialog holds the relationship being formed for each ticked candidate and which evidence rows
 * are open, and a closed dialog renders nothing without dropping that state: closing it and opening
 * it again on the same run keeps both, so a typed name is not lost to a look at the alignment form.
 */

const RUN = parseDiscoveryResult({
  candidates: JSON.stringify([{
    iriA: 'http://x/source/1/acm/author_ref', iriB: 'http://x/source/2/researchers/rid', label: 'join_author_ref_rid',
    score: 0.39, columnA: 'author_ref', columnB: 'rid', evidence: { valueOverlap: 0.62 },
  }]),
  pairsScored: '4', datasetNameA: 'acm', datasetNameB: 'researchers',
}, { runId: 7, threshold: 0, method: 'exact' })

function modal(show: boolean) {
  return (
    <JoinDiscoveryModal
      show={show} onClose={() => {}} threshold={0} setThreshold={() => {}} method="exact" setMethod={() => {}}
      strictness={0.25} setStrictness={() => {}} discovering={false} discoveryError={null} result={RUN}
      settledRunId={7} selectedCandidates={{ 0: true }} setSelectedCandidates={() => {}} onRunDiscovery={() => {}}
      onAcceptCandidates={() => {}}
    />
  )
}

describe('JoinDiscoveryModal — the HYPOTHESIS note', () => {
  it('names what a cube does with an accepted join only where cubes exist', () => {
    useAuthStore.setState({ me: null } as never)
    const { unmount } = render(modal(true))
    expect(screen.getByTestId('align-discovery-panel').textContent).not.toMatch(/cube/i)
    unmount()
    useAuthStore.setState({ me: { features: { cubes: true } } } as never)
    render(modal(true))
    expect(screen.getByTestId('align-discovery-panel')).toHaveTextContent('a cube refuses it unless you confirm it')
    useAuthStore.setState({ me: null } as never)
  })
})

describe('JoinDiscoveryModal — what is being formed survives a close and reopen on the same run', () => {
  it('keeps the typed relationship name and the open evidence row', () => {
    const { rerender } = render(modal(true))
    fireEvent.change(screen.getByTestId('align-relationship-author_ref-rid'), { target: { value: 'writtenBy' } })
    fireEvent.click(screen.getByTestId('align-evidence-author_ref-rid'))

    rerender(modal(false))
    expect(screen.queryByTestId('align-discovery-panel')).toBeNull()
    rerender(modal(true))

    expect(screen.getByTestId('align-relationship-author_ref-rid')).toHaveValue('writtenBy')
    expect(screen.getByTestId('align-evidence-author_ref-rid')).toHaveAttribute('aria-expanded', 'true')
  })
})

/**
 * The candidates are the design system's Table: each candidate's evidence and the
 * relationship it will be accepted as are its detail row — under it, through a sort, and passed
 * over by the arrow keys, which walk the candidates' checkboxes — and the page object still reads
 * one `align-candidate-*` row per candidate with its rank and sides.
 */
describe('JoinDiscoveryModal — the candidates on the shared Table', () => {
  const NS = 'http://x/source/'
  const cand = (a: string, b: string, score: number) => ({
    iriA: `${NS}1/acm/${a}`, iriB: `${NS}2/researchers/${b}`, label: `join_${a}_${b}`, score, columnA: a, columnB: b,
    evidence: { valueOverlap: 0.5, typeA: 'VARCHAR', typeB: 'VARCHAR' },
  })
  const run = parseDiscoveryResult({
    candidates: JSON.stringify([cand('author_ref', 'rid', 0.49), cand('venue', 'affiliation', 0.2), cand('year', 'full_name', 0.02)]),
    pairsScored: '6', datasetNameA: 'acm', datasetNameB: 'researchers',
  }, { runId: 8, threshold: 0, method: 'exact' })

  function Harness({ unavailable = {} }: { unavailable?: Record<number, string> }) {
    const [selected, setSelected] = useState<Record<number, boolean>>({})
    return (
      <JoinDiscoveryModal
        show onClose={() => {}} threshold={0} setThreshold={() => {}} method="exact" setMethod={() => {}}
        strictness={0.25} setStrictness={() => {}} discovering={false} discoveryError={null} result={run}
        settledRunId={8} selectedCandidates={selected} setSelectedCandidates={setSelected} onRunDiscovery={() => {}}
        onAcceptCandidates={() => {}} unavailable={unavailable}
      />
    )
  }

  const bodyRows = () => Array.from(screen.getByRole('table', { name: 'Join candidates' }).querySelectorAll('tbody tr'))
  const rowIds = () => bodyRows().map((r) => r.getAttribute('data-testid') ?? 'detail')

  it('opens a candidate\'s evidence and its relationship in one detail row under it, which follows it through a sort', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    expect(rowIds()).toEqual(['align-candidate-author_ref-rid', 'align-candidate-venue-affiliation', 'align-candidate-year-full_name'])
    await user.click(screen.getByTestId('align-evidence-venue-affiliation'))
    await user.click(screen.getByTestId('align-candidate-check-venue-affiliation'))
    expect(rowIds()).toEqual(['align-candidate-author_ref-rid', 'align-candidate-venue-affiliation', 'detail', 'align-candidate-year-full_name'])
    const detail = bodyRows()[2]
    expect(detail).toHaveTextContent('distinct values')
    expect(within(detail as HTMLElement).getByTestId('align-relationship-venue-affiliation')).toHaveValue('join_venue_affiliation_join')
    // The weakest first: the detail stays under venue ↔ affiliation.
    await user.click(screen.getByRole('button', { name: /Join score/ }))
    expect(rowIds()).toEqual(['align-candidate-year-full_name', 'align-candidate-venue-affiliation', 'detail', 'align-candidate-author_ref-rid'])
    // The page object's contract: one row per candidate, with its rank in the run and its sides.
    const venue = screen.getByTestId('align-candidate-venue-affiliation')
    expect(venue).toHaveAttribute('data-rank', '1')
    expect(venue).toHaveAttribute('data-left', 'venue')
    expect(venue).toHaveAttribute('data-right', 'affiliation')
    expect(document.querySelectorAll('[data-testid^="align-candidate-"]:not([data-testid*="check"])')).toHaveLength(3)
  })

  it('sorts each side by the column it shows', async () => {
    const user = userEvent.setup()
    // Each order below is one no other key gives: neither the run's rank, nor the full IRIs' (the
    // class segments run against the column names), nor the other side's, nor the score's.
    const sided = (classA: string, a: string, classB: string, b: string, score: number) => ({
      ...cand(a, b, score), iriA: `${NS}1/acm/${classA}/${a}`, iriB: `${NS}2/researchers/${classB}/${b}`,
    })
    const sidedRun = parseDiscoveryResult({
      candidates: JSON.stringify([
        sided('z', 'venue', 'a', 'rid', 0.49), sided('a', 'year', 'z', 'affiliation', 0.2), sided('m', 'author_ref', 'm', 'full_name', 0.02),
      ]),
      pairsScored: '6', datasetNameA: 'acm', datasetNameB: 'researchers',
    }, { runId: 9, threshold: 0, method: 'exact' })
    render(
      <JoinDiscoveryModal
        show onClose={() => {}} threshold={0} setThreshold={() => {}} method="exact" setMethod={() => {}}
        strictness={0.25} setStrictness={() => {}} discovering={false} discoveryError={null} result={sidedRun}
        settledRunId={9} selectedCandidates={{}} setSelectedCandidates={() => {}} onRunDiscovery={() => {}}
        onAcceptCandidates={() => {}}
      />,
    )
    const table = within(screen.getByRole('table', { name: 'Join candidates' }))
    const heading = (name: RegExp) => table.getByRole('columnheader', { name })
    expect(rowIds()).toEqual(['align-candidate-venue-rid', 'align-candidate-year-affiliation', 'align-candidate-author_ref-full_name'])

    await user.click(table.getByRole('button', { name: /Attribute A/ }))
    expect(heading(/Attribute A/)).toHaveAttribute('aria-sort', 'ascending')
    expect(rowIds()).toEqual(['align-candidate-author_ref-full_name', 'align-candidate-venue-rid', 'align-candidate-year-affiliation'])

    await user.click(table.getByRole('button', { name: /Attribute B/ }))
    expect(heading(/Attribute B/)).toHaveAttribute('aria-sort', 'ascending')
    expect(heading(/Attribute A/)).not.toHaveAttribute('aria-sort')
    expect(rowIds()).toEqual(['align-candidate-year-affiliation', 'align-candidate-author_ref-full_name', 'align-candidate-venue-rid'])
    await user.click(table.getByRole('button', { name: /Attribute B/ }))
    expect(heading(/Attribute B/)).toHaveAttribute('aria-sort', 'descending')
    expect(rowIds()).toEqual(['align-candidate-venue-rid', 'align-candidate-author_ref-full_name', 'align-candidate-year-affiliation'])
  })

  it('walks the candidates from their checkboxes, passing over an open detail and a candidate that cannot be ticked', async () => {
    const user = userEvent.setup()
    render(<Harness unavailable={{ 1: 'already aligned' }} />)
    await user.click(screen.getByTestId('align-candidate-check-author_ref-rid'))
    expect(rowIds()).toContain('detail')
    screen.getByTestId('align-candidate-check-author_ref-rid').focus()
    await user.keyboard('{ArrowDown}')
    // venue ↔ affiliation is already aligned: its box is disabled, so its evidence takes focus.
    expect(screen.getByTestId('align-evidence-venue-affiliation')).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByTestId('align-candidate-check-year-full_name')).toHaveFocus()
    await user.keyboard('{Home}')
    expect(screen.getByTestId('align-candidate-check-author_ref-rid')).toHaveFocus()
    // The relationship name being typed keeps its arrow keys.
    const name = screen.getByTestId('align-relationship-author_ref-rid')
    name.focus()
    await user.keyboard('{ArrowDown}')
    expect(name).toHaveFocus()
  })
})
