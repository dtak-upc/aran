import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { makeTab, worksheetKey, type LiveText, type Worksheet, type WorksheetBinding } from '@/lib/worksheetTabs'
import { TEST_OWNER } from '@/test/owner'
import { KEEP_DEBOUNCE_MS, useKeptWorksheet } from './useKeptWorksheet'

/**
 * What survives a reload, a closed tab or a route change (W-B9): the binding is written the moment
 * it changes, and text still waiting on the debounce is written when the page goes or the workbench
 * unmounts. Fake timers, so "at once" means before any timer runs, not "soon enough".
 */

const tab = makeTab('Papers', 'oql', 'SELECT Int_acm.title FROM Int_acm')
const scratch: Worksheet = { tabs: [tab], activeId: tab.id, binding: null }
/** The owner's own tabs key — the hook keeps the tabs per user and tenant. */
const KEPT = worksheetKey(TEST_OWNER)!

function binding(version: number): WorksheetBinding {
  return {
    id: 'w1', projectId: 'p1', title: 'Monthly papers', version, ownedByCaller: true, ownerName: 'Me',
    savedSignature: 'sig', savedTabIds: [tab.id],
  }
}

function kept(): { binding: WorksheetBinding | null; tabs: Array<{ buffers: { oql: string } }> } | null {
  const raw = localStorage.getItem(KEPT)
  return raw ? JSON.parse(raw) : null
}

function mount(ws: Worksheet, live?: LiveText) {
  return renderHook((p: { ws: Worksheet }) => useKeptWorksheet(p.ws, TEST_OWNER, live), { initialProps: { ws } })
}

function typed(ws: Worksheet, oql: string): Worksheet {
  return { ...ws, tabs: [{ ...ws.tabs[0], buffers: { ...ws.tabs[0].buffers, oql } }] }
}

beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('keeping the worksheet in this browser', () => {
  it('a new binding is written at once — a save followed by a reload stays bound', () => {
    const { rerender } = mount(scratch)
    rerender({ ws: { ...scratch, binding: binding(1) } })
    expect(kept()?.binding).toMatchObject({ id: 'w1', version: 1 })
  })

  it('the next version is written at once too, so a reload does not leave the tabs one save behind', () => {
    const { rerender } = mount({ ...scratch, binding: binding(1) })
    rerender({ ws: { ...scratch, binding: binding(2) } })
    expect(kept()?.binding?.version).toBe(2)
  })

  it('an unbind is written at once: a deleted worksheet does not come back bound after a reload', () => {
    const { rerender } = mount({ ...scratch, binding: binding(1) })
    rerender({ ws: scratch })
    expect(kept()).not.toBeNull()
    expect(kept()?.binding).toBeNull()
  })

  it('typing waits for the debounce', () => {
    const { rerender } = mount(scratch)
    vi.advanceTimersByTime(KEEP_DEBOUNCE_MS)
    rerender({ ws: typed(scratch, 'SELECT 1') })
    expect(kept()?.tabs[0].buffers.oql).toBe('SELECT Int_acm.title FROM Int_acm')
    vi.advanceTimersByTime(KEEP_DEBOUNCE_MS)
    expect(kept()?.tabs[0].buffers.oql).toBe('SELECT 1')
  })

  it('text still waiting is written when the page is left', () => {
    const { rerender } = mount(scratch)
    rerender({ ws: typed(scratch, 'typed just before the reload') })
    window.dispatchEvent(new Event('pagehide'))
    expect(kept()?.tabs[0].buffers.oql).toBe('typed just before the reload')
  })

  it('text still waiting is written when the workbench unmounts (a route change)', () => {
    const { rerender, unmount } = mount(scratch)
    rerender({ ws: typed(scratch, 'typed just before leaving') })
    unmount()
    expect(kept()?.tabs[0].buffers.oql).toBe('typed just before leaving')
  })

  it('a flush lays the editor\'s own buffer over the last render — a keystroke React has not rendered is kept', () => {
    let live = { tabId: tab.id, lang: 'oql' as const, text: 'SELECT Int_acm.title FROM Int_acm' }
    mount(scratch, () => live)
    vi.advanceTimersByTime(KEEP_DEBOUNCE_MS)
    // The debounce has written the render; the keystroke after it has not reached React.
    live = { ...live, text: 'a keystroke React has not rendered' }
    window.dispatchEvent(new Event('pagehide'))
    expect(kept()?.tabs[0].buffers.oql).toBe('a keystroke React has not rendered')
  })

  it('a flush never writes an older worksheet over a binding just kept', () => {
    // The editor's buffer for a tab the worksheet no longer holds is not laid over anything.
    const live = { tabId: 'gone', lang: 'oql' as const, text: 'from a tab that left' }
    const { rerender } = mount(scratch, () => live)
    rerender({ ws: { ...scratch, binding: binding(1) } })
    window.dispatchEvent(new Event('pagehide'))
    expect(kept()?.binding?.version).toBe(1)
    expect(localStorage.getItem(KEPT)).not.toContain('from a tab that left')
  })

  it('nothing waiting, nothing written: a flush never puts back what another write replaced', () => {
    const { rerender } = mount(scratch)
    rerender({ ws: typed(scratch, 'kept') })
    vi.advanceTimersByTime(KEEP_DEBOUNCE_MS)
    localStorage.setItem(KEPT, 'written by another tab of this browser')
    window.dispatchEvent(new Event('pagehide'))
    expect(localStorage.getItem(KEPT)).toBe('written by another tab of this browser')
  })
})
