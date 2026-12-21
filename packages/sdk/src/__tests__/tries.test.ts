import { describe, expect, it } from 'vitest'

import { errorOfEachTry, lastingFailures, type RecordedTest, withFailedTries } from '../index'

describe('errorOfEachTry', () => {
  it('gives each failed try its own error when there is one for each', () => {
    expect(errorOfEachTry(['a', 'b', 'c'], 3)).toEqual(['a', 'b', 'c'])
  })

  it('names only the first and the last when the tries left more errors than that', () => {
    expect(errorOfEachTry(['a', 'a2', 'b', 'c', 'c2'], 3)).toEqual(['a', null, 'c2'])
    expect(errorOfEachTry(['a', 'a2'], 1)).toEqual(['a'])
  })

  it('makes up no try whose error is not known', () => {
    expect(errorOfEachTry(['a'], 3)).toEqual(['a'])
    expect(errorOfEachTry([], 2)).toEqual([])
    expect(errorOfEachTry(['a'], 0)).toEqual([])
  })
})

describe('withFailedTries', () => {
  const startedAt = new Date('2026-07-16T10:00:00Z')
  const last: RecordedTest = {
    filePath: 'cart.test.ts',
    suite: 'cart',
    title: 'pays',
    status: 'flaky',
    startedAt,
    durationMs: 3,
    error: null,
  }
  const failed = (message: string) => ({ error: { message }, startedAt, durationMs: 1 })

  it('puts the failed tries first and links each later one to the first', () => {
    const tests = withFailedTries(last, [failed('501'), failed('502')], 7)

    expect(tests).toMatchObject([
      { title: 'pays', status: 'fail', attempt: 1, retryOfIndex: null, error: { message: '501' } },
      { title: 'pays', status: 'fail', attempt: 2, retryOfIndex: 7, error: { message: '502' } },
      { title: 'pays', status: 'flaky', attempt: 3, retryOfIndex: 7, error: null, durationMs: 3 },
    ])
  })

  it('leaves a test without failed tries as one execution', () => {
    expect(withFailedTries(last, [], 7)).toEqual([{ ...last, attempt: 1, retryOfIndex: null }])
  })

  it('leaves no lasting failure when the last try passed', () => {
    expect(lastingFailures(withFailedTries(last, [failed('501')], 0))).toEqual([])
    expect(
      lastingFailures(withFailedTries({ ...last, status: 'fail' }, [failed('501')], 0)),
    ).toHaveLength(1)
  })
})
