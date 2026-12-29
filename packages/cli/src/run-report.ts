import { testLabel } from '@flakemetry/contracts'
import {
  errorHeadline,
  isSameError,
  plainErrorText,
  settleTests,
  type TestOutcome,
} from '@flakemetry/core'

import {
  type Attempt,
  countsRetriedFailures,
  groupTries,
  leftOutNotices,
  readSuiteFiles,
  type ResultFile,
} from './read-results'
import type { SuiteInput } from './suite-inputs'

export interface SuiteReport {
  name: string
  passed: number
  failed: number
  flaky: number
  skipped: number
  durationMs: number
  emptyInputs: number
  unreadableFiles: number
  failedWithoutTest: boolean
}

export interface ReportedTest {
  suite: string
  name: string
  firstError?: string
}

export interface FailureGroup {
  error: string
  tests: ReportedTest[]
}

export interface RunReport {
  suites: SuiteReport[]
  failures: FailureGroup[]
  flaky: ReportedTest[]
  notices: string[]
}

interface ReportTest {
  name: string
  outcome: TestOutcome
  errors: string[]
}

const NO_MESSAGE = 'No error message'

export const testCount = (suite: SuiteReport): number =>
  suite.passed + suite.failed + suite.flaky + suite.skipped

export const isBroken = (suite: SuiteReport): boolean =>
  suite.failed > 0 ||
  testCount(suite) === 0 ||
  suite.emptyInputs > 0 ||
  suite.unreadableFiles > 0 ||
  suite.failedWithoutTest

export const needsAttention = (report: RunReport): boolean =>
  report.suites.some((suite) => isBroken(suite) || suite.flaky > 0)

export const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

const nameOf = ({ suite, title, params }: Attempt): string => {
  const name = [suite, testLabel({ title, params })].filter(Boolean).join(' › ')
  return oneLine(plainErrorText(name))
}

const settle = (tries: readonly ResultFile[]): ReportTest[] =>
  settleTests(tries.map((file) => file.attempts)).map(({ first, attempts, outcome }) => ({
    name: nameOf(first),
    outcome,
    errors: attempts
      .filter(({ status }) => status === 'fail')
      .map(({ error }) => errorHeadline(error?.message ?? '') ?? NO_MESSAGE),
  }))

const didFailWithoutTest = (
  tries: readonly ResultFile[],
  tests: readonly ReportTest[],
): boolean => {
  const last = tries.at(-1)
  if (!last?.didNotPass || tests.some(({ outcome }) => outcome === 'failed')) return false
  return !countsRetriedFailures(last)
}

const durationOf = (files: readonly ResultFile[]): number => {
  const clocks = files.flatMap((file) => file.clock ?? [])
  const finishedAt = clocks.reduce((end, clock) => Math.max(end, clock.finishedAt), 0)
  const startedAt = clocks.reduce((start, clock) => Math.min(start, clock.startedAt), finishedAt)
  return files
    .filter((file) => file.clock === null)
    .flatMap((file) => file.attempts)
    .reduce((sum, attempt) => sum + attempt.durationMs, finishedAt - startedAt)
}

export const readRunReport = (inputs: readonly SuiteInput[], cwd: string): RunReport => {
  const notices: string[] = []
  const flaky: ReportedTest[] = []
  const failures = new Map<string, ReportedTest[]>()

  const suites = inputs.map(({ name: suite, paths }): SuiteReport => {
    const { read, leftOut, unreadable, emptyInputs } = readSuiteFiles(paths, cwd, notices)
    notices.push(...leftOutNotices(leftOut, cwd))
    const files = [...read.values()]
    const report: SuiteReport = {
      name: suite,
      passed: 0,
      failed: 0,
      flaky: 0,
      skipped: 0,
      durationMs: durationOf(files),
      emptyInputs,
      unreadableFiles: unreadable.size,
      failedWithoutTest: false,
    }
    for (const tries of groupTries(files)) {
      const tests = settle(tries)
      if (didFailWithoutTest(tries, tests)) report.failedWithoutTest = true
      for (const { name, outcome, errors } of tests) {
        report[outcome] += 1
        const firstError = errors.find((error) => error !== NO_MESSAGE)
        if (outcome === 'flaky') flaky.push({ suite, name, ...(firstError ? { firstError } : {}) })
        if (outcome !== 'failed') continue
        const error = errors.at(-1) ?? NO_MESSAGE
        const isNews = firstError !== undefined && !isSameError(firstError, error)
        const group = failures.get(error) ?? []
        group.push({ suite, name, ...(isNews ? { firstError } : {}) })
        failures.set(error, group)
      }
    }
    return report
  })

  return {
    suites,
    failures: [...failures]
      .map(([error, tests]) => ({ error, tests }))
      .sort((a, b) => b.tests.length - a.tests.length),
    flaky,
    notices,
  }
}
