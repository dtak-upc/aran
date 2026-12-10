import { describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { TransferBar } from './TransferBar'
import type { TransferProgress } from '@/lib/transfer'

/**
 * The one transfer bar (UI Tier D5): a progressbar whose numbers are its value text, indeterminate
 * (no value) when nothing says how big the transfer is, announced coarsely, with one honest button.
 */

const MB = 1024 * 1024
const bar = (p: TransferProgress, extra: Partial<React.ComponentProps<typeof TransferBar>> = {}) =>
  render(<TransferBar progress={p} label="Exporting every row as CSV" testId="xfer" {...extra} />)

describe('TransferBar', () => {
  it('is a progressbar with the bytes and the share as its value, and the label as its name', () => {
    bar({ phase: 'receiving', loaded: 5 * MB, total: 20 * MB })
    const pb = screen.getByRole('progressbar', { name: 'Exporting every row as CSV' })
    expect(pb).toHaveAttribute('aria-valuenow', '25')
    expect(pb).toHaveAttribute('aria-valuetext', '5.0 MB of 20.0 MB (25%)')
    expect(screen.getByTestId('xfer-text')).toHaveTextContent('Exporting every row as CSV — 5.0 MB of 20.0 MB (25%)')
  })

  it('has no value, only the bytes so far, when the size is not known — never a guessed percentage', () => {
    bar({ phase: 'receiving', loaded: 3 * MB, total: null })
    const pb = screen.getByRole('progressbar')
    expect(pb).not.toHaveAttribute('aria-valuenow')
    expect(pb).toHaveAttribute('aria-valuetext', '3.0 MB')
  })

  it('says what the server is doing while no byte moves, with a running clock that is not announced', async () => {
    vi.useFakeTimers()
    try {
      bar({ phase: 'preparing', loaded: 0, total: null }, { preparingNote: 'The query runs first; the file starts after it.' })
      expect(screen.getByTestId('xfer-text')).toHaveTextContent('waiting for the server')
      expect(screen.getByTestId('xfer-text')).toHaveTextContent('The query runs first; the file starts after it.')
      expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow')
      await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
      expect(screen.getByTestId('xfer-text')).toHaveTextContent('3 s')
      expect(screen.getByText('3 s')).toHaveAttribute('aria-hidden', 'true')
    } finally {
      vi.useRealTimers()
    }
  })

  it('says how many rows the export holds once the server has counted them', () => {
    bar({ phase: 'receiving', loaded: MB, total: 10 * MB, rows: 50213 })
    expect(screen.getByTestId('xfer-text')).toHaveTextContent('50,213 rows')
  })

  it('tells a screen reader at tenth-of-the-way steps, not on every chunk', () => {
    const { rerender } = bar({ phase: 'receiving', loaded: 21 * MB, total: 100 * MB })
    const heard = () => screen.getByRole('status').textContent
    expect(heard()).toBe('Exporting every row as CSV: 20%.')
    rerender(<TransferBar progress={{ phase: 'receiving', loaded: 29 * MB, total: 100 * MB }} label="Exporting every row as CSV" testId="xfer" />)
    expect(heard()).toBe('Exporting every row as CSV: 20%.')
    rerender(<TransferBar progress={{ phase: 'receiving', loaded: 30 * MB, total: 100 * MB }} label="Exporting every row as CSV" testId="xfer" />)
    expect(heard()).toBe('Exporting every row as CSV: 30%.')
  })

  it('offers one button, named for what it does, only when it can be pressed', async () => {
    const user = userEvent.setup()
    const onStop = vi.fn()
    const { unmount } = bar({ phase: 'sending', loaded: MB, total: 4 * MB }, { onStop, stopLabel: 'Cancel upload', stopTitle: 'The file has not reached Aran yet.' })
    const stop = screen.getByRole('button', { name: 'Cancel upload' })
    expect(stop).toHaveAttribute('title', 'The file has not reached Aran yet.')
    await user.click(stop)
    expect(onStop).toHaveBeenCalledOnce()
    unmount()

    bar({ phase: 'sending', loaded: MB, total: 4 * MB })
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('once every byte is out the server is working, and the bar says so instead of 100%', () => {
    bar({ phase: 'processing', loaded: 4 * MB, total: 4 * MB })
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow')
    expect(screen.getByTestId('xfer-text')).toHaveTextContent('all sent — the server is storing it')
    expect(screen.getByTestId('xfer')).toHaveAttribute('data-phase', 'processing')
  })
})
