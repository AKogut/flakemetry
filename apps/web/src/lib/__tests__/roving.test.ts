import { describe, expect, it } from 'vitest'

import { nextPlace } from '../roving'

describe('nextPlace', () => {
  it('steps along and stops at both ends', () => {
    expect(nextPlace('ArrowRight', 0, 3)).toBe(1)
    expect(nextPlace('ArrowRight', 2, 3)).toBe(2)
    expect(nextPlace('ArrowLeft', 2, 3)).toBe(1)
    expect(nextPlace('ArrowLeft', 0, 3)).toBe(0)
  })

  it('jumps to the ends', () => {
    expect(nextPlace('Home', 5, 9)).toBe(0)
    expect(nextPlace('End', 5, 9)).toBe(8)
  })

  it('leaves every other key to the page', () => {
    expect(nextPlace('Tab', 1, 3)).toBeNull()
    expect(nextPlace('ArrowDown', 1, 3)).toBeNull()
    expect(nextPlace('End', 0, 0)).toBeNull()
  })
})
