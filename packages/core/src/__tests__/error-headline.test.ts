import { describe, expect, it } from 'vitest'

import { errorHeadline, isSameError } from '../error-headline'

describe('errorHeadline', () => {
  it.each([
    ['answer was 503', 'answer was 503'],
    ['\n\n  answer   was\t503 \n    at cart.spec.ts:3', 'answer was 503'],
    ['\u001b[31manswer\u001b[39m was 503', 'answer was 503'],
    ['answer was 503&#10;at cart.spec.ts:3', 'answer was 503'],
    ['answer was 503\rat cart.spec.ts:3', 'answer was 503'],
  ])('reads %j as %s', (message, headline) => {
    expect(errorHeadline(message)).toBe(headline)
  })

  it.each(['', ' \n\t ', '\u001b[31m\u001b[39m'])('has nothing to say about %j', (message) => {
    expect(errorHeadline(message)).toBeNull()
  })

  it('leaves out a secret', () => {
    const token = `ghp_${'a1B2'.repeat(9)}`

    expect(errorHeadline(`refused ${token}`)).not.toContain(token)
  })
})

describe('isSameError', () => {
  it('looks past the numbers that change from try to try', () => {
    expect(isSameError('no answer after 5001 ms', 'no answer after 5004 ms')).toBe(true)
    expect(isSameError('no answer after 5001 ms', 'order 17 already exists')).toBe(false)
  })
})
