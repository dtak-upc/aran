import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { DriftReport } from '@/services/types'
import { SchemaDriftPanel } from './SchemaDriftPanel'

/** A rename's match score is a weighted score, not a probability, so the row must not print it as one. */
const REPORT: DriftReport = {
  datasetId: 'd',
  baselineHash: 'a',
  candidateHash: 'b',
  impacts: [{
    change: {
      kind: 'COLUMN_RENAMED', classIri: 'urn:c', propertyIri: 'urn:c/x', replacementIri: 'urn:c/y',
      before: 'x', after: 'y', confidence: 0.85, detail: 'x renamed to y: same type and 9 of 10 values in common',
    },
    severity: 'BREAKING',
    affected: [],
    reason: 'An accepted alignment points at x.',
  }],
}

describe('a rename in the drift review', () => {
  it('shows what the match was based on and no percentage of confidence', () => {
    render(
      <SchemaDriftPanel
        report={REPORT}
        selectedRenames={[]}
        onToggleRename={() => {}}
        onApplyAnyway={() => {}}
        onRepairAndApply={() => {}}
        onCancel={() => {}}
      />,
    )
    const row = screen.getByTestId('drift-impact-COLUMN_RENAMED')
    expect(row).toHaveTextContent('x renamed to y: same type and 9 of 10 values in common')
    expect(row.textContent).not.toMatch(/% confident/)
  })
})
