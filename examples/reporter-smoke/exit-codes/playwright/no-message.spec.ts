import { test } from '@playwright/test'

test('throws an error with no message', () => {
  throw new Error()
})
