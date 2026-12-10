import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { WorkbenchStatusBar } from './WorkbenchStatusBar'
import type { CheckState } from './useCheckOql'
import type { QueryFailure } from '@/lib/queryFailure'

/**
 * The status bar's live region (audit §4.3 S3): what a screen reader HEARS of check-oql as the
 * user types. jsdom cannot hear, so a MutationObserver counts what the region was told — every
 * change to a polite live region is an announcement.
 */

const ok = (text: string): CheckState => ({ status: 'ok', text, check: { columns: [], classes: [], datasetIds: [] } })
const failure = { kind: 'unknown-name', heading: 'Unknown name', message: 'Unknown class: Paper' } as QueryFailure
const finding = { from: 7, to: 12, severity: 'error' as const, heading: 'Unknown name', message: 'Unknown class: Paper', line: 1, column: 8, fixes: [] }
const refused = (n: number): CheckState => ({ status: 'refused', text: 'q', failure, findings: Array.from({ length: n }, () => finding) })

function bar(check: CheckState) {
  return <WorkbenchStatusBar check={check} lang="oql" cursor={{ line: 1, column: 1, selected: 0 }} catalog={null}
    onLocate={() => {}} onFix={() => {}} />
}

describe('the check summary is announced only when the answer changes', () => {
  it('typing in bursts (pending, then the same answer again) announces nothing new', async () => {
    const { rerender } = render(bar(ok('SELECT A.x FROM A')))
    const region = screen.getByTestId('wb-check-announce')
    expect(region).toHaveAttribute('aria-live', 'polite')
    expect(region).toHaveTextContent('✓ Names and shape checked')

    const told: string[] = []
    const watch = new MutationObserver(() => told.push(region.textContent ?? ''))
    watch.observe(region, { childList: true, characterData: true, subtree: true })

    for (const text of ['SELECT A.x FROM A ', 'SELECT A.x FROM A W', 'SELECT A.x FROM A']) {
      rerender(bar({ status: 'pending' }))
      // Shown, never announced.
      expect(screen.getByTestId('wb-check')).toHaveTextContent('Checking names…')
      rerender(bar(ok(text)))
    }
    await new Promise((r) => setTimeout(r, 0))
    expect(told).toEqual([])
    expect(region).toHaveTextContent('✓ Names and shape checked')

    // A different answer is said once; the same count of problems again is not repeated. (The
    // observer reports in batches, so each step is let through before the next.)
    for (const step of [{ status: 'pending' } as CheckState, refused(1), { status: 'pending' } as CheckState, refused(1), refused(2)]) {
      rerender(bar(step))
      await new Promise((r) => setTimeout(r, 0))
    }
    expect(told).toEqual(['1 problem', '2 problems'])
    watch.disconnect()
  })
})

describe('an unchecked query says why', () => {
  const off = (project?: 'chosen' | 'unchosen' | 'none') => render(
    <WorkbenchStatusBar check={{ status: 'off' }} lang="oql" cursor={{ line: 1, column: 1, selected: 0 }} catalog={null}
      schemaProject={project} onLocate={() => {}} onFix={() => {}} />)

  it('with no project chosen it asks for one rather than blaming the schema', () => {
    off('unchosen')
    expect(screen.getByTestId('wb-check')).toHaveTextContent('Not checked: choose a project first. Each project has a schema of its own.')
  })

  it('with no project at all it says so', () => {
    off('none')
    expect(screen.getByTestId('wb-check')).toHaveTextContent('Not checked: you have no project yet.')
  })

  it('a chosen project with nothing promoted keeps the promote sentence', () => {
    off('chosen')
    expect(screen.getByTestId('wb-check')).toHaveTextContent('Not checked — no schema is promoted')
  })
})
