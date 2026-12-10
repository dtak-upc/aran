import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useCopyOutcome } from './useCopyOutcome'

/** When a copy control takes its outcome back: per outcome, or never for a `null` `resetMs`. */

function clipboard(value: unknown) {
  Object.defineProperty(navigator, 'clipboard', { value, configurable: true })
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  clipboard(undefined)
})

describe('useCopyOutcome', () => {
  it('clears "copied" after resetMs and "failed" after failResetMs', async () => {
    const writeText = vi.fn(async () => {})
    clipboard({ writeText })
    const { result } = renderHook(() => useCopyOutcome('x', { resetMs: 1000, failResetMs: 4000 }))

    await act(async () => { await result.current.copy() })
    expect(result.current.outcome).toBe('copied')
    act(() => { vi.advanceTimersByTime(1000) })
    expect(result.current.outcome).toBeNull()

    writeText.mockRejectedValueOnce(new Error('denied'))
    await act(async () => { await result.current.copy() })
    expect(result.current.outcome).toBe('failed')
    act(() => { vi.advanceTimersByTime(3999) })
    expect(result.current.outcome).toBe('failed')
    act(() => { vi.advanceTimersByTime(1) })
    expect(result.current.outcome).toBeNull()
  })

  it('keeps "copied" for a null resetMs, and still clears a failure', async () => {
    const writeText = vi.fn(async () => {})
    clipboard({ writeText })
    const { result } = renderHook(() => useCopyOutcome('x', { resetMs: null }))

    await act(async () => { await result.current.copy() })
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(result.current.outcome).toBe('copied')

    writeText.mockRejectedValueOnce(new Error('denied'))
    await act(async () => { await result.current.copy() })
    expect(result.current.outcome).toBe('failed')
    act(() => { vi.advanceTimersByTime(3000) })
    expect(result.current.outcome).toBeNull()
  })
})
