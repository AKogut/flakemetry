import { afterAll, describe, test } from 'vitest'

describe('cart', () => {
  afterAll(() => {
    throw new Error('sentinel-hook')
  })

  test('passes', () => {})
})
