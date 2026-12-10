import { describe, expect, it } from 'vitest'
import { without } from './records'

describe('without', () => {
  it('drops the key into a new object and leaves the original alone', () => {
    const map = { a: 1, b: 2 }
    expect(without(map, 'a')).toEqual({ b: 2 })
    expect(map).toEqual({ a: 1, b: 2 })
  })

  it('hands back the same object when there is nothing to drop, so a state update is no change', () => {
    const map = { a: 1 }
    expect(without(map, 'z')).toBe(map)
  })
})
