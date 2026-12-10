import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { ErrorReference } from './ErrorNotice'

/** The error reference's copy keeps its tick: unlike the other copy controls it never times out. */

function clipboard(value: unknown) {
  Object.defineProperty(navigator, 'clipboard', { value, configurable: true })
}

afterEach(() => {
  vi.useRealTimers()
  clipboard(undefined)
})

describe('ErrorReference', () => {
  it('keeps the tick after a copy for as long as the notice is shown', async () => {
    vi.useFakeTimers()
    const writeText = vi.fn(async () => {})
    clipboard({ writeText })
    const { container } = render(<ErrorReference reference="corr-500" />)
    const button = screen.getByRole('button', { name: 'Copy the reference' })

    await act(async () => { fireEvent.click(button) })
    expect(writeText).toHaveBeenCalledWith('corr-500')
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(container.querySelector('svg.lucide-check')).not.toBeNull()
    expect(container.querySelector('svg.lucide-copy')).toBeNull()
  })
})
