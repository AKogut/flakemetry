import { describe, expect, it } from 'vitest'

import { startOfWindow } from '../window'

describe('startOfWindow', () => {
  it('counts today as one of the days', () => {
    const late = new Date('2026-08-05T23:59:00Z')

    expect(startOfWindow(1, late).toISOString()).toBe('2026-08-05T00:00:00.000Z')
    expect(startOfWindow(7, late).toISOString()).toBe('2026-07-30T00:00:00.000Z')
  })

  it('starts on the same day whatever the hour is', () => {
    expect(startOfWindow(7, new Date('2026-08-05T00:00:00Z'))).toEqual(
      startOfWindow(7, new Date('2026-08-05T23:59:59Z')),
    )
  })

  it('crosses the end of a month and of a year', () => {
    expect(startOfWindow(30, new Date('2027-01-10T12:00:00Z')).toISOString()).toBe(
      '2026-12-12T00:00:00.000Z',
    )
  })
})
