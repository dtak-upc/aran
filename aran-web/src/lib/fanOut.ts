import type { SourceFailure } from './listLoads'

export interface FanOutResult<T> {
  items: T[]
  failures: SourceFailure[]
}

/**
 * Read one list per source and keep both halves of the answer (UI audit J8-F2): what loaded AND
 * which source did not, named as the user knows it, so nothing is called "no matches" or
 * "missing" while a source is unaccounted for.
 *
 * It is for per-project reads that have no workspace-wide endpoint — today the command palette's
 * data products and saved worksheets (`lib/paletteSearch`), where a failure is reported as "the
 * data products of Finance" not searched. Repositories and datasets are one workspace-wide read
 * each since UI Tier C7, through the query cache, and do not fan out.
 *
 * Items keep the sources' order, not completion order, so a result does not reshuffle between two
 * loads of the same data.
 */
export async function fanOut<S, T>(
  sources: readonly S[],
  name: (source: S) => string,
  read: (source: S) => Promise<readonly T[]>,
): Promise<FanOutResult<T>> {
  const settled = await Promise.allSettled(sources.map((s) => read(s)))
  const items: T[] = []
  const failures: SourceFailure[] = []
  settled.forEach((outcome, i) => {
    if (outcome.status === 'fulfilled') items.push(...outcome.value)
    else failures.push({ name: name(sources[i]), error: outcome.reason })
  })
  return { items, failures }
}
