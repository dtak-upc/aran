import { describe, expect, it } from 'vitest'
import {
  datasetCountsByRepository, datasetListFrom, emptyListClaim, projectDatasetsFrom,
} from './listLoads'
import type { Dataset, DataRepository, Project } from '@/services/types'

const project = (id: string, name: string) => ({ id, name, color: '#123456' }) as Project
const repo = (id: string, projectId: string, name: string) =>
  ({ id, projectId, name, type: 'FILE_SYSTEM' }) as DataRepository
const dataset = (id: string, repositoryId: string, name: string) =>
  ({ id, repositoryId, name, description: '' }) as Dataset
const boom = (what: string) => new Error(`${what} failed`)

/**
 * UI Tier C7: the lists are joins over the two workspace-wide reads (J8-F2's aggregate
 * endpoints), not fan-outs. What the fan-out tests pinned about failures — a failed read is an
 * error, never an empty list — is now the hooks' job (hooks/queries.dom.test.tsx); what is left
 * here is that the joins place every row, and only rows they can place.
 */
describe('datasetListFrom — the Datasets list from the workspace-wide reads', () => {
  const projects = [project('p1', 'papers'), project('p2', 'health')]
  const repositories = [repo('r1', 'p1', 'files'), repo('r2', 'p2', 'warehouse')]

  it('two projects of one name are told apart by their handles in the project column', () => {
    const twins = [
      { ...project('p1', 'papers'), handle: 'papers' }, { ...project('p2', 'papers'), handle: 'papers_2' },
    ] as Project[]
    const load = datasetListFrom(twins, repositories, [dataset('d1', 'r1', 'acm.csv'), dataset('d2', 'r2', 'acm.csv')])
    expect(load.datasets.map((d) => d.projectName)).toEqual(['papers · papers', 'papers · papers_2'])
  })

  it('joins each dataset to its repository and project, in the repositories\' order', () => {
    const load = datasetListFrom(projects, repositories, [
      dataset('d2', 'r2', 'admissions.csv'), dataset('d1', 'r1', 'acm.csv'), dataset('d3', 'r1', 'dblp.csv'),
    ])
    expect(load.datasets.map((d) => [d.name, d.projectId, d.projectName, d.repoName])).toEqual([
      ['acm.csv', 'p1', 'papers', 'files'],
      ['dblp.csv', 'p1', 'papers', 'files'],
      ['admissions.csv', 'p2', 'health', 'warehouse'],
    ])
    expect(load.error).toBeNull()
    expect(load.repositories).toEqual(repositories)
  })

  it('leaves out a dataset whose repository the other read did not return, rather than show it unplaced', () => {
    const load = datasetListFrom(projects, repositories, [dataset('d9', 'r-new', 'orphan.csv')])
    expect(load.datasets).toEqual([])
  })

  it('leaves out a repository whose project is not in the project list, and its rows, rather than place them under "Unknown"', () => {
    // A project created in another tab since this one read its projects (review of C7): the list
    // hook re-reads the projects, and the rows arrive with that answer.
    const load = datasetListFrom(projects.slice(0, 1), [...repositories, repo('r9', 'p-new', 'fresh')],
      [dataset('d1', 'r1', 'acm.csv'), dataset('d9', 'r9', 'new.csv')])
    expect(load.datasets.map((d) => [d.name, d.projectName])).toEqual([['acm.csv', 'papers']])
    expect(load.repositories.map((r) => r.id)).toEqual(repositories.filter((r) => r.projectId === 'p1').map((r) => r.id))
  })

  it('an empty tenant is an honest empty list', () => {
    const load = datasetListFrom([], [], [])
    expect(emptyListClaim({ loading: false, error: load.error, loaded: load.datasets.length })).toBe('empty')
  })
})

describe('datasetCountsByRepository — the counts without a request per repository', () => {
  it('counts every repository it is given, 0 included, and ignores rows of others', () => {
    expect(datasetCountsByRepository(
      [repo('r1', 'p1', 'files'), repo('r2', 'p1', 'empty')],
      [dataset('d1', 'r1', 'a'), dataset('d2', 'r1', 'b'), dataset('d3', 'r-other', 'c')],
    )).toEqual({ r1: 2, r2: 0 })
  })
})

describe('projectDatasetsFrom (J4-F24 — Alignments lists one project\'s datasets)', () => {
  it('keeps only the project\'s datasets, each with its repository\'s name', () => {
    const load = projectDatasetsFrom(
      'p1',
      [repo('r1', 'p1', 'files'), repo('r2', 'p2', 'elsewhere'), repo('r3', 'p1', 'warehouse')],
      [dataset('d3', 'r3', 'orders'), dataset('d2', 'r2', 'theirs.csv'), dataset('d1', 'r1', 'acm.csv')],
    )
    expect(load.datasets.map((d) => [d.name, d.repoName])).toEqual([['acm.csv', 'files'], ['orders', 'warehouse']])
    expect(load.error).toBeNull()
  })
})

/** J2-F22: a failed or unanswered read never says "No … yet", which invites a duplicate registration. */
describe('emptyListClaim — only an answered, empty load is "empty"', () => {
  it('only a load that answered with no rows may say "none"', () => {
    expect(emptyListClaim({ loading: false, error: null, loaded: 0 })).toBe('empty')
  })

  it('loading and error come first; loaded rows hidden by a filter are "filtered"', () => {
    expect(emptyListClaim({ loading: true, error: null, loaded: 0 })).toBe('loading')
    expect(emptyListClaim({ loading: false, error: boom('all'), loaded: 0 })).toBe('error')
    expect(emptyListClaim({ loading: false, error: boom('all'), loaded: 3 })).toBe('error')
    expect(emptyListClaim({ loading: false, error: null, loaded: 3 })).toBe('filtered')
  })
})
