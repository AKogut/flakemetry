import type { TestStatus } from '@flakemetry/contracts'

import type { RecordedError, RecordedTest } from './recorder'

export const FAILED_TO_LOAD = '(failed to load)'
export const OUTSIDE_THE_TESTS = '(error outside the tests)'

export interface FailureOutsideTests {
  filePath: string
  suite?: string
  title: typeof FAILED_TO_LOAD | typeof OUTSIDE_THE_TESTS
  variant?: string | null
  startedAt: Date
  error: RecordedError
}

export const failuresOutsideTests = (failures: readonly FailureOutsideTests[]): RecordedTest[] => {
  const distinct = new Map(
    failures.map((failure) => {
      const { filePath, suite, title, variant, error } = failure
      return [JSON.stringify([filePath, suite, title, variant, error.message]), failure]
    }),
  )
  return [...distinct.values()].map((failure) => ({
    ...failure,
    suite: [failure.filePath, failure.suite].filter(Boolean).join(' > '),
    status: 'fail',
    attempt: 1,
    retryOfIndex: null,
    durationMs: 0,
  }))
}

export interface Attempt {
  status: TestStatus
  retryOfIndex?: number | null
}

export const groupAttemptsOfOneTest = (executions: readonly Attempt[]): number[][] => {
  const groups: number[][] = []
  const groupOf: number[][] = []
  for (const [index, { retryOfIndex }] of executions.entries()) {
    const known = retryOfIndex == null ? undefined : groupOf[retryOfIndex]
    const group = known ?? []
    if (!known) groups.push(group)
    group.push(index)
    groupOf.push(group)
  }
  return groups
}

export const lastingFailures = <T extends Attempt>(executions: readonly T[]): T[] =>
  groupAttemptsOfOneTest(executions)
    .map((attempts) => executions[attempts.at(-1)!]!)
    .filter(({ status }) => status === 'fail')
