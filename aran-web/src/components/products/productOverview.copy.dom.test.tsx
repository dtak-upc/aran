import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { ProductOverview, type Loadable } from './ProductSections'
import type { DataProduct, ProductSources } from '@/services/types'

/**
 * The overview's snapshot copy reports what the clipboard did through `useCopyOutcome`, the same
 * way every other copy control does: "copied" only when the write landed, and a clipboard whose
 * `writeText` is not callable reads as a failure instead of throwing out of the click.
 */

const PRODUCT: DataProduct = {
  id: 'prod-1', projectId: 'proj-1', name: 'papers', description: null, oql: 'SELECT * FROM Paper',
  schemaVersionId: 'sv-1', accessMode: 'MATERIALIZED', status: 'READY', snapshotId: 'snap-1', rowCount: 42,
  materializedAt: '2026-08-01T10:00:00Z', lastError: null, createdBy: null, createdAt: '2026-07-01T09:00:00Z',
}
const IDLE: Loadable<ProductSources> = { data: undefined, error: null, loading: true, retry: () => {} }

function clipboard(value: unknown) {
  Object.defineProperty(navigator, 'clipboard', { value, configurable: true })
}

afterEach(() => clipboard(undefined))

function renderOverview() {
  render(
    <MemoryRouter>
      <ProductOverview product={PRODUCT} versions={[]} versionNumberById={{}} sources={IDLE} cubesEnabled />
    </MemoryRouter>,
  )
  return screen.getByRole('button', { name: '⎘ copy' })
}

describe('ProductOverview — the snapshot copy', () => {
  it('writes the snapshot id and says copied', async () => {
    const writeText = vi.fn(async () => {})
    const user = userEvent.setup()
    clipboard({ writeText })
    await user.click(renderOverview())
    expect(writeText).toHaveBeenCalledWith('snap-1')
    expect(await screen.findByRole('button', { name: '✓ copied' })).toBeInTheDocument()
  })

  it('says it could not copy when the clipboard cannot write', async () => {
    const user = userEvent.setup()
    clipboard({ writeText: 'not a function' })
    await user.click(renderOverview())
    expect(await screen.findByRole('button', { name: 'couldn’t copy — select it' })).toBeInTheDocument()
  })

  it('takes back "copied" and the failure note alike after 2.5 s', async () => {
    vi.useFakeTimers()
    try {
      for (const writeText of [vi.fn(async () => {}), 'not a function']) {
        clipboard({ writeText })
        const button = renderOverview()
        await act(async () => { fireEvent.click(button) })
        expect(button).not.toHaveAccessibleName('⎘ copy')
        act(() => { vi.advanceTimersByTime(2499) })
        expect(button).not.toHaveAccessibleName('⎘ copy')
        act(() => { vi.advanceTimersByTime(1) })
        expect(button).toHaveAccessibleName('⎘ copy')
        cleanup()
      }
    } finally {
      vi.useRealTimers()
    }
  })
})
