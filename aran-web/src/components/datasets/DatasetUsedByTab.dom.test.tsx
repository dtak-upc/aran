import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { DatasetUsedByTab } from './DatasetUsedByTab'
import type { DatasetUsage } from '@/lib/impact'

/**
 * What uses a dataset, when part of it could not be read (review 2 of C1): a section over a read
 * that failed says "not known", never the emptiness claim a read that answered would earn.
 */

const usage = (over: Partial<DatasetUsage> = {}): DatasetUsage => ({
  classes: [], products: [], enrolledIn: [], alignments: [], unchecked: [], ...over,
})

function show(u: DatasetUsage) {
  return render(
    <MemoryRouter>
      <DatasetUsedByTab load={{ status: 'ready', usage: u }} onRetry={() => {}} />
    </MemoryRouter>,
  )
}

describe('a dataset’s Used by, over reads that failed', () => {
  it('an unread active schema is "not known" in the classes section, never "no class reads it"', () => {
    show(usage({ unchecked: ['the active schema'] }))
    const usedBy = screen.getByTestId('dataset-used-by')
    expect(within(usedBy).getByTestId('dataset-used-by-unchecked')).toHaveTextContent('Not checked: the active schema')
    expect(usedBy).toHaveTextContent('Not known — the active schema could not be read.')
    expect(usedBy).not.toHaveTextContent('No class of the active schema reads it.')
  })

  it('an unread model is named in the models section, never "no integration model enrolls it"', () => {
    show(usage({ unchecked: ['the model of Research'] }))
    const usedBy = screen.getByTestId('dataset-used-by')
    expect(usedBy).toHaveTextContent('No model that was read enrolls it; not known for the model of Research.')
    expect(usedBy).not.toHaveTextContent('No integration model enrolls it.')
    // The schema and the products were read: their empty sections are claims, and say so.
    expect(usedBy).toHaveTextContent('No class of the active schema reads it.')
    expect(usedBy).toHaveTextContent('No data product reads it.')
  })
})
