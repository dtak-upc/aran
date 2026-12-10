import { describe, expect, it } from 'vitest'
import { projectStatus } from './projectStatus'

describe('projectStatus', () => {
  it('reads an unset status as active', () => {
    expect(projectStatus({ status: '' })).toEqual({ label: 'active', variant: 'ok' })
  })

  it('colours review as a warning and anything else as idle', () => {
    expect(projectStatus({ status: 'REVIEW' })).toEqual({ label: 'review', variant: 'warn' })
    expect(projectStatus({ status: 'DRAFT' })).toEqual({ label: 'draft', variant: 'idle' })
  })
})
