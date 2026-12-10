import { describe, expect, it } from 'vitest'
import { modelStatus } from './modelStatus'

describe('modelStatus — the header says where the model stands against the active schema', () => {
  const loaded = { projectSelected: true, loading: false, error: null, loaded: true }
  const live = { compiling: false, changesToCompile: false, draftVersionNumber: null, liveVersionNumber: 2, hasBaseline: true }

  it('a model that failed to load is never a green "Saved"', () => {
    const status = modelStatus({ projectSelected: true, loading: false, error: 'Failed to load integration model', loaded: false }, live)
    expect(status).toEqual({ variant: 'err', label: "Couldn't load" })
  })

  it('a page load reads "Loading…", not "Saving…"', () => {
    expect(modelStatus({ projectSelected: true, loading: true, error: null, loaded: false }, live))
      .toEqual({ variant: 'warn', label: 'Loading…' })
  })

  it('"Up to date" only when the active schema is this model\'s last promote and nothing waits', () => {
    expect(modelStatus(loaded, live)).toEqual({ variant: 'ok', label: 'Up to date' })
  })

  it('names the work still to do, as the stage tabs do', () => {
    expect(modelStatus(loaded, { ...live, changesToCompile: true })).toEqual({ variant: 'warn', label: 'Changes to compile' })
    expect(modelStatus(loaded, { ...live, changesToCompile: true, draftVersionNumber: 3 }))
      .toEqual({ variant: 'warn', label: 'Draft v3 not promoted' })
    expect(modelStatus(loaded, { ...live, compiling: true })).toEqual({ variant: 'warn', label: 'Compiling…' })
    expect(modelStatus(loaded, { ...live, liveVersionNumber: null, hasBaseline: false }))
      .toEqual({ variant: 'warn', label: 'Nothing promoted yet' })
    // A rollback or another promote replaced this model's last promote.
    expect(modelStatus(loaded, { ...live, liveVersionNumber: null }))
      .toEqual({ variant: 'warn', label: 'Active schema differs' })
  })

  it('no project, no status', () => {
    expect(modelStatus({ projectSelected: false, loading: false, error: null, loaded: false }, live)).toBeNull()
  })

  it('never claims a save', () => {
    const states = [true, false].flatMap((loading) => [null, 'x'].flatMap((error) =>
      [true, false].map((loaded) => modelStatus({ projectSelected: true, loading, error, loaded }, live))))
    for (const s of states) expect(s?.label ?? '').not.toMatch(/sav/i)
  })
})
