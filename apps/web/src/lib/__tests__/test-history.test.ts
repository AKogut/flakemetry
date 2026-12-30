import { describe, expect, it } from 'vitest'

import { errorsOf, neighboursOf } from '../test-history'
import { tryOf } from './history-of-tries'

describe('errorsOf', () => {
  it('counts the failures of each error, the most common first', () => {
    const errors = errorsOf([
      tryOf(0, 'fail', { errorMessage: 'Not found' }),
      tryOf(1, 'fail', { errorMessage: 'Timeout of 5000ms exceeded' }),
      tryOf(2, 'pass'),
      tryOf(3, 'fail', { errorMessage: 'Timeout of 9000ms exceeded' }),
      tryOf(4, 'fail', { errorMessage: 'Server is down' }),
    ])

    expect(
      errors.map(({ message, tries, latest }) => [message, tries.length, latest.executionId]),
    ).toEqual([
      ['Timeout of 9000ms exceeded', 2, 'execution-3'],
      ['Server is down', 1, 'execution-4'],
      ['Not found', 1, 'execution-0'],
    ])
  })

  it('keeps the failures without a message together', () => {
    const errors = errorsOf([
      tryOf(0, 'fail', { errorMessage: null }),
      tryOf(1, 'fail', { errorMessage: '' }),
    ])
    expect(errors).toHaveLength(1)
    expect(errors[0]?.tries).toHaveLength(2)
  })

  it('has none for a test that never failed', () => {
    expect(errorsOf([tryOf(0, 'pass'), tryOf(1, 'flaky'), tryOf(2, 'skip')])).toEqual([])
  })
})

describe('neighboursOf', () => {
  const history = [
    tryOf(0, 'fail'),
    tryOf(1, 'pass'),
    tryOf(2, 'fail'),
    tryOf(3, 'pass'),
    tryOf(4, 'fail'),
  ]
  const around = (index: number) => {
    const { earlier, later, place, total } = neighboursOf(history, history[index]!)
    return [earlier?.executionId, later?.executionId, place, total]
  }

  it('leads from one failure to the next and says which one it is', () => {
    expect(around(0)).toEqual([undefined, 'execution-2', 1, 3])
    expect(around(2)).toEqual(['execution-0', 'execution-4', 2, 3])
    expect(around(4)).toEqual(['execution-2', undefined, 3, 3])
  })

  it('finds the failures around a try that passed', () => {
    expect(around(3)).toEqual(['execution-2', 'execution-4', 0, 3])
  })
})
