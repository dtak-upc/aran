import { describe, expect, it } from 'vitest'
import { signInFailure } from './signInFailure'

describe('signInFailure', () => {
  it('names the insecure context when that is where the page is — the one cause it can know', () => {
    const f = signInFailure(new TypeError("Cannot read properties of undefined (reading 'digest')"), false)
    expect(f.insecureContext).toBe(true)
    expect(f.title).toBe('Sign-in cannot start on this address')
    expect(f.body).toContain('https://')
    expect(f.body).toContain('http://localhost')
    expect(f.detail).toContain("reading 'digest'")
  })

  it('does not blame the address on a secure page, and keeps the browser words for the operator', () => {
    const f = signInFailure(new Error('NetworkError when attempting to fetch resource.'), true)
    expect(f.insecureContext).toBe(false)
    expect(f.title).toBe('Sign-in could not start')
    expect(f.body).not.toContain('http://')
    expect(f.detail).toBe('NetworkError when attempting to fetch resource.')
  })

  it('has no detail to show when the failure carried no words', () => {
    expect(signInFailure(undefined, true).detail).toBe('')
    expect(signInFailure({ code: 7 }, true).detail).toBe('')
  })
})
