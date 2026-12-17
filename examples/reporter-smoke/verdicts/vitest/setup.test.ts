import { beforeAll, describe, test } from 'vitest'

describe('cart', () => {
  beforeAll(() => {
    throw new Error('sentinel-hook')
  })

  test('never runs', () => {})
})
