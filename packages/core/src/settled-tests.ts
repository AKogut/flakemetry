import type { JsonRecord, TestStatus } from '@flakemetry/contracts'

export type TestOutcome = 'passed' | 'failed' | 'flaky' | 'skipped'

export interface TestAttempt {
  filePath: string
  suite: string
  title: string
  params?: JsonRecord | null
  status: TestStatus
  retryOfIndex?: number | null
}

export interface SettledTest<T extends TestAttempt> {
  key: string
  first: T
  attempts: T[]
  outcome: TestOutcome
}

const outcomeOf = (attempts: readonly TestAttempt[]): TestOutcome => {
  const ran = attempts.filter(({ status }) => status !== 'skip')
  const last = ran.at(-1)
  if (!last) return 'skipped'
  if (last.status === 'fail') return 'failed'
  return ran.some(({ status }) => status !== 'pass') ? 'flaky' : 'passed'
}

export const settleTests = <T extends TestAttempt>(
  tries: readonly (readonly T[])[],
): SettledTest<T>[] => {
  const tests = new Map<string, { first: T; attempts: T[]; lastTry: number }>()
  tries.forEach((attempts, index) => {
    const keys: string[] = []
    const repeats = new Map<string, number>()
    for (const attempt of attempts) {
      let key = attempt.retryOfIndex == null ? undefined : keys[attempt.retryOfIndex]
      if (key === undefined) {
        const { filePath, suite, title, params } = attempt
        const identity = JSON.stringify([filePath, suite, title, params ?? null])
        const repeat = (repeats.get(identity) ?? 0) + 1
        repeats.set(identity, repeat)
        key = `${identity} ${repeat}`
      }
      keys.push(key)
      const test = tests.get(key) ?? { first: attempt, attempts: [], lastTry: index }
      test.attempts.push(attempt)
      test.lastTry = index
      tests.set(key, test)
    }
  })

  const settled = [...tests].map(([key, test]) => ({
    ...test,
    key,
    outcome: outcomeOf(test.attempts),
  }))
  const lastTryFailed = settled.some(
    ({ outcome, lastTry }) => outcome === 'failed' && lastTry === tries.length - 1,
  )
  return settled.map(({ key, first, attempts, outcome }) => ({
    key,
    first,
    attempts,
    outcome: outcome === 'failed' && !lastTryFailed ? 'flaky' : outcome,
  }))
}
