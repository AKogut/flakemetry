jest.retryTimes(2)

let tries = 0

test('records a test that passes on its second try', () => {
  tries += 1
  expect(tries).toBe(2)
})
