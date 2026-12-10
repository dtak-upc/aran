import { afterEach, describe, expect, it } from 'vitest'
import type { ReactNode } from 'react'
import { renderHook, waitFor } from '@testing-library/react'
import { focusManager } from '@tanstack/react-query'
import { http, HttpResponse } from 'msw'
import { readProjectDatasets, useDatasets } from './queries'
import { createQueryClient } from '@/services/queryClient'
import { WORKSPACE_FOCUS_REREAD_MS } from '@/services/queries'
import { queryKeys } from '@/services/queryKeys'
import { withQueryClient } from '@/test/withQueryClient'
import { server } from '@/test/server'
import type { DataRepository, Dataset } from '@/services/types'

/**
 * Alignments' project switch (J4-F24) reads one project's datasets through the cache — the two
 * workspace-wide reads — and never throws. What `loadProjectDatasets`'s deleted unit tests pinned,
 * pinned on its replacement (review of C7): a failure is the result's `error`, never an empty list.
 */

const REPOSITORIES = [
  { id: 'r1', projectId: 'p1', tenantId: 't', name: 'uploads', type: 'FILE_SYSTEM', description: '' },
  { id: 'r2', projectId: 'p2', tenantId: 't', name: 'warehouse', type: 'FILE_SYSTEM', description: '' },
] as DataRepository[]
const dataset = (id: string, repositoryId: string): Dataset => ({
  id, repositoryId, name: `${id}.csv`, description: '', snapshotId: 's', bootstrapStatus: 'READY', accessMode: 'SNAPSHOT',
})

describe('readProjectDatasets', () => {
  it('a failed read is the result\'s error, not a project with no datasets (J4-F24)', async () => {
    server.use(
      http.get('/api/repositories', () => HttpResponse.json(REPOSITORIES)),
      http.get('/api/datasets', () =>
        HttpResponse.json({ title: 'Internal Server Error', detail: 'the registry is down' }, { status: 500 })),
    )
    const result = await readProjectDatasets(createQueryClient(), 'p1')

    expect(result.error).toBeInstanceOf(Error)
    expect((result.error as Error).message).toBe('the registry is down')
    expect(result.datasets).toEqual([])
  })

  it('answers the project\'s own datasets, each with its repository\'s name, from the two workspace reads', async () => {
    server.use(
      http.get('/api/repositories', () => HttpResponse.json(REPOSITORIES)),
      http.get('/api/datasets', () => HttpResponse.json([dataset('a', 'r1'), dataset('b', 'r2')])),
    )
    const result = await readProjectDatasets(createQueryClient(), 'p1')

    expect(result.error).toBeNull()
    expect(result.datasets.map((d) => [d.name, d.repoName])).toEqual([['a.csv', 'uploads']])
  })
})

describe('the workspace-wide lists on a return to the tab', () => {
  afterEach(() => focusManager.setFocused(undefined))

  const returnToTab = () => {
    focusManager.setFocused(false)
    focusManager.setFocused(true)
  }

  it('re-read at most once per quiet period: each read loads every dataset\'s profiles server-side (review of C7)', async () => {
    let reads = 0
    server.use(http.get('/api/datasets', () => {
      reads += 1
      return HttpResponse.json([])
    }))
    const client = createQueryClient()
    renderHook(() => useDatasets(), { wrapper: ({ children }: { children: ReactNode }) => withQueryClient(children, client) })
    await waitFor(() => expect(client.getQueryState(queryKeys.datasets)?.status).toBe('success'))
    expect(reads).toBe(1)

    // An alt-tab straight back: the answer is seconds old, and writes and jobs invalidate it anyway.
    returnToTab()
    await new Promise((r) => setTimeout(r, 20))
    expect(reads).toBe(1)

    // A return after the quiet period re-reads, as any list does (J8-F18).
    client.setQueryData(queryKeys.datasets, [], { updatedAt: Date.now() - WORKSPACE_FOCUS_REREAD_MS })
    returnToTab()
    await waitFor(() => expect(reads).toBe(2))
  })
})

