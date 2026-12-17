import { expect, test } from '@playwright/test'

test('passes on its second try', ({}, { retry }) => {
  expect(retry).toBe(1)
})
