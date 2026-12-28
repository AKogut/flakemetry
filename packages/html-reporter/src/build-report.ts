import { createHash } from 'node:crypto'

import { type ArtifactRef, type IngestSpan, isKnownCommit, paramsText } from '@flakemetry/contracts'
import {
  checkoutRoots,
  computeErrorSignature,
  errorHeadline,
  plainErrorText,
  type SettledTest,
  settleTests,
  withoutCheckout,
} from '@flakemetry/core'

import type {
  Outcome,
  PastResult,
  PastRun,
  ReportArtifact,
  ReportData,
  ReportError,
  ReportLink,
  ReportSpan,
  ReportTest,
  ReportTry,
} from './data'
import type { RunSource, SourceExecution, SourceTry } from './run-source'

export const MAX_PAST_RUNS = 50

const NO_MESSAGE = 'No error message'
const MAX_NAME_LENGTH = 1_000
const MAX_MESSAGE_LENGTH = 20_000
const MAX_STACK_LENGTH = 20_000
const MAX_HEADLINE_LENGTH = 300
const MAX_SPAN_NAME_LENGTH = 200
const MAX_SUBJECT_LENGTH = 200
const MAX_SPANS = 60_000
const ID_LENGTH = 12

const WORST_FIRST: readonly Outcome[] = ['failed', 'flaky', 'passed', 'skipped']

export type PlaceArtifact = (artifact: ArtifactRef, from: SourceTry) => ReportArtifact

export interface BuildReportOptions {
  title?: string
  history?: readonly (readonly RunSource[])[]
  links?: readonly ReportLink[]
  notices?: readonly string[]
  placeArtifact?: PlaceArtifact
  now?: Date
}

const cut = (text: string, limit: number): string =>
  text.length <= limit ? text : `${text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '')}…`

const cutInPlace = (text: string, limit: number): string =>
  text.length <= limit
    ? text
    : `${cut(text, limit)}\n${text.length - limit} more characters were left out`

const nameText = (text: string): string =>
  cut(plainErrorText(text).replace(/\s+/g, ' ').trim(), MAX_NAME_LENGTH)

const headlineOf = (message: string): string =>
  cut(errorHeadline(message) ?? NO_MESSAGE, MAX_HEADLINE_LENGTH)

const errorOf = ({ error, filePath }: SourceExecution): ReportError => {
  if (!error) return { headline: NO_MESSAGE, message: '' }
  const roots = error.stack ? checkoutRoots(error.stack, filePath) : []
  const plain = (text: string): string => plainErrorText(withoutCheckout(text, roots))
  const message = plain(error.message)
  const stack = error.stack ? plain(error.stack) : ''
  const onlyFrames = stack.startsWith(message) ? stack.slice(message.length) : stack
  const type = error.type ? nameText(error.type) : ''
  return {
    ...(type && type.length <= 80 ? { type } : {}),
    headline: headlineOf(message),
    message: cutInPlace(message.trim(), MAX_MESSAGE_LENGTH),
    ...(onlyFrames.trim()
      ? { stack: cutInPlace(onlyFrames.replace(/^[\r\n]+/, '').trimEnd(), MAX_STACK_LENGTH) }
      : {}),
  }
}

const timeOf = (value: Date | string | null | undefined): number | null => {
  if (value == null) return null
  const time = new Date(value).getTime()
  return Number.isFinite(time) ? time : null
}

const spansOf = (spans: readonly IngestSpan[], startedAt: number): ReportSpan[] => {
  const positions = new Map(spans.map((span, index) => [span.spanId, index]))
  return spans.map((span, index) => {
    const parent = span.parentSpanId == null ? undefined : positions.get(span.parentSpanId)
    return {
      name: cut(nameText(span.name), MAX_SPAN_NAME_LENGTH),
      kind: span.kind,
      startMs: Math.max(0, span.startedAt.getTime() - startedAt),
      durationMs: span.durationMs,
      ...(parent === undefined || parent === index ? {} : { parent }),
      ...(span.status === 'error' ? { failed: true as const } : {}),
      ...(span.error ? { error: headlineOf(span.error.message) } : {}),
    }
  })
}

const countOutcomes = (tests: readonly { outcome: Outcome }[]): ReportData['counts'] => {
  const counts = { passed: 0, failed: 0, flaky: 0, skipped: 0 }
  for (const { outcome } of tests) counts[outcome] += 1
  return counts
}

interface OwnedExecution extends SourceExecution {
  from: SourceTry
}

interface SettledSource {
  source: RunSource
  tests: SettledTest<OwnedExecution>[]
}

const settle = (source: RunSource): SettledSource => ({
  source,
  tests: settleTests(
    source.tries.map((from) => from.executions.map((execution) => ({ ...execution, from }))),
  ),
})

const idOf = ({ key }: SettledTest<OwnedExecution>): string =>
  createHash('sha256').update(key).digest('hex').slice(0, ID_LENGTH)

const failedOutsideTests = ({ source, tests }: SettledSource): boolean =>
  Boolean(source.tries.at(-1)?.didNotPass) && !tests.some(({ outcome }) => outcome === 'failed')

const triesOf = (sources: readonly RunSource[]): SourceTry[] =>
  sources.flatMap(({ tries }) => [...tries])

const clockOf = (tries: readonly SourceTry[]): { startedAt: number; finishedAt: number } | null => {
  let startedAt = Infinity
  let finishedAt = -Infinity
  for (const from of tries) {
    const start = timeOf(from.startedAt)
    if (start === null) continue
    startedAt = Math.min(startedAt, start)
    finishedAt = Math.max(finishedAt, timeOf(from.finishedAt) ?? start)
    for (const execution of from.executions) {
      const began = timeOf(execution.startedAt)
      if (began === null) continue
      startedAt = Math.min(startedAt, began)
      finishedAt = Math.max(finishedAt, began + execution.durationMs)
    }
  }
  return startedAt === Infinity ? null : { startedAt, finishedAt }
}

const sumOfTests = (tries: readonly SourceTry[]): number =>
  tries
    .filter((from) => timeOf(from.startedAt) === null)
    .flatMap((from) => from.executions)
    .reduce((sum, { durationMs }) => sum + durationMs, 0)

const factsOfResource = (
  tries: readonly SourceTry[],
): { commit?: string; branch?: string; prNumber?: number } => {
  const resource = tries.find((from) => from.resource)?.resource
  if (!resource) return {}
  const known = isKnownCommit(resource.commitSha)
  return {
    ...(known ? { commit: resource.commitSha } : {}),
    ...(known || resource.branch !== 'local' ? { branch: nameText(resource.branch) } : {}),
    ...(resource.prNumber ? { prNumber: resource.prNumber } : {}),
  }
}

interface Cause {
  headline: string
  subject: string
}

const LOCATOR = /^\s*Locator:\s*(\S.*)$/m
const EXPECTED = /^\s*Expected[^:\n]*:\s*(\S.*)$/m
const RECEIVED = /^\s*Received[^:\n]*:\s*(\S.*)$/m

const subjectOf = (message: string): string => {
  const locator = LOCATOR.exec(message)?.[1]
  if (locator) return locator.trim()
  const expected = EXPECTED.exec(message)?.[1]
  const received = RECEIVED.exec(message)?.[1]
  return expected && received ? `expected ${expected.trim()}, received ${received.trim()}` : ''
}

const causeOf = (message: string): Cause => ({
  headline: headlineOf(message),
  subject: cut(nameText(subjectOf(plainErrorText(message))), MAX_SUBJECT_LENGTH),
})

const causeKey = ({ headline, subject }: Cause): string =>
  `${computeErrorSignature(headline).normalizedHash} ${subject}`

class Causes {
  readonly names: string[] = []
  private readonly byKey = new Map<string, number>()

  find(cause: Cause): number | undefined {
    return this.byKey.get(causeKey(cause))
  }

  of(cause: Cause): number {
    const known = this.find(cause)
    if (known !== undefined) return known
    this.byKey.set(causeKey(cause), this.names.length)
    const { headline, subject } = cause
    return this.names.push(subject ? `${headline}: ${subject}` : headline) - 1
  }
}

const lastCauseOf = (attempts: readonly SourceExecution[]): Cause | null => {
  const failure = attempts.filter(({ status }) => status === 'fail').at(-1)
  return failure ? causeOf(failure.error?.message ?? '') : null
}

const triedDuration = (attempts: readonly SourceExecution[]): number =>
  attempts.reduce((sum, { durationMs }) => sum + durationMs, 0)

interface PastRunResults {
  facts: PastRun
  results: Map<string, Omit<PastResult, 'run'>>
}

const readPastRun = (sources: readonly RunSource[], causes: Causes): PastRunResults | null => {
  const tries = triesOf(sources)
  const clock = clockOf(tries)
  if (!clock) return null
  const { commit, branch } = factsOfResource(tries)
  const settled = sources.map(settle)
  const results: PastRunResults['results'] = new Map()
  for (const test of settled.flatMap(({ tests }) => tests)) {
    const id = idOf(test)
    const known = results.get(id)
    if (known && WORST_FIRST.indexOf(known.outcome) <= WORST_FIRST.indexOf(test.outcome)) continue
    const cause = lastCauseOf(test.attempts)
    results.set(id, {
      outcome: test.outcome,
      durationMs: triedDuration(test.attempts),
      ...(cause === null ? {} : { error: causes.of(cause) }),
    })
  }
  return {
    facts: {
      startedAt: new Date(clock.startedAt).toISOString(),
      ...(commit ? { commit } : {}),
      ...(branch ? { branch } : {}),
      failed:
        settled.some(failedOutsideTests) ||
        [...results.values()].some(({ outcome }) => outcome === 'failed'),
    },
    results,
  }
}

const isFailedTry = ({ status }: SourceExecution): boolean => status === 'fail'

class SpanBudget {
  private left = MAX_SPANS

  take(count: number): boolean {
    if (count > this.left) return false
    this.left -= count
    return true
  }
}

const reportTry = (
  execution: OwnedExecution,
  runStartedAt: number | null,
  budget: SpanBudget,
  place: PlaceArtifact,
): ReportTry => {
  const startedAt = timeOf(execution.from.startedAt) === null ? null : timeOf(execution.startedAt)
  const spans = execution.spans ?? []
  const keepsSpans = spans.length > 0 && startedAt !== null && budget.take(spans.length)
  const artifacts = (execution.artifacts ?? []).map((artifact) => place(artifact, execution.from))
  return {
    outcome: isFailedTry(execution) ? 'failed' : execution.status === 'skip' ? 'skipped' : 'passed',
    ...(startedAt !== null && runStartedAt !== null
      ? { startMs: Math.max(0, startedAt - runStartedAt) }
      : {}),
    durationMs: execution.durationMs,
    ...(isFailedTry(execution) ? { error: errorOf(execution) } : {}),
    ...(keepsSpans ? { spans: spansOf(spans, startedAt) } : {}),
    ...(spans.length > 0 && !keepsSpans ? { spansLeftOut: spans.length } : {}),
    ...(artifacts.length > 0 ? { artifacts } : {}),
  }
}

const leaveOutArtifact: PlaceArtifact = ({ name, contentType }) => ({
  name: nameText(name),
  contentType: nameText(contentType),
  missing: 'it was not copied',
})

const withOwnIds = (tests: ReportTest[]): ReportTest[] => {
  const seen = new Map<string, number>()
  return tests.map((test) => {
    const copy = (seen.get(test.id) ?? 0) + 1
    seen.set(test.id, copy)
    return copy === 1 ? test : { ...test, id: `${test.id}-${copy}` }
  })
}

export const buildReport = (
  sources: readonly RunSource[],
  options: BuildReportOptions = {},
): ReportData => {
  const { history = [], links = [], notices = [], placeArtifact = leaveOutArtifact } = options
  const tries = triesOf(sources)
  const clock = clockOf(tries)
  const settled = sources.map(settle)
  const causes = new Causes()
  const pastErrors = new Causes()
  const budget = new SpanBudget()

  const past = history
    .flatMap((run) => readPastRun(run, pastErrors) ?? [])
    .sort((a, b) => a.facts.startedAt.localeCompare(b.facts.startedAt))
    .slice(-MAX_PAST_RUNS)

  const isProblem = ({ outcome }: { outcome: Outcome }): boolean =>
    outcome === 'failed' || outcome === 'flaky'
  const everyTest = settled.flatMap(({ source, tests }) =>
    tests.map((test) => ({ source, test, id: idOf(test) })),
  )
  const details = new Map<SettledTest<OwnedExecution>, ReportTry[]>()
  for (const wanted of [true, false]) {
    for (const { test } of everyTest) {
      if (isProblem(test) !== wanted) continue
      details.set(
        test,
        test.attempts.map((attempt) =>
          reportTry(attempt, clock?.startedAt ?? null, budget, placeArtifact),
        ),
      )
    }
  }

  const tests = everyTest.map(({ source, test, id }): ReportTest => {
    const { first, attempts, outcome } = test
    const label = paramsText(first.params)
    const cause = isProblem(test) ? lastCauseOf(attempts) : null
    const results = past.flatMap(({ results }, run): PastResult[] => {
      const result = results.get(id)
      return result ? [{ run, ...result }] : []
    })
    const knownError = cause === null ? undefined : pastErrors.find(cause)
    const sameErrorBefore = results.filter(
      (result) => result.error !== undefined && result.error === knownError,
    ).length
    return {
      id,
      file: nameText(first.filePath.replaceAll('\\', '/')),
      suite: nameText(first.suite),
      title: nameText(first.title),
      ...(label ? { label: nameText(label) } : {}),
      ...(sources.length > 1 && source.name ? { source: nameText(source.name) } : {}),
      outcome,
      durationMs: triedDuration(attempts),
      ...(cause === null ? {} : { cause: causes.of(cause) }),
      tries: details.get(test) ?? [],
      ...(results.length > 0 ? { past: results } : {}),
      ...(sameErrorBefore > 0 ? { sameErrorBefore } : {}),
    }
  })

  const outside = settled.some(failedOutsideTests)
  const counts = countOutcomes(tests)
  return {
    title: nameText(options.title ?? '') || 'Test run',
    generatedAt: (options.now ?? new Date()).toISOString(),
    run: {
      passed: counts.failed === 0 && !outside && tests.length > 0,
      ...(clock ? { startedAt: new Date(clock.startedAt).toISOString() } : {}),
      durationMs: (clock ? clock.finishedAt - clock.startedAt : 0) + sumOfTests(tries),
      ...factsOfResource(tries),
      files: tries.length,
      failedOutsideTests: outside,
    },
    counts,
    links: links.filter(({ url }) => /^https?:\/\//i.test(url) && URL.canParse(url)),
    notices: notices.map(nameText),
    causes: causes.names,
    tests: withOwnIds(tests),
    pastRuns: past.map(({ facts }) => facts),
    pastErrors: pastErrors.names,
  }
}
