import type { TestStatus } from '@flakemetry/contracts'
import {
  errorOfEachTry,
  FAILED_TO_LOAD,
  type FailedTry,
  type FailureOutsideTests,
  failuresOutsideTests,
  OUTSIDE_THE_TESTS,
  type RecordedError,
  type RecordedTest,
  withFailedTries,
} from '@flakemetry/sdk'

export interface JestAssertionResult {
  title: string
  ancestorTitles?: string[]
  status: string
  duration?: number | null
  startAt?: number | null
  failureMessages?: string[]
  invocations?: number
  retryReasons?: string[]
}

export interface JestFileResult {
  testFilePath: string
  testResults: JestAssertionResult[]
  displayName?: { name?: string } | null
  testExecError?: { message?: string; stack?: string } | null
  failureMessage?: string | null
}

export interface JestAggregatedResult {
  startTime?: number
  testResults: JestFileResult[]
  numFailedTests?: number
  numRuntimeErrorTestSuites?: number
  snapshot?: { failure?: boolean }
}

const statusFromJest = (status: string, failedBefore: boolean): TestStatus => {
  if (status === 'failed') return 'fail'
  if (status === 'passed' || status === 'focused') return failedBefore ? 'flaky' : 'pass'
  return 'skip'
}

const hasRetryReasons = ({ retryReasons }: JestAssertionResult): boolean =>
  (retryReasons?.length ?? 0) > 0

const failedBefore = (assertion: JestAssertionResult, reasonsKept: boolean): boolean =>
  (assertion.invocations ?? 1) > 1 && (!reasonsKept || hasRetryReasons(assertion))

const ANSI = /\[[0-9;]*m/g
const STACK_FRAME = /^\s*at\s/
const MAX_MESSAGE_LENGTH = 1000

/**
 * Playwright and Vitest hand the reporter a structured error whose `message` already
 * carries the expected and received values. Jest hands over a rendered string instead,
 * whose first line is only the matcher header — "expect(received).toBe(expected)" — which
 * is byte-identical for every `toBe` failure in a project. Keeping just that line collapsed
 * every assertion failure onto one error signature, so clustering grouped unrelated tests
 * and root-cause analysis was handed a prompt with no actual values in it.
 *
 * Everything up to the first stack frame is the part Jest wrote for a human to read.
 */
const summarizeFailure = (failure: string): string => {
  const lines = failure.replace(ANSI, '').split('\n')
  const frame = lines.findIndex((line) => STACK_FRAME.test(line))
  const summary = (frame === -1 ? lines : lines.slice(0, frame))
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join(' ')
  return summary.length > 0 ? summary.slice(0, MAX_MESSAGE_LENGTH) : 'test failed'
}

const recordedError = (failure: string, stack = failure): RecordedError => ({
  type: null,
  message: summarizeFailure(failure),
  stack: stack.replace(ANSI, ''),
})

const failedTriesOf = (
  { invocations = 1, retryReasons = [] }: JestAssertionResult,
  startedAt: Date,
): FailedTry[] =>
  errorOfEachTry(retryReasons, invocations - 1).map((reason) => ({
    error: reason === null ? null : recordedError(reason),
    startedAt,
    durationMs: 0,
  }))

const errorOutsideTests = ({ testExecError, failureMessage }: JestFileResult): RecordedError => {
  const { message, stack } = testExecError ?? {}
  return recordedError(message || stack || failureMessage || '', stack || failureMessage || '')
}

export const jestRunFailed = (results: JestAggregatedResult): boolean =>
  Boolean(results.numFailedTests || results.numRuntimeErrorTestSuites || results.snapshot?.failure)

const relativize = (rootDir: string, filePath: string): string => {
  if (rootDir && filePath.startsWith(rootDir)) {
    return filePath.slice(rootDir.length).replace(/^[/\\]+/, '')
  }
  return filePath
}

export const mapJestResults = (
  results: JestAggregatedResult,
  rootDir: string,
  fallbackStart: Date,
  severalProjects = false,
): RecordedTest[] => {
  const out: RecordedTest[] = []
  const outside: FailureOutsideTests[] = []
  for (const file of results.testResults ?? []) {
    const filePath = relativize(rootDir, file.testFilePath)
    const variant = severalProjects ? file.displayName?.name || undefined : undefined
    const assertions = file.testResults ?? []
    const reasonsKept = assertions.some(hasRetryReasons)
    for (const assertion of assertions) {
      const status = statusFromJest(assertion.status, failedBefore(assertion, reasonsKept))
      const [failure] = status === 'fail' ? (assertion.failureMessages ?? []) : []
      const startedAt = assertion.startAt != null ? new Date(assertion.startAt) : fallbackStart
      const test: RecordedTest = {
        filePath,
        suite: (assertion.ancestorTitles ?? []).filter((title) => title.length > 0).join(' > '),
        title: assertion.title,
        variant,
        status,
        startedAt,
        durationMs: Math.max(0, Math.round(assertion.duration ?? 0)),
        error: failure ? recordedError(failure) : null,
      }
      const failedTries = status === 'skip' ? [] : failedTriesOf(assertion, startedAt)
      out.push(...withFailedTries(test, failedTries, out.length))
    }
    if (file.testExecError) {
      outside.push({
        filePath,
        title: assertions.length > 0 ? OUTSIDE_THE_TESTS : FAILED_TO_LOAD,
        variant,
        startedAt: fallbackStart,
        error: errorOutsideTests(file),
      })
    }
  }
  return [...out, ...failuresOutsideTests(outside)]
}
