import { existsSync, globSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { stripVTControlCharacters } from 'node:util'

import {
  type IngestRunBatch,
  type JunitExecution,
  type JunitRun,
  parseJunitXml,
  parseXcresultTests,
  recordedRunSchema,
  testLabel,
  type XcresultTests,
} from '@flakemetry/contracts'
import { computeErrorSignature, scrubText } from '@flakemetry/core'

export interface SuiteInput {
  name: string
  paths: string[]
}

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

type Outcome = 'passed' | 'failed' | 'flaky' | 'skipped'

type Attempt = Omit<JunitExecution, 'attempt' | 'startedAt'>

interface Results {
  fromReporter: boolean
  attempts: readonly Attempt[]
  didNotPass: boolean
  clock: { startedAt: number; finishedAt: number } | null
}

type ResultFile = Results & { path: string }

interface JsonFile extends XcresultTests {
  executions?: unknown
}

interface SettledTest {
  name: string
  outcome: Outcome
  errors: string[]
}

const NO_MESSAGE = 'No error message'
const RESULT_FILE = /\.(?:json|xml)$/i
const GLOB = /[*?[{(]/
const ROOT_TAG = /<([A-Za-z_][\w.:-]*)(?:\s[^<>]*?)?(\/?)>/
const RESULT_KEYS = /"(?:idempotencyKey|executions|testNodes)"/
const WORKER_FILE = /^(.*-\d+-\d+)(?:-retry(\d+))?(\.[^./\\]*)?$/
const ENCODED_LINE_BREAK = /&#(?:10|13|x0*[ad]);/gi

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

const clean = (text: string): string =>
  scrubText(stripVTControlCharacters(text).replace(ENCODED_LINE_BREAK, '\n'))

const firstLineOf = (message: string): string => {
  const lines = clean(message).split(/[\r\n]+/)
  return lines.map(oneLine).find((line) => line.length > 0) ?? NO_MESSAGE
}

const isSameError = (one: string, other: string): boolean =>
  computeErrorSignature(one).normalizedHash === computeErrorSignature(other).normalizedHash

const nameOf = ({ suite, title, params }: Attempt): string => {
  const name = [suite, testLabel({ title, params })].filter(Boolean).join(' › ')
  return oneLine(clean(name))
}

const withoutClock = (run: JunitRun): Results => ({
  fromReporter: false,
  attempts: run.executions,
  didNotPass: false,
  clock: null,
})

const clockOf = ({ run, executions }: IngestRunBatch): Results['clock'] => {
  const starts = executions.map((execution) => execution.startedAt.getTime())
  const ends = executions.map((execution) => execution.startedAt.getTime() + execution.durationMs)
  return {
    startedAt: Math.min(run.startedAt.getTime(), ...starts),
    finishedAt: Math.max((run.finishedAt ?? run.startedAt).getTime(), ...ends),
  }
}

const parseXml = (text: string): Results | null => {
  const [, root, selfClosing] = ROOT_TAG.exec(text) ?? []
  if (root && root !== 'testsuites' && root !== 'testsuite') return null
  if (!root || (!selfClosing && !text.includes(`</${root}>`))) throw new Error('it is cut off')
  return withoutClock(parseJunitXml(text))
}

const parseJson = (text: string): Results | null => {
  let value: JsonFile | null
  try {
    value = JSON.parse(text) as JsonFile | null
  } catch {
    if (RESULT_KEYS.test(text)) throw new Error('it is not valid JSON, so it may be cut off')
    return null
  }
  if (value === null || typeof value !== 'object') return null
  if (Array.isArray(value.testNodes)) return withoutClock(parseXcresultTests(value))
  if (!Array.isArray(value.executions)) return null

  const batch = recordedRunSchema.safeParse(value)
  if (!batch.success) throw new Error('it does not match the format the reporters write')
  return {
    fromReporter: true,
    attempts: batch.data.executions,
    didNotPass: batch.data.run.status !== 'passed',
    clock: clockOf(batch.data),
  }
}

const readResults = (path: string): Results | null => {
  const text = readFileSync(path, 'utf8').trim()
  if (text.length === 0) throw new Error('it is empty')
  return text.startsWith('<') ? parseXml(text) : parseJson(text)
}

const isFolder = (path: string): boolean =>
  statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false

const filesUnder = (folder: string): string[] =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))

const findFiles = (path: string, cwd: string): { named: boolean; files: string[] } => {
  const target = resolve(cwd, path)
  const exists = existsSync(target)
  if (exists && !isFolder(target)) return { named: true, files: [target] }

  const globbed = !exists && GLOB.test(path) ? globSync(path, { cwd }) : []
  const matches = exists ? [target] : globbed.map((match) => resolve(cwd, match))
  const files = matches
    .flatMap((match) => (isFolder(match) ? filesUnder(match) : [match]))
    .filter((file) => RESULT_FILE.test(file))
  return { named: false, files: [...new Set(files)].sort() }
}

interface SuiteFiles {
  read: Map<string, ResultFile>
  unreadable: Set<string>
  emptyInputs: number
}

const readSuiteFiles = (paths: readonly string[], cwd: string, notices: string[]): SuiteFiles => {
  const suite: SuiteFiles = { read: new Map(), unreadable: new Set(), emptyInputs: 0 }
  for (const path of paths) {
    const { named, files } = findFiles(path, cwd)
    const found: ResultFile[] = []
    for (const file of files) {
      try {
        const results = readResults(file)
        if (results) found.push({ ...results, path: file })
        else if (named) throw new Error('it is not a format this command reads')
      } catch (error) {
        suite.unreadable.add(file)
        const reason = error instanceof Error ? error.message : String(error)
        notices.push(`could not read ${relative(cwd, file)}: ${reason}`)
      }
    }

    const reporterFiles = named ? [] : found.filter((file) => file.fromReporter)
    const kept = reporterFiles.length > 0 ? reporterFiles : found
    for (const file of kept) suite.read.set(file.path, file)

    const leftOut = found.filter((file) => !kept.includes(file))
    if (leftOut.length > 0) {
      const names = leftOut.map((file) => relative(cwd, file.path)).join(', ')
      notices.push(`left out ${names}: ${path} also holds files a Flakemetry reporter wrote`)
    }
    if (found.length === 0 && !files.some((file) => suite.unreadable.has(file))) {
      suite.emptyInputs += 1
      notices.push(`no results in ${path}`)
    }
  }
  return suite
}

const workerOf = (file: ResultFile): RegExpExecArray | null =>
  file.fromReporter ? WORKER_FILE.exec(file.path) : null

const groupTries = (files: readonly ResultFile[]): ResultFile[][] => {
  const groups = new Map<string, { retry: number; file: ResultFile }[]>()
  for (const file of files) {
    const worker = workerOf(file)
    const key = worker ? `${worker[1]}${worker[3] ?? ''}` : file.path
    const tries = groups.get(key) ?? []
    tries.push({ retry: Number(worker?.[2] ?? 0), file })
    groups.set(key, tries)
  }
  return [...groups.values()].map((tries) =>
    tries.sort((a, b) => a.retry - b.retry).map(({ file }) => file),
  )
}

const outcomeOf = (attempts: readonly Attempt[]): Outcome => {
  const ran = attempts.filter(({ status }) => status !== 'skip')
  const last = ran.at(-1)
  if (!last) return 'skipped'
  if (last.status === 'fail') return 'failed'
  return ran.some(({ status }) => status !== 'pass') ? 'flaky' : 'passed'
}

const settleTests = (tries: readonly ResultFile[]): SettledTest[] => {
  const tests = new Map<string, { first: Attempt; attempts: Attempt[]; lastTry: number }>()
  tries.forEach((file, index) => {
    const keys: string[] = []
    const repeats = new Map<string, number>()
    for (const attempt of file.attempts) {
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

  const settled = [...tests.values()].map((test) => ({
    ...test,
    outcome: outcomeOf(test.attempts),
  }))
  const lastTryFailed = settled.some(
    ({ outcome, lastTry }) => outcome === 'failed' && lastTry === tries.length - 1,
  )
  return settled.map(({ first, attempts, outcome }) => ({
    name: nameOf(first),
    outcome: outcome === 'failed' && !lastTryFailed ? 'flaky' : outcome,
    errors: attempts
      .filter(({ status }) => status === 'fail')
      .map(({ error }) => firstLineOf(error?.message ?? '')),
  }))
}

const didFailWithoutTest = (
  tries: readonly ResultFile[],
  tests: readonly SettledTest[],
): boolean => {
  const last = tries.at(-1)
  if (!last?.didNotPass || tests.some(({ outcome }) => outcome === 'failed')) return false
  const countsRetriedFailures = workerOf(last) !== null
  return !(countsRetriedFailures && last.attempts.some(({ status }) => status === 'fail'))
}

const durationOf = (files: readonly ResultFile[]): number => {
  const clocks = files.flatMap((file) => file.clock ?? [])
  const finishedAt = Math.max(0, ...clocks.map((clock) => clock.finishedAt))
  const startedAt = Math.min(finishedAt, ...clocks.map((clock) => clock.startedAt))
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
    const { read, unreadable, emptyInputs } = readSuiteFiles(paths, cwd, notices)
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
      const tests = settleTests(tries)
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
