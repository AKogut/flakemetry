import type { ExecutionListItem, RunCounts, RunDetail } from '@flakemetry/contracts'
import { computeErrorSignature } from '@flakemetry/core'

export type RunTestOutcome = 'failed' | 'flaky' | 'skipped' | 'passed'

export interface RunTest {
  testIdentityId: string
  title: string
  suite: string
  filePath: string
  outcome: RunTestOutcome
  attempts: ExecutionListItem[]
  shown: ExecutionListItem
}

export interface RunTests {
  failed: RunTest[]
  flaky: RunTest[]
  skipped: RunTest[]
  passed: RunTest[]
  failedAttempts: number
  rescuedAttempts: number
  stored: number
}

const NATURAL_ORDER = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

const isFail = (execution: ExecutionListItem): boolean => execution.status === 'fail'
const isGreen = (execution: ExecutionListItem): boolean =>
  execution.status === 'pass' || execution.status === 'flaky'

export const outcomeOf = (attempts: readonly ExecutionListItem[]): RunTestOutcome => {
  const failed = attempts.some(isFail)
  if (
    attempts.some((attempt) => attempt.status === 'flaky') ||
    (failed && attempts.some(isGreen))
  ) {
    return 'flaky'
  }
  if (failed) return 'failed'
  return attempts.every((attempt) => attempt.status === 'skip') ? 'skipped' : 'passed'
}

const byAttempt = (a: ExecutionListItem, b: ExecutionListItem): number =>
  a.attempt - b.attempt || a.startedAt.getTime() - b.startedAt.getTime()

const shownOf = (outcome: RunTestOutcome, attempts: ExecutionListItem[]): ExecutionListItem => {
  const last = <T>(items: T[]): T | undefined => items[items.length - 1]
  const fallback = attempts[attempts.length - 1] as ExecutionListItem
  if (outcome === 'failed') return last(attempts.filter(isFail)) ?? fallback
  if (outcome === 'flaky' || outcome === 'passed') return last(attempts.filter(isGreen)) ?? fallback
  return fallback
}

const byLocation = (a: RunTest, b: RunTest): number =>
  NATURAL_ORDER.compare(a.filePath, b.filePath) ||
  NATURAL_ORDER.compare(a.suite, b.suite) ||
  NATURAL_ORDER.compare(a.title, b.title)

export const groupRunTests = (executions: readonly ExecutionListItem[]): RunTests => {
  const attemptsByTest = new Map<string, ExecutionListItem[]>()
  for (const execution of executions) {
    const attempts = attemptsByTest.get(execution.testIdentityId) ?? []
    attempts.push(execution)
    attemptsByTest.set(execution.testIdentityId, attempts)
  }

  const groups: Record<RunTestOutcome, RunTest[]> = {
    failed: [],
    flaky: [],
    skipped: [],
    passed: [],
  }
  let failedAttempts = 0
  let rescuedAttempts = 0
  for (const [testIdentityId, unordered] of attemptsByTest) {
    const attempts = [...unordered].sort(byAttempt)
    const outcome = outcomeOf(attempts)
    const failures = attempts.filter(isFail).length
    failedAttempts += failures
    if (outcome === 'flaky') rescuedAttempts += failures
    const first = attempts[0] as ExecutionListItem
    groups[outcome].push({
      testIdentityId,
      title: first.title,
      suite: first.suite,
      filePath: first.filePath,
      outcome,
      attempts,
      shown: shownOf(outcome, attempts),
    })
  }

  return {
    failed: groups.failed.sort(byLocation),
    flaky: groups.flaky.sort(byLocation),
    skipped: groups.skipped.sort(byLocation),
    passed: groups.passed.sort(byLocation),
    failedAttempts,
    rescuedAttempts,
    stored: executions.length,
  }
}

const count = (value: number, one: string, many = `${one}s`): string =>
  `${value.toLocaleString('en')} ${value === 1 ? one : many}`

export const missingExecutions = (counts: RunCounts, tests: RunTests): number =>
  Math.max(0, counts.total - tests.stored)

export interface CountMeaning {
  key: 'passed' | 'failed' | 'flaky' | 'skipped'
  value: number
  label: string
  meaning: string
}

const failedMeaning = (counts: RunCounts, tests: RunTests): string => {
  if (counts.failed === 0) return 'No attempt failed.'
  if (missingExecutions(counts, tests) > 0) {
    return 'Attempts that failed, retries included.'
  }
  const unrescued = tests.failedAttempts - tests.rescuedAttempts
  if (unrescued === 0) {
    return counts.failed === 1
      ? 'One attempt failed, and a retry rescued it.'
      : `All ${counts.failed.toLocaleString('en')} failed attempts were rescued by a retry.`
  }
  const fromFailed = `${count(unrescued, 'attempt')} from ${count(tests.failed.length, 'test')} that failed`
  return tests.rescuedAttempts === 0
    ? `${fromFailed}.`
    : `${count(tests.rescuedAttempts, 'attempt')} rescued by a retry, and ${fromFailed}.`
}

export const describeCounts = (counts: RunCounts, tests: RunTests): CountMeaning[] => [
  {
    key: 'passed',
    value: counts.passed,
    label: 'passed',
    meaning: 'Passed on the first attempt.',
  },
  {
    key: 'failed',
    value: counts.failed,
    label: counts.failed === 1 ? 'failed attempt' : 'failed attempts',
    meaning: failedMeaning(counts, tests),
  },
  {
    key: 'flaky',
    value: counts.flaky,
    label: 'flaky',
    meaning: 'Failed, then passed on a retry.',
  },
  {
    key: 'skipped',
    value: counts.skipped,
    label: 'skipped',
    meaning: 'Did not run.',
  },
]

export type VerdictTone = 'pass' | 'fail' | 'neutral'

const STATUS_SOURCE = 'A run’s status is the conclusion its report or CI job came to'

export interface RunVerdict {
  tone: VerdictTone
  headline: string
  reason: string
}

export const explainVerdict = (
  run: Pick<RunDetail, 'status' | 'counts'>,
  tests: RunTests,
): RunVerdict => {
  const { status, counts } = run
  if (status === 'running') {
    return {
      tone: 'neutral',
      headline: 'Still running',
      reason: 'The counts are what it has reported so far.',
    }
  }
  if (status === 'canceled') {
    return {
      tone: 'neutral',
      headline: 'Cancelled',
      reason:
        'It stopped before it finished, so it is neither red nor green. The tests below are the ones it got through.',
    }
  }
  if (counts.total === 0) {
    return status === 'failed'
      ? {
          tone: 'fail',
          headline: 'No tests ran',
          reason:
            'The run failed before it reported any test, so the reason is in its CI job, not in a test result.',
        }
      : { tone: 'pass', headline: 'Passed', reason: 'It reported no tests.' }
  }
  if (tests.stored === 0) {
    return {
      tone: status === 'passed' ? 'pass' : 'fail',
      headline: status === 'passed' ? 'Passed' : 'Failed',
      reason:
        'Its executions are no longer stored, so the counts are all that is left of which tests failed and which a retry rescued.',
    }
  }

  const failedTests = tests.failed.length
  const rescuedTests = tests.flaky.length
  const rescued =
    tests.rescuedAttempts > 0
      ? `a retry rescued ${count(rescuedTests, 'test')} after ${count(tests.rescuedAttempts, 'failed attempt')}`
      : null

  if (status === 'passed') {
    if (failedTests > 0) {
      return {
        tone: 'pass',
        headline: 'Passed',
        reason: `${count(failedTests, 'test')} failed, yet the run reported itself as passed. ${STATUS_SOURCE}, which can let a failure through, as with a test that is expected to fail or a spec file that passed when it ran again.`,
      }
    }
    if (rescued) {
      return {
        tone: 'pass',
        headline: 'Passed',
        reason: `No test failed in the end: ${rescued}. A failure a retry recovers does not fail the run.`,
      }
    }
    return {
      tone: 'pass',
      headline: 'Passed',
      reason: 'Every test that ran passed on its first attempt.',
    }
  }

  if (failedTests > 0) {
    return {
      tone: 'fail',
      headline: 'Failed',
      reason: `${count(failedTests, 'test')} failed, and no retry rescued ${failedTests === 1 ? 'it' : 'them'}.${rescued ? ` Besides those, ${rescued}.` : ''}`,
    }
  }
  return {
    tone: 'fail',
    headline: 'Failed',
    reason: `Every test it recorded passed, or passed on a retry. ${STATUS_SOURCE}, so it failed for a reason outside these results, such as a step that stopped before the rest of the tests ran.`,
  }
}

export const ERROR_HEAD = { lines: 3, chars: 400 } as const

export const errorHead = (message: string | null): string | null => {
  const lines = (message ?? '')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0)
  if (lines.length === 0) return null
  const head = lines.slice(0, ERROR_HEAD.lines).join('\n')
  if (head.length > ERROR_HEAD.chars) return `${head.slice(0, ERROR_HEAD.chars).trimEnd()} …`
  return lines.length > ERROR_HEAD.lines ? `${head} …` : head
}

const WHOLE_ERROR_CHARS = 4000

export const wholeError = (message: string | null): string | null => {
  const text = (message ?? '')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .trim()
  if (!text) return null
  return text.length > WHOLE_ERROR_CHARS ? `${text.slice(0, WHOLE_ERROR_CHARS).trimEnd()} …` : text
}

export const TESTS_SHOWN_PER_GROUP = 100

export interface FailureCluster {
  key: string
  tests: RunTest[]
  total: number
}

export const clusterFailures = (tests: readonly RunTest[]): FailureCluster[] => {
  const hashes = new Map<string, string>()
  const hashOf = (message: string): string => {
    const known = hashes.get(message)
    if (known) return known
    const hash = computeErrorSignature(message).normalizedHash
    hashes.set(message, hash)
    return hash
  }

  const clusters = new Map<string, RunTest[]>()
  for (const test of tests) {
    const message = test.shown.errorMessage?.trim()
    const key = message ? hashOf(message) : test.testIdentityId
    const cluster = clusters.get(key)
    if (cluster) cluster.push(test)
    else clusters.set(key, [test])
  }

  const all = [...clusters].map(([key, own]) => ({ key, tests: own, total: own.length }))
  return [
    ...all.filter(({ total }) => total > 1).sort((a, b) => b.total - a.total),
    ...all.filter(({ total }) => total === 1),
  ]
}

export const firstOfClusters = (
  clusters: readonly FailureCluster[],
  limit: number = TESTS_SHOWN_PER_GROUP,
): FailureCluster[] => {
  let left = limit
  return clusters.flatMap((cluster) => {
    const tests = cluster.tests.slice(0, left)
    left -= tests.length
    return tests.length > 0 ? [{ ...cluster, tests }] : []
  })
}

export const findTests = (tests: RunTests, text: string): RunTests => {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return tests
  const matches = (test: RunTest): boolean => {
    const searched = [
      test.title,
      test.suite,
      test.filePath,
      ...test.attempts.map((attempt) => attempt.errorMessage ?? ''),
    ]
      .join('\n')
      .toLowerCase()
    return words.every((word) => searched.includes(word))
  }
  return {
    ...tests,
    failed: tests.failed.filter(matches),
    flaky: tests.flaky.filter(matches),
    skipped: tests.skipped.filter(matches),
    passed: tests.passed.filter(matches),
  }
}
