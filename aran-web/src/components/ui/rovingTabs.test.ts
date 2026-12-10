import { describe, expect, it } from 'vitest'
import { rovingTabIndex } from './rovingTabs'

describe('rovingTabIndex — where a key moves in a tab strip (APG tabs)', () => {
  it('steps with the arrows and wraps at both ends', () => {
    expect(rovingTabIndex('ArrowRight', 1, 3)).toBe(2)
    expect(rovingTabIndex('ArrowRight', 2, 3)).toBe(0)
    expect(rovingTabIndex('ArrowLeft', 1, 3)).toBe(0)
    expect(rovingTabIndex('ArrowLeft', 0, 3)).toBe(2)
  })

  it('jumps to the ends with Home and End', () => {
    expect(rovingTabIndex('Home', 2, 3)).toBe(0)
    expect(rovingTabIndex('End', 0, 3)).toBe(2)
  })

  it('leaves every other key, and an empty strip, alone', () => {
    expect(rovingTabIndex('Delete', 1, 3)).toBeNull()
    expect(rovingTabIndex('Enter', 1, 3)).toBeNull()
    expect(rovingTabIndex('ArrowRight', 0, 0)).toBeNull()
  })
})
