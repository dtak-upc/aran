import { describe, expect, it } from 'vitest'
import { reachLine, reachNotes, NEW_COPY_NOTE } from './datasetReach'
import type { DatasetReach, DatasetReachState } from '@/services/types'

const P = 'p1'
const reach = (state: DatasetReachState, over: Partial<DatasetReach> = {}): DatasetReach => ({
  state, versionNumber: null, draftVersionNumber: null, classes: [], ...over,
})
const dataset = (r: DatasetReach | null | undefined, over: Record<string, unknown> = {}) => ({
  id: 'ds-1', projectId: P, bootstrapStatus: 'READY', accessMode: 'SNAPSHOT' as const, pendingVersion: null,
  reach: r, ...over,
})

describe('reachLine: what a dataset says about whether queries read it', () => {
  it('says nothing without a reach: an older server, the update answer, a fixture', () => {
    expect(reachLine(dataset(undefined))).toBeNull()
    expect(reachLine(dataset(null))).toBeNull()
    expect(reachLine(dataset(undefined), { short: true })).toBeNull()
  })

  it('NOT_BOOTSTRAPPED: still being read, with no link; or failed, with a link to why', () => {
    expect(reachLine(dataset(reach('NOT_BOOTSTRAPPED'), { bootstrapStatus: 'PENDING' }))).toEqual({
      text: 'Queries do not read this yet: its schema is still being read.',
    })
    expect(reachLine(dataset(reach('NOT_BOOTSTRAPPED'), { bootstrapStatus: 'FAILED' }))).toEqual({
      text: 'Queries do not read this: its schema could not be read.',
      link: { label: 'See why', to: '/datasets/ds-1?tab=history', projectId: P },
    })
  })

  it('NOT_ENROLLED links to the Enroll stage', () => {
    expect(reachLine(dataset(reach('NOT_ENROLLED')))).toEqual({
      text: 'Queries do not read this yet.',
      link: { label: 'Enroll it in the model', to: '/alignments?stage=sources', projectId: P },
    })
  })

  it('NOT_COMPILED links to the compile stage', () => {
    expect(reachLine(dataset(reach('NOT_COMPILED')))).toEqual({
      text: 'Queries do not read this yet: it is enrolled but not compiled.',
      link: { label: 'Rebuild the schema', to: '/alignments?stage=compile', projectId: P },
    })
  })

  it('IN_DRAFT names the draft and links to promote it', () => {
    expect(reachLine(dataset(reach('IN_DRAFT', { draftVersionNumber: 4 })))).toEqual({
      text: 'Queries do not read this yet: it is in draft v4, which is not promoted.',
      link: { label: 'Promote v4', to: '/alignments?stage=compile', projectId: P },
    })
  })

  it('LIVE held as a copy names the version and links each class it feeds', () => {
    expect(reachLine(dataset(reach('LIVE', { versionNumber: 3, classes: ['Paper', 'Author Name'] })))).toEqual({
      text: 'Queries read this in v3 as Paper, Author Name.',
      lead: 'Queries read this in v3 as ',
      classes: [
        { label: 'Paper', to: '/classes/Paper', projectId: P },
        { label: 'Author Name', to: '/classes/Author%20Name', projectId: P },
      ],
      link: { label: 'Query it', to: '/oql', projectId: P },
    })
  })

  it('LIVE read from its source says so, whether or not it also has a copy', () => {
    for (const accessMode of ['LIVE', 'LIVE_WITH_COPY'] as const) {
      const line = reachLine(dataset(reach('LIVE', { versionNumber: 2, classes: ['Order'] }), { accessMode }))
      expect(line?.text).toBe('Queries read this live from its source, in v2 as Order.')
      expect(line?.lead).toBe('Queries read this live from its source, in v2 as ')
      expect(line?.link?.label).toBe('Query it')
    }
  })

  it('LIVE under no class says the version alone', () => {
    expect(reachLine(dataset(reach('LIVE', { versionNumber: 3 })))?.text).toBe('Queries read this in v3.')
  })

  it('LIVE_OLDER_COPY: rebuild, or promote the draft that already reads the newest copy', () => {
    const text = 'Queries read an earlier copy of this. They read the newest copy once the schema is rebuilt and promoted.'
    expect(reachLine(dataset(reach('LIVE_OLDER_COPY', { versionNumber: 3 })))).toEqual({
      text, link: { label: 'Rebuild the schema', to: '/alignments?stage=compile', projectId: P },
    })
    expect(reachLine(dataset(reach('LIVE_OLDER_COPY', { versionNumber: 3, draftVersionNumber: 5 })))).toEqual({
      text, link: { label: 'Promote v5', to: '/alignments?stage=compile', projectId: P },
    })
  })

  it('LIVE_LEAVING says the next promoted rebuild drops it', () => {
    expect(reachLine(dataset(reach('LIVE_LEAVING', { versionNumber: 6 })))).toEqual({
      text: 'Queries still read this in v6, but the model no longer enrolls it: the next promoted rebuild drops it.',
      link: { label: 'Open the model', to: '/alignments?stage=sources', projectId: P },
    })
  })

  it('UNKNOWN says it could not be checked, with no link', () => {
    expect(reachLine(dataset(reach('UNKNOWN')))).toEqual({ text: 'Whether queries read this could not be checked.' })
  })
})

describe('reachLine, short: the list keeps one glance per row', () => {
  const short = (r: DatasetReach, over: Record<string, unknown> = {}) => reachLine(dataset(r, over), { short: true })

  it('says nothing where the badge already speaks', () => {
    expect(short(reach('NOT_BOOTSTRAPPED'), { bootstrapStatus: 'FAILED' })).toBeNull()
    expect(short(reach('UNKNOWN'))).toBeNull()
  })

  it('"Queries do not read this yet" with the step that changes it', () => {
    expect(short(reach('NOT_ENROLLED'))).toEqual({
      text: 'Queries do not read this yet', link: { label: 'Enroll it in the model', to: '/alignments?stage=sources', projectId: P },
    })
    expect(short(reach('NOT_COMPILED'))?.link?.label).toBe('Rebuild the schema')
    expect(short(reach('IN_DRAFT', { draftVersionNumber: 2 }))).toEqual({
      text: 'Queries do not read this yet', link: { label: 'Promote v2', to: '/alignments?stage=compile', projectId: P },
    })
  })

  it('the live states name the version', () => {
    expect(short(reach('LIVE', { versionNumber: 3, classes: ['Paper'] }))).toEqual({ text: 'Queries read this · v3' })
    expect(short(reach('LIVE_LEAVING', { versionNumber: 3 }))).toEqual({ text: 'Queries still read this · v3' })
    expect(short(reach('LIVE_OLDER_COPY', { versionNumber: 3 }))).toEqual({
      text: 'Queries read an earlier copy', link: { label: 'Rebuild the schema', to: '/alignments?stage=compile', projectId: P },
    })
  })
})

describe('reachNotes: the second fact, a version held for review', () => {
  it('is said whenever a version waits, beside the reach', () => {
    const waiting = dataset(reach('LIVE', { versionNumber: 3 }), {
      pendingVersion: { filename: 'a.csv', uploadedAt: '2026-01-01T00:00:00Z', uploadedBy: null },
    })
    expect(reachNotes(waiting)).toEqual([{
      text: 'A new version waits for your review; queries read the current copy.',
      link: { label: 'Review it', to: '/datasets/ds-1', projectId: P },
    }])
    expect(reachNotes(dataset(reach('LIVE')))).toEqual([])
  })
})

describe('NEW_COPY_NOTE', () => {
  it('is the jobs drawer’s line for a new copy of a dataset held as a copy', () => {
    expect(NEW_COPY_NOTE).toBe('Queries read the new copy once the schema is rebuilt and promoted.')
  })
})
