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
import { hasSameNames, type PlainNames, plainNames } from './plain-names'
import type { RunSource, SourceExecution, SourceTry } from './run-source'

export const MAX_PAST_RUNS = 50

const NO_MESSAGE = 'No error message'
const MAX_NAME_LENGTH = 1_000
const MAX_CAUSE_TEXT = 2_000
const MAX_MESSAGE_LENGTH = 20_000
const MAX_STACK_LENGTH = 20_000
const MAX_HEADLINE_LENGTH = 300
const MAX_SPAN_NAME_LENGTH = 200
const MAX_SUBJECT_LENGTH = 200
const MAX_SPANS = 60_000
const ID_LENGTH = 12

export type PlaceArtifact = (artifact: ArtifactRef, from: SourceTry) => ReportArtifact

export interface BuildReportOptions {
  title?: string
  history?: readonly (readonly RunSource[])[]
  links?: readonly ReportLink[]
  notices?: readonly string[]
  missingInputs?: number
  placeArtifact?: PlaceArtifact
  now?: Date
}

const cut = (text: string, limit: number): string =>
  text.length <= limit ? text : `${text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '')}…`

const cutInPlace = (text: string, limit: number): string =>
  text.length <= limit
    ? text
    : `${cut(text, limit)}\n${text.length - limit} more characters were left out`

const inOneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

const nameText = (text: string): string => cut(inOneLine(plainErrorText(text)), MAX_NAME_LENGTH)

const headlineOf = (message: string): string =>
  cut(errorHeadline(message) ?? NO_MESSAGE, MAX_HEADLINE_LENGTH)

const FIRST_FRAME = /^[^\S\r\n]*at\s/m

const messageAndFrames = (message: string, stack: string): [string, string] => {
  if (stack.startsWith(message)) return [message, stack.slice(message.length)]
  const frames = stack.search(FIRST_FRAME)
  const inStack = frames === -1 ? stack : stack.slice(0, frames)
  const [short, full] = [inOneLine(message), inOneLine(inStack)]
  const isInStack = full === short || (frames !== -1 && full.startsWith(short))
  return isInStack ? [inStack, stack.slice(inStack.length)] : [message, stack]
}

const errorOf = ({ error, filePath }: SourceExecution): ReportError => {
  if (!error) return { headline: NO_MESSAGE, message: '' }
  const roots = error.stack ? checkoutRoots(error.stack, filePath) : []
  const plain = (text: string): string => plainErrorText(withoutCheckout(text, roots))
  const [message, onlyFrames] = messageAndFrames(
    plain(error.message),
    error.stack ? plain(error.stack) : '',
  )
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
  hidesText: boolean
}

interface SettledSource {
  source: RunSource
  tests: SettledTest<OwnedExecution>[]
}

const settle = (source: RunSource, plain: PlainNames): SettledSource => ({
  source,
  tests: settleTests(
    source.tries.map((from) =>
      from.executions.map((execution) => {
        const shown = plain(execution)
        const filePath = shown.filePath.replaceAll('\\', '/')
        return { ...shown, filePath, from, hidesText: !hasSameNames(shown, execution) }
      }),
    ),
  ),
})

const idOf = ({ key }: SettledTest<OwnedExecution>): string =>
  createHash('sha256').update(key).digest('hex').slice(0, ID_LENGTH)

const nameOf = ({ key }: SettledTest<OwnedExecution>): string => key.replace(/ \d+$/, '')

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

const isFailedTry = ({ status }: SourceExecution): boolean => status === 'fail'

interface Cause {
  text: string
  key: string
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

export const causeText = (message: string): string =>
  plainErrorText(message).trim().slice(0, MAX_CAUSE_TEXT) || NO_MESSAGE

const causeOf = (message: string): Cause => {
  const text = causeText(message)
  const headline = headlineOf(text)
  const subject = cut(nameText(subjectOf(text)), MAX_SUBJECT_LENGTH)
  return {
    text: subject ? `${headline}: ${subject}` : headline,
    key: `${computeErrorSignature(headline).normalizedHash} ${subject}`,
  }
}

class NumberedTexts {
  readonly texts: string[] = []
  private readonly byKey = new Map<string, number>()

  of(text: string, key = text): number {
    const known = this.byKey.get(key)
    if (known !== undefined) return known
    this.byKey.set(key, this.texts.length)
    return this.texts.push(text) - 1
  }
}

const causesOf = (attempts: readonly SourceExecution[]): Cause[] =>
  attempts.filter(isFailedTry).map(({ error }) => causeOf(error?.message ?? ''))

const triedDuration = (attempts: readonly SourceExecution[]): number =>
  attempts.reduce((sum, { durationMs }) => sum + durationMs, 0)

interface PastTest {
  source?: string
  result: Omit<PastResult, 'run' | 'error'>
  errors: readonly Cause[]
}

const mayBeOf = (source: string | undefined, other: string | undefined): boolean =>
  source === undefined || other === undefined || source === other

class SourceCounts {
  private readonly byKey = new Map<string, Map<string | undefined, number>>()

  add(key: string, source: string | undefined): void {
    const counts = this.byKey.get(key) ?? new Map<string | undefined, number>()
    counts.set(source, (counts.get(source) ?? 0) + 1)
    this.byKey.set(key, counts)
  }

  has(key: string): boolean {
    return this.byKey.has(key)
  }

  of(key: string, source?: string): number {
    let sum = 0
    for (const [other, count] of this.byKey.get(key) ?? []) {
      if (mayBeOf(source, other)) sum += count
    }
    return sum
  }
}

const mayBeOf = (source: string | undefined, other: string | undefined): boolean =>
  source === undefined || other === undefined || source === other

class SourceCounts {
  private readonly byKey = new Map<string, Map<string | undefined, number>>()

  add(key: string, source: string | undefined): void {
    const counts = this.byKey.get(key) ?? new Map<string | undefined, number>()
    counts.set(source, (counts.get(source) ?? 0) + 1)
    this.byKey.set(key, counts)
  }

  has(key: string): boolean {
    return this.byKey.has(key)
  }

  of(key: string, source?: string): number {
    let sum = 0
    for (const [other, count] of this.byKey.get(key) ?? []) {
      if (mayBeOf(source, other)) sum += count
    }
    return sum
  }
}

interface PastRunResults {
  facts: PastRun
  results: Map<string, PastTest[]>
  sameNames: SourceCounts
}

const readPastRun = (
  sources: readonly RunSource[],
  plain: PlainNames,
  hiddenNames: SourceCounts,
): PastRunResults | null => {
  const tries = triesOf(sources)
  const clock = clockOf(tries)
  if (!clock) return null
  const { commit, branch } = factsOfResource(tries)
  const settled = sources.map((source) => settle(source, plain))
  const results: PastRunResults['results'] = new Map()
  const sameNames = new SourceCounts()
  for (const { source, tests } of settled) {
    for (const test of tests) {
      const name = nameOf(test)
      if (hiddenNames.has(name)) sameNames.add(name, source.name)
      const past: PastTest = {
        ...(source.name === undefined ? {} : { source: source.name }),
        result: { outcome: test.outcome, durationMs: triedDuration(test.attempts) },
        errors: causesOf(test.attempts),
      }
      const id = idOf(test)
      const known = results.get(id)
      if (known) known.push(past)
      else results.set(id, [past])
    }
  }
  return {
    facts: {
      startedAt: new Date(clock.startedAt).toISOString(),
      ...(commit ? { commit } : {}),
      ...(branch ? { branch } : {}),
      failed: settled.some(
        (each) =>
          failedOutsideTests(each) || each.tests.some(({ outcome }) => outcome === 'failed'),
      ),
    },
    results,
    sameNames,
  }
}

const pastTestOf = (
  results: readonly PastTest[],
  source: string | undefined,
  timesNow: (source?: string) => number,
): PastTest | 'unclear' | undefined => {
  const own = results.filter((past) => mayBeOf(source, past.source))
  if (own.length === 0) return undefined
  const [only] = own
  return own.length === 1 && timesNow(only!.source && source) === 1 ? only : 'unclear'
}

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
  const { history = [], links = [], notices = [], missingInputs = 0 } = options
  const { placeArtifact = leaveOutArtifact } = options
  const tries = triesOf(sources)
  const clock = clockOf(tries)
  const plain = plainNames()
  const settled = sources.map((source) => settle(source, plain))
  const causes = new NumberedTexts()
  const pastErrors = new NumberedTexts()
  const budget = new SpanBudget()

  const isProblem = ({ outcome }: { outcome: Outcome }): boolean =>
    outcome === 'failed' || outcome === 'flaky'
  const everyTest = settled.flatMap(({ source, tests }) =>
    tests.map((test) => ({ source, test, id: idOf(test) })),
  )
  const sameTests = new SourceCounts()
  const hiddenNames = new SourceCounts()
  for (const { source, test, id } of everyTest) {
    sameTests.add(id, source.name)
    if (test.first.hidesText) hiddenNames.add(nameOf(test), source.name)
  }

  const past = history
    .flatMap((run) => readPastRun(run, plain, hiddenNames) ?? [])
    .sort((a, b) => a.facts.startedAt.localeCompare(b.facts.startedAt))
    .slice(-MAX_PAST_RUNS)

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
    const cause = isProblem(test) ? causesOf(attempts).at(-1) : undefined
    const group = cause && causes.of(cause.text, cause.key)
    const ownError = group !== undefined && causes.texts[group] !== cause?.text
    const results: PastResult[] = []
    const unclearRuns: number[] = []
    const sameNameRuns: number[] = []
    const name = nameOf(test)
    const sameNamesNow = test.first.hidesText ? hiddenNames.of(name, source.name) : 0
    let sameErrorBefore = 0
    let similarErrorBefore = 0
    past.forEach(({ results: runResults, sameNames }, run) => {
      const found = pastTestOf(runResults.get(id) ?? [], source.name, (name) =>
        sameTests.of(id, name),
      )
      const sameNamesThen = sameNamesNow > 0 ? sameNames.of(name, source.name) : 0
      if (found === 'unclear') unclearRuns.push(run)
      else if (sameNamesThen * sameNamesNow > 1) sameNameRuns.push(run)
      else if (found) {
        const last = found.errors.at(-1)
        const error = last && pastErrors.of(last.text)
        results.push({ run, ...found.result, ...(error === undefined ? {} : { error }) })
        if (found.errors.some(({ text }) => text === cause?.text)) sameErrorBefore += 1
        else if (found.errors.some(({ key }) => key === cause?.key)) similarErrorBefore += 1
      }
    })
    const recordsTries = attempts.length > 1 || (first.from.recordsTries && first.attempt === 1)
    return {
      id,
      file: nameText(first.filePath),
      suite: nameText(first.suite),
      title: nameText(first.title),
      ...(label ? { label: nameText(label) } : {}),
      ...(sources.length > 1 && source.name ? { source: nameText(source.name) } : {}),
      outcome,
      durationMs: triedDuration(attempts),
      ...(recordsTries ? {} : { otherTriesUnknown: true as const }),
      ...(group === undefined ? {} : { cause: group }),
      ...(cause && ownError ? { error: cause.text } : {}),
      tries: details.get(test) ?? [],
      ...(results.length > 0 ? { past: results } : {}),
      ...(unclearRuns.length > 0 ? { unclearRuns } : {}),
      ...(sameNameRuns.length > 0 ? { sameNameRuns } : {}),
      ...(sameErrorBefore > 0 ? { sameErrorBefore } : {}),
      ...(similarErrorBefore > 0 ? { similarErrorBefore } : {}),
    }
  })

  const outside = settled.some(failedOutsideTests)
  const counts = countOutcomes(tests)
  return {
    title: nameText(options.title ?? '') || 'Test run',
    generatedAt: (options.now ?? new Date()).toISOString(),
    run: {
      passed: counts.failed === 0 && !outside && missingInputs === 0 && tests.length > 0,
      ...(clock ? { startedAt: new Date(clock.startedAt).toISOString() } : {}),
      durationMs: (clock ? clock.finishedAt - clock.startedAt : 0) + sumOfTests(tries),
      ...factsOfResource(tries),
      files: tries.length,
      failedOutsideTests: outside,
      missingInputs,
    },
    counts,
    links: links.filter(({ url }) => /^https?:\/\//i.test(url) && URL.canParse(url)),
    notices: notices.map(nameText),
    causes: causes.texts,
    tests: withOwnIds(tests),
    pastRuns: past.map(({ facts }) => facts),
    pastErrors: pastErrors.texts,
  }
}
