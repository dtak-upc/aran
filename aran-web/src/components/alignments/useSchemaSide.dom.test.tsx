import { afterEach, describe, expect, it } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { server } from '@/test/server'
import { useJobsStore } from '@/stores/jobsStore'
import type { Job } from '@/services/types'
import { useSchemaSide } from './useSchemaSide'

/**
 * A dataset picked while the schema read its upload started is still running: the first read of
 * its source graph is empty, and the side used to say "Schema not read yet" for good — its button
 * starting a second read of a schema already on its way.
 */

const EMPTY = { datasetId: 'd1', graphUri: 'urn:aran:source:d1', tripleCount: 0, empty: true, nodes: [], edges: [] }
const READ = {
  datasetId: 'd1', graphUri: 'urn:aran:source:d1', tripleCount: 2, empty: false,
  nodes: [{ id: 'n1', iri: 'urn:x:researchers', label: 'researchers', type: 'class' }],
  edges: [],
}

function bootstrapJob(status: Job['status']): Job {
  return {
    id: 'j1', projectId: 'p1', jobType: 'dataset:bootstrap', status, parameters: { datasetId: 'd1' },
    progressStage: null, progressPercent: null, result: null, errorCode: null, errorMessage: null,
    createdBy: 'u1', createdAt: '2026-12-10T14:26:45Z', startedAt: '2026-12-10T14:26:46Z',
    finishedAt: status === 'SUCCEEDED' ? '2026-12-10T14:26:48Z' : null,
  }
}

afterEach(() => useJobsStore.setState({ jobs: {} }))

describe('a side whose dataset is still reading its schema', () => {
  it('says the schema is being read, and loads it once the job reading it has ended', async () => {
    let graph: object = EMPTY
    server.use(http.get('/api/graph/source/d1', () => HttpResponse.json(graph)))
    useJobsStore.setState({ jobs: { j1: bootstrapJob('RUNNING') } })
    let row = 'PENDING'
    const { result, rerender } = renderHook(() =>
      useSchemaSide({ onChange: () => {}, rowStatus: () => row }))

    act(() => result.current.choose('d1'))
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.graph).toBeNull()
    expect(result.current.bootstrapping).toBe(true)

    graph = READ
    row = 'READY'
    act(() => useJobsStore.setState({ jobs: { j1: bootstrapJob('SUCCEEDED') } }))
    rerender()
    await waitFor(() => expect(result.current.graph?.nodes).toHaveLength(1))
    expect(result.current.bootstrapping).toBe(false)
  })

  it('offers to read a schema no job is reading', async () => {
    server.use(http.get('/api/graph/source/d1', () => HttpResponse.json(EMPTY)))
    const { result } = renderHook(() => useSchemaSide({ onChange: () => {}, rowStatus: () => 'PENDING' }))

    act(() => result.current.choose('d1'))
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.graph).toBeNull()
    expect(result.current.bootstrapping).toBe(false)
  })
})
