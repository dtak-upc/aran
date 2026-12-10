import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { toastLifetimeMs } from '@/lib/toast'
import { useToast } from './useToast'

/**
 * The one toast timer behind the Datasets, Repositories and workbench pages (J8-F8). Fake timers,
 * so "hides after its lifetime" is the policy's own number and not "soon enough".
 */

const SUCCESS_MS = toastLifetimeMs('success')!

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('useToast', () => {
  it('a success hides itself after its lifetime; an error stays until dismissed', () => {
    const { result } = renderHook(() => useToast())
    act(() => result.current.show('Saved.'))
    expect(result.current.toast).toEqual({ message: 'Saved.', type: 'success' })
    act(() => { vi.advanceTimersByTime(SUCCESS_MS) })
    expect(result.current.toast).toBeNull()

    act(() => result.current.show('Refused.', 'error'))
    act(() => { vi.advanceTimersByTime(SUCCESS_MS * 10) })
    expect(result.current.toast).toEqual({ message: 'Refused.', type: 'error' })
    act(() => result.current.dismiss())
    expect(result.current.toast).toBeNull()
  })

  it('a newer message restarts the clock, and an error replacing a success is not hidden by its timer', () => {
    const { result } = renderHook(() => useToast())
    act(() => result.current.show('First.'))
    act(() => { vi.advanceTimersByTime(SUCCESS_MS - 1) })
    act(() => result.current.show('Second.'))
    act(() => { vi.advanceTimersByTime(SUCCESS_MS - 1) })
    expect(result.current.toast?.message).toBe('Second.')
    act(() => { vi.advanceTimersByTime(1) })
    expect(result.current.toast).toBeNull()

    act(() => result.current.show('Saved.'))
    act(() => result.current.set({ message: 'Failed.', type: 'error' }))
    act(() => { vi.advanceTimersByTime(SUCCESS_MS) })
    expect(result.current.toast?.message).toBe('Failed.')
  })

  it('starts from an initial message, which follows the same policy', () => {
    const { result } = renderHook(() => useToast(() => ({ message: 'Too many tabs.', type: 'error' })))
    act(() => { vi.advanceTimersByTime(SUCCESS_MS) })
    expect(result.current.toast?.message).toBe('Too many tabs.')
  })

  it('keeps show, set and dismiss across renders — a holder of the first show still reaches the page', () => {
    const { result, rerender } = renderHook(() => useToast())
    const first = result.current
    act(() => first.show('Saved.'))
    rerender()
    expect(result.current.show).toBe(first.show)
    expect(result.current.set).toBe(first.set)
    expect(result.current.dismiss).toBe(first.dismiss)
  })

  it('leaves no timer behind when the page goes', () => {
    const { result, unmount } = renderHook(() => useToast())
    act(() => result.current.show('Saved.'))
    expect(vi.getTimerCount()).toBe(1)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
