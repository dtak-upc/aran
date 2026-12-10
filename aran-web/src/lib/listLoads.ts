import { projectShownName } from './projectAccess'
import type { Dataset, DataRepository, Project } from '@/services/types'

/**
 * The workspace lists behind the Repositories, Datasets, project-detail and Alignments views, as
 * functions of what the server answered, so the one question that matters — "is what the list
 * shows everything there is?" — is decided here and tested, not inside a view effect (UI audit
 * J8-F2, J2-F22, FRONTEND-6).
 *
 * Since UI Tier C7 the rows come from two workspace-wide reads (`GET /api/repositories`,
 * `GET /api/datasets`), cached by the query layer (`hooks/queries.ts`), instead of one request per
 * project and per repository. A read now answers whole or fails whole, so a list is either
 * trustworthy or in its error state: there is no "N of M sources could not be read" to report.
 */

/** One source a list could not read, named as the user knows it. */
export interface SourceFailure {
  name: string
  error: unknown
}

/**
 * What a list's body may say when no row is on screen (J8-F2, J2-F22). Only `empty` may say
 * "No … yet" and offer to create one; every other arm is a statement about the LOAD, not about
 * the tenant's data.
 * - `loading` / `error` — nothing has answered yet, or nothing shown could be trusted.
 * - `filtered` — rows loaded, and the search or type filter hides all of them.
 * - `empty` — the list answered and holds nothing.
 *
 * There is no "some sources answered and others did not" arm: a read answers whole or fails whole.
 */
export type EmptyListClaim = 'loading' | 'error' | 'filtered' | 'empty'

export function emptyListClaim(state: {
  loading: boolean
  error: unknown
  /** Rows loaded before any search or filter. */
  loaded: number
}): EmptyListClaim {
  if (state.loading) return 'loading'
  if (state.error != null) return 'error'
  return state.loaded > 0 ? 'filtered' : 'empty'
}

export interface DatasetRow extends Dataset {
  projectId: string
  projectName: string
  projectColor: string
  repoName: string
  repoType: DataRepository['type']
}

export interface DatasetListLoad {
  repositories: DataRepository[]
  datasets: DatasetRow[]
  error: unknown
}

/**
 * The repositories whose project the project list holds, in their order. The project list is a
 * separate read (the store's, loaded once per page) and the workspace read can name a project it
 * has not seen — one created in another tab, or a membership granted since. Such a repository is
 * left out rather than listed under "Unknown" with a made-up colour; the list hook re-reads the
 * projects when it sees one (`hooks/queries.ts`), and it arrives with that answer (review of C7).
 */
export function placedRepositories(
  projects: readonly Project[],
  repositories: readonly DataRepository[],
): DataRepository[] {
  const known = new Set(projects.map((p) => p.id))
  return repositories.every((r) => known.has(r.projectId))
    ? (repositories as DataRepository[])
    : repositories.filter((r) => known.has(r.projectId))
}

/**
 * The Datasets list from the two workspace-wide reads: each dataset with its project and
 * repository, in the repositories' order (the server's: the caller's project list, then each
 * project's repositories), so two loads of the same data list it alike.
 *
 * A dataset whose repository is not in `repositories` is left out rather than shown unplaced: the
 * two reads are separate requests, and a repository registered between them would otherwise put a
 * row on screen with no project to act through. Both re-read together after any change to
 * either, so the row arrives with the next answer. A repository whose project is not in
 * `projects` is left out the same way ({@link placedRepositories}), its datasets with it.
 */
export function datasetListFrom(
  projects: readonly Project[],
  allRepositories: readonly DataRepository[],
  datasets: readonly Dataset[],
): DatasetListLoad {
  const repositories = placedRepositories(projects, allRepositories)
  const projectOf = new Map(projects.map((p) => [p.id, p]))
  const position = new Map(repositories.map((r, i) => [r.id, i]))
  const repositoryOf = new Map(repositories.map((r) => [r.id, r]))
  const rows = datasets
    .filter((ds) => repositoryOf.has(ds.repositoryId))
    .map((ds, i) => ({ ds, i }))
    .sort((a, b) => (position.get(a.ds.repositoryId)! - position.get(b.ds.repositoryId)!) || a.i - b.i)
    .map(({ ds }): DatasetRow => {
      const r = repositoryOf.get(ds.repositoryId)!
      const p = projectOf.get(r.projectId)!
      return {
        ...ds,
        projectId: r.projectId,
        projectName: projectShownName(p, projects),
        projectColor: p.color || '#8B5CF6',
        repoName: r.name,
        repoType: r.type,
      }
    })
  return { repositories, datasets: rows, error: null }
}

/**
 * Each repository's dataset count, from the workspace-wide dataset list — the Repositories page's
 * and the project panel's numbers without a request per repository (J8-F2). Every repository
 * given gets an entry, 0 included: the list loaded, so none is a fact. A caller whose dataset
 * list did not load passes nothing here and shows no number (J2-F22).
 */
export function datasetCountsByRepository(
  repositories: readonly Pick<DataRepository, 'id'>[],
  datasets: readonly Dataset[],
): Record<string, number> {
  const counts: Record<string, number> = Object.fromEntries(repositories.map((r) => [r.id, 0]))
  for (const ds of datasets) if (ds.repositoryId in counts) counts[ds.repositoryId] += 1
  return counts
}

export interface ProjectDatasetLoad {
  datasets: Array<Dataset & { repoName: string }>
  error: unknown
}

/**
 * One project's datasets, as Alignments lists them (J4-F24), from the workspace-wide reads: each
 * with its repository's name, in the repositories' order.
 */
export function projectDatasetsFrom(
  projectId: string,
  repositories: readonly DataRepository[],
  datasets: readonly Dataset[],
): ProjectDatasetLoad {
  const own = repositories.filter((r) => r.projectId === projectId)
  const position = new Map(own.map((r, i) => [r.id, i]))
  const nameOf = new Map(own.map((r) => [r.id, r.name]))
  const rows = datasets
    .filter((ds) => nameOf.has(ds.repositoryId))
    .map((ds, i) => ({ ds, i }))
    .sort((a, b) => (position.get(a.ds.repositoryId)! - position.get(b.ds.repositoryId)!) || a.i - b.i)
    .map(({ ds }) => ({ ...ds, repoName: nameOf.get(ds.repositoryId)! }))
  return { datasets: rows, error: null }
}
