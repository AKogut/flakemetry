import { describe, expect, it } from 'vitest'

import { buildReport } from '../build-report'
import { verdictOf } from '../page/verdict'
import { sourceTryOf } from '../run-source'
import { batchOf, execution, runOf } from './samples'

const verdict = (...parameters: Parameters<typeof buildReport>): string =>
  verdictOf(buildReport(...parameters).tests[0]!)

describe('the verdict of a test', () => {
  it('says what the tries say', () => {
    const second = { attempt: 2, retryOfIndex: 0 }
    expect(verdict(runOf([execution('a', 'pass')]))).toBe('Passed on the first try')
    expect(verdict(runOf([execution('a', 'fail')]))).toBe('Failed on its only try')
    expect(verdict(runOf([execution('a', 'fail'), execution('a', 'fail', second)]))).toBe(
      'Failed on all 2 tries, each time with the same error',
    )
    expect(verdict(runOf([execution('a', 'fail'), execution('a', 'flaky', second)]))).toBe(
      'Passed on try 2 after 1 failure',
    )
  })

  it('does not count a passed try as a failure', () => {
    const tries = [execution('a', 'pass'), execution('a', 'fail')].map((each) =>
      sourceTryOf(batchOf([each])),
    )
    expect(verdict([{ tries }])).toBe('Failed on 1 of 2 tries')
  })

  it('does not name a try when the format keeps only one', () => {
    const from = (status: 'pass' | 'fail') => [
      { tries: [{ executions: [execution('a', status)] }] },
    ]
    expect(verdict(from('pass'))).toBe('Passed')
    expect(verdict(from('fail'))).toBe('Failed')
  })
})
