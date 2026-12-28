import { describe, expect, test } from 'vitest'

describe('money', () => {
  test('rounds half a cent up', () => {
    expect(Math.round(10.5)).toBe(11)
  })

  test('formats a price', () => {
    expect({ amount: 12, currency: 'EUR' }).toEqual({ amount: 12, currency: 'USD' })
  })

  let tries = 0
  test('reads the rate of the day', { retry: 2 }, () => {
    tries += 1
    if (tries < 3) throw new Error(`the rate is not there yet, asked ${tries} times`)
  })
})
