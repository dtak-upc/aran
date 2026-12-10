import { describe, expect, it, vi } from 'vitest'
import { errorCodeOf, errorKind, errorMessage, isCancelled, licenceLimitMessage, mayStillBeRunning } from './errors'

vi.mock('@/services/keycloak', () => ({ ensureFreshToken: async () => 'token', tokenParsed: () => undefined }))

describe('licenceLimitMessage (J1-F6, worded by J7-F12)', () => {
  it('turns the project-limit 402 into a sentence with its numbers and the way on', async () => {
    const { ApiError } = await import('@/services/api')
    const err = new ApiError(402, {
      title: 'License limit exceeded', detail: "license limit 'maxProjects' exceeded: 3 / 3", status: 402,
      limit: 'maxProjects', currentUsage: 3, maxAllowed: 3,
    }, "license limit 'maxProjects' exceeded: 3 / 3")

    expect(licenceLimitMessage(err)).toBe(
      'Your organization has 3 of the 3 projects its license allows. To create another, delete a project first '
      + 'or move to a license with more projects.')
  })

  it('says nothing about anything else', async () => {
    const { ApiError } = await import('@/services/api')
    expect(licenceLimitMessage(new ApiError(409, null, 'taken'))).toBeNull()
    expect(licenceLimitMessage(new Error('x'))).toBeNull()
  })
})

describe('isCancelled', () => {
  it('is true only for a failure of the cancelled kind', async () => {
    const { ApiError } = await import('@/services/api')
    expect(isCancelled(Object.assign(new Error('Upload stopped.'), { kind: 'cancelled' }))).toBe(true)
    expect(isCancelled(new ApiError(500, null, 'boom'))).toBe(false)
    expect(isCancelled(new Error('x'))).toBe(false)
  })

  it('does not throw on a rejection that is not an object', () => {
    expect(isCancelled(null)).toBe(false)
    expect(isCancelled(undefined)).toBe(false)
    expect(isCancelled('cancelled')).toBe(false)
  })
})

describe('errorKind, errorCodeOf and mayStillBeRunning', () => {
  it("read an ApiError's own fields", async () => {
    const { ApiError } = await import('@/services/api')
    const conflict = new ApiError(409, { title: 'Conflict', detail: 'stale', status: 409, errorCode: 'VERSION_CONFLICT' }, 'stale')
    expect(errorKind(conflict)).toBe('conflict')
    expect(errorCodeOf(conflict)).toBe('VERSION_CONFLICT')
    expect(mayStillBeRunning(conflict)).toBe(false)
    const late = new ApiError(0, null, 'still working', { kind: 'timeout', mayStillBeRunning: true })
    expect(errorKind(late)).toBe('timeout')
    expect(errorCodeOf(late)).toBeNull()
    expect(mayStillBeRunning(late)).toBe(true)
  })

  it('answer nothing for a plain Error or a rejection that is not an object', () => {
    for (const err of [new Error('x'), null, undefined, 'conflict', 42]) {
      expect(errorKind(err)).toBeUndefined()
      expect(errorCodeOf(err)).toBeNull()
      expect(mayStillBeRunning(err)).toBe(false)
    }
  })
})

describe('errorMessage for a failure the server did not anticipate', () => {
  it('shows the server\'s sentence, which already gives the reference, without repeating it', async () => {
    const { ApiError } = await import('@/services/api')
    const sentence = 'The operation failed on the server. Trying again may work; if it keeps failing, give your administrator this reference: corr-3.'
    const failed = new ApiError(500, { success: false, errorCode: 'OPERATOR_EXECUTION_FAILURE', errorMessage: sentence } as never,
      sentence, { correlationId: 'corr-3' })
    expect(errorMessage(failed)).toBe(sentence)
  })

  it('still adds the reference to a server fault whose sentence does not hold it', async () => {
    const { ApiError } = await import('@/services/api')
    const failed = new ApiError(500, null, 'An internal server error occurred.', { correlationId: 'corr-4' })
    expect(errorMessage(failed)).toBe('An internal server error occurred. Reference: corr-4')
  })
})
