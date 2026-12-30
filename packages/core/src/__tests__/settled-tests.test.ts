import { describe, expect, it } from 'vitest'

import { settleTests, type TestAttempt } from '../settled-tests'

const attempt = (
  title: string,
  status: TestAttempt['status'],
  retryOfIndex?: number,
): TestAttempt => ({ filePath: 'a.spec.ts', suite: '', title, status, retryOfIndex })

const outcomes = (...tries: TestAttempt[][]): [string, string, number][] =>
  settleTests(tries).map(({ first, outcome, attempts }) => [first.title, outcome, attempts.length])

describe('settleTests', () => {
  it('lets the last attempt that ran decide', () => {
    expect(
      outcomes([
        attempt('a', 'fail'),
        attempt('a', 'flaky', 0),
        attempt('b', 'fail'),
        attempt('b', 'fail', 2),
        attempt('c', 'skip'),
        attempt('d', 'pass'),
        attempt('e', 'fail'),
        attempt('e', 'skip', 6),
      ]),
    ).toEqual([
      ['a', 'flaky', 2],
      ['b', 'failed', 2],
      ['c', 'skipped', 1],
      ['d', 'passed', 1],
      ['e', 'failed', 2],
    ])
  })

  it('keeps tests with one name apart when they are not tries of each other', () => {
    expect(outcomes([attempt('a', 'fail'), attempt('a', 'pass')])).toEqual([
      ['a', 'failed', 1],
      ['a', 'passed', 1],
    ])
  })

  it('joins a file that was run again', () => {
    expect(outcomes([attempt('a', 'fail'), attempt('b', 'fail')], [attempt('a', 'pass')])).toEqual([
      ['a', 'flaky', 2],
      ['b', 'flaky', 1],
    ])
    expect(outcomes([attempt('a', 'pass')], [attempt('a', 'fail')])).toEqual([['a', 'failed', 2]])
  })
})
