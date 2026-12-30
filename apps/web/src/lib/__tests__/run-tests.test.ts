import type { ExecutionListItem, RunCounts, TestStatus } from '@flakemetry/contracts'
import { describe, expect, it } from 'vitest'

import {
  clusterFailures,
  describeCounts,
  ERROR_HEAD,
  errorHead,
  explainVerdict,
  findTests,
  firstOfClusters,
  groupRunTests,
  missingExecutions,
  outcomeOf,
  wholeError,
} from '../run-tests'

const START = new Date('2026-11-30T15:52:21Z')
let sequence = 0

const attempt = (
  test: string,
  number: number,
  status: TestStatus,
  over: Partial<ExecutionListItem> = {},
): ExecutionListItem => {
  sequence += 1
  return {
    id: `execution-${sequence}`,
    testIdentityId: test,
    filePath: `src/tests/${test}.spec.ts`,
    suite: 'Authentication',
    title: `${test} title`,
    params: null,
    status,
    attempt: number,
    startedAt: new Date(START.getTime() + sequence * 1000),
    durationMs: 1000,
    errorMessage: status === 'fail' ? 'Failed to enter the expected text' : null,
    hasRca: false,
    hasSpans: false,
    setAside: null,
    artifacts: [],
    ...over,
  }
}

const countsOf = (executions: ExecutionListItem[]): RunCounts => {
  const counts = { total: executions.length, passed: 0, failed: 0, skipped: 0, flaky: 0 }
  for (const execution of executions) {
    if (execution.status === 'pass') counts.passed += 1
    if (execution.status === 'fail') counts.failed += 1
    if (execution.status === 'skip') counts.skipped += 1
    if (execution.status === 'flaky') counts.flaky += 1
  }
  return counts
}

const passing = (count: number): ExecutionListItem[] =>
  Array.from({ length: count }, (_, index) => attempt(`pass-${index}`, 1, 'pass'))

const rescuedRun = (): ExecutionListItem[] => [
  ...passing(61),
  attempt('login', 1, 'fail'),
  attempt('login', 2, 'fail'),
  attempt('login', 3, 'flaky'),
  attempt('logout', 1, 'fail'),
  attempt('logout', 2, 'fail'),
  attempt('logout', 3, 'flaky'),
  attempt('loading', 1, 'skip'),
]

describe('outcomeOf', () => {
  it('reads a test that failed and then passed as flaky, whatever the retry was called', () => {
    expect(outcomeOf([attempt('a', 1, 'fail'), attempt('a', 2, 'flaky')])).toBe('flaky')
    expect(outcomeOf([attempt('a', 1, 'fail'), attempt('a', 2, 'pass')])).toBe('flaky')
    expect(outcomeOf([attempt('a', 1, 'flaky')])).toBe('flaky')
  })

  it('reads a test whose every attempt failed as failed', () => {
    expect(outcomeOf([attempt('a', 1, 'fail'), attempt('a', 2, 'fail')])).toBe('failed')
    expect(outcomeOf([attempt('a', 1, 'fail'), attempt('a', 2, 'skip')])).toBe('failed')
  })

  it('reads a test skipped on one attempt and passed on the next as passed', () => {
    expect(outcomeOf([attempt('a', 1, 'skip'), attempt('a', 2, 'pass')])).toBe('passed')
    expect(outcomeOf([attempt('a', 1, 'skip')])).toBe('skipped')
    expect(outcomeOf([attempt('a', 1, 'pass')])).toBe('passed')
  })
})

describe('groupRunTests', () => {
  it('turns 61 4 2 1 into two flaky tests whose four failed attempts a retry rescued', () => {
    const tests = groupRunTests(rescuedRun())

    expect(tests.failed).toEqual([])
    expect(tests.flaky.map((test) => test.testIdentityId)).toEqual(['login', 'logout'])
    expect(tests.flaky[0]?.attempts.map((each) => each.status)).toEqual(['fail', 'fail', 'flaky'])
    expect(tests.skipped.map((test) => test.testIdentityId)).toEqual(['loading'])
    expect(tests.passed).toHaveLength(61)
    expect(tests).toMatchObject({ failedAttempts: 4, rescuedAttempts: 4, stored: 68 })
  })

  it('orders attempts by number, not by arrival, and links a failure to its last attempt', () => {
    const second = attempt('a', 2, 'fail', { errorMessage: 'second' })
    const first = attempt('a', 1, 'fail', { errorMessage: 'first' })
    const [test] = groupRunTests([second, first]).failed

    expect(test?.attempts.map((each) => each.attempt)).toEqual([1, 2])
    expect(test?.shown.errorMessage).toBe('second')
  })

  it('links a flaky test to the attempt that passed', () => {
    const [test] = groupRunTests([attempt('a', 1, 'fail'), attempt('a', 2, 'flaky')]).flaky

    expect(test?.shown.status).toBe('flaky')
  })

  it('counts only the failed attempts of rescued tests as rescued', () => {
    const tests = groupRunTests([
      attempt('rescued', 1, 'fail'),
      attempt('rescued', 2, 'flaky'),
      attempt('broken', 1, 'fail'),
      attempt('broken', 2, 'fail'),
    ])

    expect(tests).toMatchObject({ failedAttempts: 3, rescuedAttempts: 1 })
    expect(tests.failed.map((test) => test.testIdentityId)).toEqual(['broken'])
  })

  it('sorts each group by file, suite and title, numbers in order', () => {
    const tests = groupRunTests([
      attempt('t10', 1, 'pass', { filePath: 'b.spec.ts', title: 'case 10' }),
      attempt('t9', 1, 'pass', { filePath: 'b.spec.ts', title: 'case 9' }),
      attempt('t1', 1, 'pass', { filePath: 'a.spec.ts', title: 'z' }),
    ])

    expect(tests.passed.map((test) => test.testIdentityId)).toEqual(['t1', 't9', 't10'])
  })
})

describe('describeCounts', () => {
  it('explains each number of 61 4 2 1 in the order the runs list shows them', () => {
    const executions = rescuedRun()
    const meanings = describeCounts(countsOf(executions), groupRunTests(executions))

    expect(meanings.map((entry) => [entry.value, entry.label])).toEqual([
      [61, 'passed'],
      [4, 'failed attempts'],
      [2, 'flaky'],
      [1, 'skipped'],
    ])
    expect(meanings[1]?.meaning).toBe('All 4 failed attempts were rescued by a retry.')
    expect(meanings[2]?.meaning).toBe('Failed, then passed on a retry.')
  })

  it('tells rescued attempts from the attempts of tests that failed', () => {
    const executions = [
      attempt('rescued', 1, 'fail'),
      attempt('rescued', 2, 'flaky'),
      attempt('broken', 1, 'fail'),
      attempt('broken', 2, 'fail'),
    ]
    const [, failed] = describeCounts(countsOf(executions), groupRunTests(executions))

    expect(failed?.meaning).toBe(
      '1 attempt rescued by a retry, and 2 attempts from 1 test that failed.',
    )
  })

  it('says when no failed attempt was rescued', () => {
    const executions = [attempt('a', 1, 'fail'), attempt('b', 1, 'fail'), ...passing(3)]
    const [, failed] = describeCounts(countsOf(executions), groupRunTests(executions))

    expect(failed?.meaning).toBe('2 attempts from 2 tests that failed.')
  })

  it('makes no claim about retries when some executions are no longer stored', () => {
    const executions = rescuedRun()
    const counts = countsOf(executions)
    const [, failed] = describeCounts(counts, groupRunTests(executions.slice(0, 61)))

    expect(failed?.meaning).toBe('Attempts that failed, retries included.')
    expect(missingExecutions(counts, groupRunTests(executions.slice(0, 61)))).toBe(7)
  })
})

describe('explainVerdict', () => {
  const verdictOf = (
    status: 'passed' | 'failed' | 'running' | 'canceled',
    executions = rescuedRun(),
  ) => explainVerdict({ status, counts: countsOf(executions) }, groupRunTests(executions))

  it('passes a run whose only failures a retry recovered, and says why', () => {
    expect(verdictOf('passed')).toEqual({
      tone: 'pass',
      headline: 'Passed',
      reason:
        'No test failed in the end: a retry rescued 2 tests after 4 failed attempts. A failure a retry recovers does not fail the run.',
    })
  })

  it('names the tests that failed when a run failed', () => {
    const executions = [...rescuedRun(), attempt('broken', 1, 'fail'), attempt('broken', 2, 'fail')]

    expect(verdictOf('failed', executions)).toEqual({
      tone: 'fail',
      headline: 'Failed',
      reason:
        '1 test failed, and no retry rescued it. Besides those, a retry rescued 2 tests after 4 failed attempts.',
    })
  })

  it('says why a run with no tests failed', () => {
    expect(verdictOf('failed', [])).toEqual({
      tone: 'fail',
      headline: 'No tests ran',
      reason:
        'The run failed before it reported any test, so the reason is in its CI job, not in a test result.',
    })
  })

  it('puts a red run whose every test passed down to its CI job', () => {
    const verdict = verdictOf('failed', passing(5))

    expect(verdict.tone).toBe('fail')
    expect(verdict.reason).toContain('Every test it recorded passed, or passed on a retry.')
    expect(verdict.reason).toContain('the conclusion its report or CI job came to')
  })

  it('says a green run let a failure through rather than calling it clean', () => {
    const verdict = verdictOf('passed', [...passing(3), attempt('hook', 1, 'fail')])

    expect(verdict.tone).toBe('pass')
    expect(verdict.reason).toMatch(/^1 test failed, yet the run reported itself as passed\./)
  })

  it('calls a clean run clean', () => {
    expect(verdictOf('passed', passing(3)).reason).toBe(
      'Every test that ran passed on its first attempt.',
    )
  })

  it('is neither red nor green while a run is going or after it was cancelled', () => {
    expect(verdictOf('running').tone).toBe('neutral')
    expect(verdictOf('canceled')).toMatchObject({ tone: 'neutral', headline: 'Cancelled' })
  })

  it('does not guess at retries when every execution is gone', () => {
    const verdict = explainVerdict(
      { status: 'failed', counts: countsOf(rescuedRun()) },
      groupRunTests([]),
    )

    expect(verdict.reason).toContain('Its executions are no longer stored')
  })
})

describe('errorHead', () => {
  it('keeps the first lines of an error and marks what it left out', () => {
    const message = ['Error: expected 200', '', 'Received: 500', '    at a.ts:1', '    at b.ts:2']
    expect(errorHead(message.join('\n'))).toBe(
      'Error: expected 200\nReceived: 500\n    at a.ts:1 …',
    )
  })

  it('keeps a short error whole', () => {
    expect(errorHead('Timed out')).toBe('Timed out')
    expect(errorHead(null)).toBeNull()
    expect(errorHead('\n  \n')).toBeNull()
  })

  it('cuts a long line', () => {
    const head = errorHead('x'.repeat(ERROR_HEAD.chars * 3))

    expect(head).toHaveLength(ERROR_HEAD.chars + 2)
    expect(head?.endsWith(' …')).toBe(true)
  })
})

describe('wholeError', () => {
  it('keeps every line and the spaces that align them', () => {
    expect(wholeError('\nExpected  \n  - 1\n  + 2\n\n    at a.ts\n')).toBe(
      'Expected\n  - 1\n  + 2\n\n    at a.ts',
    )
  })

  it('has nothing to say about an empty error', () => {
    expect(wholeError(null)).toBeNull()
    expect(wholeError(' \n ')).toBeNull()
  })

  it('stops at a length a page can hold', () => {
    const whole = wholeError('x'.repeat(100_000)) ?? ''
    expect(whole.length).toBeLessThan(4100)
    expect(whole.endsWith(' …')).toBe(true)
  })
})

describe('clusterFailures', () => {
  const failing = (test: string, errorMessage: string | null): ExecutionListItem =>
    attempt(test, 1, 'fail', { errorMessage })
  const clustersOf = (executions: ExecutionListItem[]) =>
    clusterFailures(groupRunTests(executions).failed)
  const shape = (clusters: ReturnType<typeof clusterFailures>) =>
    clusters.map(({ tests, total }) => [tests.map((test) => test.testIdentityId), total])

  it('puts tests with the same error together, the most common error first', () => {
    const clusters = clustersOf([
      failing('a', 'Not found'),
      failing('b', 'Timeout of 5000ms exceeded'),
      failing('c', 'Server is down'),
      failing('d', 'Timeout of 7000ms exceeded'),
      failing('e', 'Server is down'),
      failing('f', 'Server is down'),
    ])

    expect(shape(clusters)).toEqual([
      [['c', 'e', 'f'], 3],
      [['b', 'd'], 2],
      [['a'], 1],
    ])
  })

  it('does not call two missing errors the same', () => {
    expect(shape(clustersOf([failing('a', null), failing('b', ' ')]))).toEqual([
      [['a'], 1],
      [['b'], 1],
    ])
  })

  it('stops at the limit and remembers how many there are', () => {
    const clusters = clustersOf([
      failing('a', 'Server is down'),
      failing('b', 'Server is down'),
      failing('c', 'Server is down'),
      failing('d', 'Not found'),
    ])

    expect(shape(firstOfClusters(clusters, 2))).toEqual([[['a', 'b'], 3]])
    expect(shape(firstOfClusters(clusters, 4))).toEqual([
      [['a', 'b', 'c'], 3],
      [['d'], 1],
    ])
  })
})

describe('findTests', () => {
  const run = groupRunTests(rescuedRun())

  it('finds a test by every word, in its title, its place or one of its errors', () => {
    expect(findTests(run, 'LOGIN title').flaky.map((test) => test.testIdentityId)).toEqual([
      'login',
    ])
    expect(findTests(run, 'logout.spec').flaky).toHaveLength(1)
    expect(findTests(run, 'expected text').flaky).toHaveLength(2)
    expect(findTests(run, 'login nothing').flaky).toHaveLength(0)
  })

  it('keeps the whole run when there is nothing to find', () => {
    expect(findTests(run, '  ')).toBe(run)
  })
})
