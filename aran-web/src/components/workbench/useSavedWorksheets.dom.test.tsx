import { describe, expect, it, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { server } from '@/test/server'
import { openedWorksheet } from '@/lib/worksheetStore'
import type { Worksheet } from '@/services/types'
import { useSavedWorksheets } from './useSavedWorksheets'

/**
 * The hook's sequencing where a DOM cannot stage the timing: what it reads when an answer arrives.
 * The editor's buffer can hold a keystroke React has not rendered yet; every decision that could
 * replace the tabs reads that buffer, not the last render (R2).
 */

function worksheet(over: Partial<Worksheet> = {}): Worksheet {
  return {
    id: 'w1', projectId: 'p1', title: 'Monthly papers', ownerId: 'u1', ownerName: 'Ada', ownedByCaller: true,
    version: 1, createdAt: '2026-09-30T10:00:00Z', updatedAt: '2026-09-30T10:00:00Z',
    tabs: [{ id: 't1', title: 'Papers', lang: 'oql', oql: 'SELECT Int_acm.title FROM Int_acm', sql: '' }],
    ...over,
  }
}

function mountWith(live: string | null) {
  const dispatch = vi.fn()
  const toast = vi.fn()
  renderHook(() => useSavedWorksheets({
    ws: openedWorksheet(worksheet()),
    dispatch,
    projectId: 'p1',
    listVisible: false,
    confirm: vi.fn(async () => true),
    toast,
    onTabsReplaced: vi.fn(),
    liveText: () => (live === null ? null : { tabId: 't1', lang: 'oql', text: live }),
  }))
  return { dispatch, toast }
}

describe('the arrival check against a newer version saved elsewhere', () => {
  it('a keystroke the editor holds but React has not rendered keeps the newer version from replacing the tabs', async () => {
    server.use(http.get('/api/projects/p1/worksheets/w1', () => HttpResponse.json(worksheet({
      version: 2, tabs: [{ id: 't1', title: 'Papers', lang: 'oql', oql: 'SELECT Int_acm.title FROM Int_acm -- newer', sql: '' }],
    }))))
    const { dispatch, toast } = mountWith('SELECT Int_acm.title FROM Int_acm -- typed just now')
    await waitFor(() => expect(dispatch).toHaveBeenCalled())
    expect(dispatch.mock.calls.map((c) => c[0].type)).toEqual(['bind'])
    expect(toast).not.toHaveBeenCalled()
  })

  it('with nothing typed, the newer version loads', async () => {
    server.use(http.get('/api/projects/p1/worksheets/w1', () => HttpResponse.json(worksheet({ version: 2 }))))
    const { dispatch } = mountWith('SELECT Int_acm.title FROM Int_acm')
    await waitFor(() => expect(dispatch).toHaveBeenCalled())
    expect(dispatch.mock.calls.map((c) => c[0].type)).toEqual(['load'])
  })
})
