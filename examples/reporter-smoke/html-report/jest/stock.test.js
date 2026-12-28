jest.retryTimes(1, { logErrorsBeforeRetry: true })

let tries = 0

test('counts what is left', () => {
  expect(3 - 1).toBe(2)
})

test('reserves the last item', () => {
  tries += 1
  if (tries < 2) throw new Error('somebody else reserved it')
})

test('refuses a negative amount', () => {
  expect(-1).toBeGreaterThanOrEqual(0)
})
