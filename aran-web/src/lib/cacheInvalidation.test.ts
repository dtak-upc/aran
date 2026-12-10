import { describe, expect, it } from 'vitest'
import { distinctKeys, jobsSettledBetween, keysForChange, keysForSettledJob } from './cacheInvalidation'
import { queryKeys } from '@/services/queryKeys'
import type { Job } from '@/services/types'

const job = (id: string, jobType: string, status: Job['status']) => ({ id, jobType, status }) as Job

describe('keysForChange — what a write makes stale (UI Tier C7)', () => {
  it('a promote or rollback reaches the workbench catalog, the versions, the dashboard and the products (J8-F18)', () => {
    expect(keysForChange('schema')).toEqual(expect.arrayContaining([
      queryKeys.queryCatalog, queryKeys.schemaVersions, queryKeys.dashboard, queryKeys.products,
    ]))
  })

  it('a promote or rollback reaches the dataset list, which says whether queries read each dataset and which copy', () => {
    expect(keysForChange('schema')).toContainEqual(queryKeys.datasets)
  })

  it('a promote also reaches the audit log, whose newest line it just wrote (C5)', () => {
    expect(keysForChange('schema')).toContainEqual(queryKeys.activity)
  })

  it('a source write reaches both workspace lists, the dashboard counts and the products\' sources (C1)', () => {
    expect(keysForChange('sources')).toEqual([queryKeys.repositories, queryKeys.datasets, queryKeys.dashboard, queryKeys.productFacts, queryKeys.datasetUsages])
  })

  it('a product write reaches every project\'s products, the dashboard\'s "needs attention" (C5) and what products read (C1)', () => {
    expect(keysForChange('products')).toEqual([queryKeys.products, queryKeys.dashboard, queryKeys.productReferences, queryKeys.productFacts, queryKeys.datasetUsages])
  })

  it('a member change reaches the project list, which carries the caller\'s own role, and the audit log', () => {
    expect(keysForChange('members')).toEqual([queryKeys.projects, queryKeys.activity])
  })

  it('a promote reaches what products read, and each product\'s page — a VIRTUAL one is re-checked (C1, J6-F12)', () => {
    expect(keysForChange('schema')).toEqual(expect.arrayContaining([queryKeys.productReferences, queryKeys.productFacts, queryKeys.datasetUsages]))
  })
})

describe('keysForSettledJob — what a job\'s end makes stale', () => {
  it('a bootstrap or import moves its dataset row and the dashboard\'s bootstrapped count', () => {
    for (const type of ['dataset:bootstrap', 'operator:bootstrapping:bootstrap', 'dataset:import']) {
      expect(keysForSettledJob(job('j', type, 'SUCCEEDED'))).toEqual([queryKeys.datasets, queryKeys.dashboard])
    }
  })

  it('a refresh also reaches the catalog and the product pages, which say when each source\'s copy was taken', () => {
    expect(keysForSettledJob(job('j', 'dataset:refresh', 'SUCCEEDED')))
      .toEqual([queryKeys.datasets, queryKeys.dashboard, queryKeys.queryCatalog, queryKeys.productFacts])
  })

  it('a new version, held or applied, moves the row and — applied — the copy the catalog and the product pages date (J2-F23, C1)', () => {
    for (const type of ['dataset:version', 'dataset:version-apply']) {
      expect(keysForSettledJob(job('j', type, 'FAILED')))
        .toEqual([queryKeys.datasets, queryKeys.dashboard, queryKeys.queryCatalog, queryKeys.productFacts])
    }
  })

  it('a rebuild or an added source leaves a draft version waiting, which the dataset list names', () => {
    expect(keysForSettledJob(job('j', 'model:compile', 'SUCCEEDED'))).toEqual([queryKeys.schemaVersions, queryKeys.dashboard, queryKeys.datasets])
    expect(keysForSettledJob(job('j', 'model:incremental-integrate', 'FAILED'))).toEqual([queryKeys.schemaVersions, queryKeys.dashboard, queryKeys.datasets])
  })

  it('a materialize reaches the products, what the dashboard says needs attention (C5) and the product page\'s builds (C1); a profiling run reaches no cached list', () => {
    expect(keysForSettledJob(job('j', 'product:materialize', 'SUCCEEDED'))).toEqual([queryKeys.products, queryKeys.dashboard, queryKeys.productFacts])
    expect(keysForSettledJob(job('j', 'operator:profiling:profile', 'SUCCEEDED'))).toEqual([])
  })
})

describe('jobsSettledBetween — which jobs just ended', () => {
  const notStartedHere = () => false

  it('a job seen running and now finished has ended', () => {
    const before = { j1: job('j1', 'dataset:import', 'RUNNING') }
    const after = { j1: job('j1', 'dataset:import', 'SUCCEEDED') }
    expect(jobsSettledBetween(before, after, notStartedHere).map((j) => j.id)).toEqual(['j1'])
  })

  it('a job first seen already finished, in a history load, is not news', () => {
    expect(jobsSettledBetween({}, { j1: job('j1', 'dataset:import', 'FAILED') }, notStartedHere)).toEqual([])
  })

  it('unless this tab started it — a retry fast enough to end before its stream opened', () => {
    expect(jobsSettledBetween({}, { j1: job('j1', 'dataset:import', 'SUCCEEDED') }, (id) => id === 'j1'))
      .toHaveLength(1)
  })

  it('a job still running, or one that was already finished, has not just ended', () => {
    const before = { j1: job('j1', 'dataset:import', 'PENDING'), j2: job('j2', 'dataset:import', 'SUCCEEDED') }
    const after = { j1: job('j1', 'dataset:import', 'RUNNING'), j2: job('j2', 'dataset:import', 'SUCCEEDED') }
    expect(jobsSettledBetween(before, after, () => true)).toEqual([])
  })
})

describe('distinctKeys', () => {
  it('invalidates each key once however many jobs named it', () => {
    expect(distinctKeys([[queryKeys.datasets, queryKeys.dashboard], [queryKeys.datasets]]))
      .toEqual([queryKeys.datasets, queryKeys.dashboard])
  })
})
