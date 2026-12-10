import { describe, expect, it } from 'vitest'
import { autoCheckDue } from './alignStages'

const base = {
  stage: 'compile' as const, projectId: 'p1', modelRead: true, checkedSignature: null, signature: 'sig', compiling: false,
}

describe('autoCheckDue — the Check runs on opening Compile, once per model state', () => {
  it('runs for a model state it has not described', () => {
    expect(autoCheckDue(base)).toBe(true)
  })

  it('does not run again for the state it last described', () => {
    expect(autoCheckDue({ ...base, checkedSignature: 'sig' })).toBe(false)
  })

  it('waits while a compile runs, and runs once it has ended (C2 review)', () => {
    expect(autoCheckDue({ ...base, compiling: true })).toBe(false)
    expect(autoCheckDue({ ...base, compiling: false })).toBe(true)
  })

  it('runs only on the Compile stage, with a project and a read model', () => {
    expect(autoCheckDue({ ...base, stage: 'review' })).toBe(false)
    expect(autoCheckDue({ ...base, projectId: null })).toBe(false)
    expect(autoCheckDue({ ...base, modelRead: false })).toBe(false)
  })
})
