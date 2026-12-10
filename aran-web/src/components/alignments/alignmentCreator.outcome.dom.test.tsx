import { describe, it, expect } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { AlignmentCreator } from './AlignmentCreator'
import type { SchemaNode } from './types'

/**
 * The creator's outcome line is announced once (D2, review of UD1): a live region may not hold a
 * control. The copy button sat inside `role="status"`, so using it made a screen reader read the
 * whole outcome again beside the button's own "Copied". The sentence is the live region; the button
 * is beside it, with its own status and nothing around it.
 */

const node = (type: string, id = type): SchemaNode => ({ id, iri: `http://x/${id}`, label: id, type })

function renderCreator() {
  return render(
    <AlignmentCreator
      leftSelectedNode={node('datatype', 'doi')} rightSelectedNode={node('datatype', 'doi2')}
      alignmentLabel="Paper" setAlignmentLabel={() => {}}
      alignmentType="datatype" setAlignmentType={() => {}}
      relationshipName="" setRelationshipName={() => {}}
      relationshipDirection="forward" setRelationshipDirection={() => {}}
      leftDatasetId="a" rightDatasetId="b" leftGraphLoading={false} rightGraphLoading={false}
      suggesting={false} suggestionError={null} addMappingError={null}
      discoveryCandidateCount={0} discoveryError={null} discovering={false}
      onAddAlignment={() => {}} onSuggest={() => {}} onOpenDiscovery={() => {}} onRunDiscovery={() => {}}
      outcome={{ kind: 'new', sentence: 'A new concept.', queriedAs: 'Int_Paper' }}
    />,
  )
}

describe('the outcome line (J4-F27, D2)', () => {
  it('announces the sentence in one live region that holds no control', () => {
    renderCreator()
    const outcome = screen.getByTestId('align-outcome')
    const live = within(outcome).getAllByRole('status').find((el) => el.textContent?.includes('Will be queried as'))!
    expect(live).toHaveTextContent('Will be queried as Int_Paper. A new concept.')
    expect(within(live).queryByRole('button')).toBeNull()
  })

  it('keeps the copy button in the box, outside any live region but its own', () => {
    renderCreator()
    const button = screen.getByTestId('align-copy-oql-name')
    expect(screen.getByTestId('align-outcome')).toContainElement(button)
    // Its nearest live ancestor would be the outcome's; there is none, so "Copied" is announced once.
    expect(button.closest('[role="status"]')).toBeNull()
    expect(screen.getByTestId('align-outcome')).not.toHaveAttribute('role')
  })
})
