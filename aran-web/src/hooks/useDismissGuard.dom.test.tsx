import { describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useDismissGuard } from './useDismissGuard'

/**
 * UI audit J2-F26: a filled-in form was lost to one stray click outside it. Every form dialog's
 * dismissal goes through this guard; its outcomes are `dismissOutcome`'s, and these are the
 * transitions a dialog sees.
 */

function guard(initial: { dirty: boolean; busy?: boolean }) {
  const onDismiss = vi.fn()
  const hook = renderHook((props: { dirty: boolean; busy: boolean }) =>
    useDismissGuard({ ...props, onDismiss }), { initialProps: { busy: false, ...initial } })
  return { hook, onDismiss }
}

describe('useDismissGuard (J2-F26)', () => {
  it('a clean form closes at once, passing on where a link was going', () => {
    const { hook, onDismiss } = guard({ dirty: false })
    act(() => hook.result.current.requestClose('/datasets/d1'))
    expect(onDismiss).toHaveBeenCalledWith('/datasets/d1')
    expect(hook.result.current.asking).toBe(false)
  })

  it('an edited form asks first; a second gesture while asking keeps editing', () => {
    const { hook, onDismiss } = guard({ dirty: true })
    act(() => hook.result.current.requestClose())
    expect(hook.result.current.asking).toBe(true)
    act(() => hook.result.current.requestClose())
    expect(hook.result.current.asking).toBe(false)
    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('Discard closes and then follows the link the question interrupted', () => {
    const { hook, onDismiss } = guard({ dirty: true })
    act(() => hook.result.current.requestClose('/datasets/d1'))
    act(() => hook.result.current.discard())
    expect(onDismiss).toHaveBeenCalledWith('/datasets/d1')
    expect(hook.result.current.asking).toBe(false)
  })

  it('Keep editing forgets the interrupted link, so a later Discard only closes', () => {
    const { hook, onDismiss } = guard({ dirty: true })
    act(() => hook.result.current.requestClose('/datasets/d1'))
    act(() => hook.result.current.keep())
    expect(hook.result.current.asking).toBe(false)
    act(() => hook.result.current.requestClose())
    act(() => hook.result.current.discard())
    expect(onDismiss).toHaveBeenCalledWith(null)
  })

  it('does nothing while the dialog is busy', () => {
    const { hook, onDismiss } = guard({ dirty: true, busy: true })
    act(() => hook.result.current.requestClose())
    expect(hook.result.current.asking).toBe(false)
    hook.rerender({ dirty: false, busy: true })
    act(() => hook.result.current.requestClose())
    expect(onDismiss).not.toHaveBeenCalled()
  })
})
