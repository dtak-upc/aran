/**
 * The Alignments header's short account of the integration model. While the model is being read,
 * or failed to load, it says so (review of UA2: it once said "Saving…"/"Saved" off the GET, where
 * nothing was being saved). Once read, it says where the model stands against the project's active
 * schema, from the same facts as the stage tabs: a bare "Up to date" after a successful read sat
 * beside a tab reading "changes to compile" and told the person nothing remained to do.
 * Suggestions waiting in Review are counted beside it in the header, so they are not repeated here.
 * Null when there is no project to have a model.
 */
export interface ModelStatus {
  variant: 'ok' | 'warn' | 'err'
  label: string
}

export interface ModelWork {
  compiling: boolean
  changesToCompile: boolean
  /** A compiled draft awaiting promotion. */
  draftVersionNumber: number | null
  /** The active schema's number when it is this model's last promote, else null. */
  liveVersionNumber: number | null
  /** Whether this model has ever been promoted. */
  hasBaseline: boolean
}

export function modelStatus(
  s: { projectSelected: boolean; loading: boolean; error: string | null; loaded: boolean },
  work: ModelWork,
): ModelStatus | null {
  if (!s.projectSelected) return null
  if (s.loading) return { variant: 'warn', label: 'Loading…' }
  if (s.error) return { variant: 'err', label: "Couldn't load" }
  if (!s.loaded) return null
  if (work.compiling) return { variant: 'warn', label: 'Compiling…' }
  if (work.draftVersionNumber !== null) return { variant: 'warn', label: `Draft v${work.draftVersionNumber} not promoted` }
  if (work.changesToCompile) return { variant: 'warn', label: 'Changes to compile' }
  if (work.liveVersionNumber === null) {
    return { variant: 'warn', label: work.hasBaseline ? 'Active schema differs' : 'Nothing promoted yet' }
  }
  return { variant: 'ok', label: 'Up to date' }
}
