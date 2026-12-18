import { XMLParser } from 'fast-xml-parser'

import type { JsonRecord, TestStatus } from './common'
import {
  type IngestResource,
  type IngestRunBatch,
  isStorableDate,
  MAX_DURATION_MS,
  totalDurationMs,
} from './ingestion'
import { CONVENTIONS_VERSION } from './otel'

export interface JunitExecution {
  filePath: string
  suite: string
  title: string
  params?: JsonRecord | null
  status: TestStatus
  attempt?: number
  retryOfIndex?: number | null
  startedAt?: string | null
  durationMs: number
  error?: { type?: string | null; message: string; stack?: string | null } | null
}

export interface JunitRun {
  startedAt: string | null
  durationMs?: number | null
  executions: JunitExecution[]
}

interface XmlNode {
  [key: string]: unknown
}

interface Suite {
  name: string
  node: XmlNode
}

const UNTITLED = '(no title)'
const UNKNOWN_FILE = 'unknown'
const NUL = '\u0000'

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  htmlEntities: true,
})

const asArray = <T>(value: T | T[] | undefined): T[] =>
  value == null ? [] : Array.isArray(value) ? value : [value]

const attr = (node: XmlNode, name: string): string | undefined => {
  const value = node[`@_${name}`]
  return value == null ? undefined : String(value)
}

const textOf = (value: unknown): string => {
  if (value == null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object') {
    const node = value as XmlNode
    return node['#text'] == null ? '' : String(node['#text'])
  }
  return String(value)
}

const objectOf = (node: unknown): XmlNode =>
  (typeof node === 'object' && node !== null ? node : {}) as XmlNode

const suitesIn = (parent: XmlNode, outerNames: readonly string[] = []): Suite[] =>
  asArray(parent.testsuite).flatMap((child) => {
    const node = objectOf(child)
    const names = [...outerNames, attr(node, 'name') ?? ''].filter(Boolean)
    return [{ name: names.join(' > '), node }, ...suitesIn(node, names)]
  })

const collectSuites = (doc: XmlNode): Suite[] => {
  if (doc.testsuites == null) return suitesIn(doc)
  return asArray(doc.testsuites)
    .map(objectOf)
    .flatMap((root) => [{ name: '', node: root }, ...suitesIn(root)])
}

const isReadableTime = (timestamp: string | undefined): timestamp is string =>
  timestamp !== undefined && isStorableDate(new Date(timestamp))

const durationOf = (node: XmlNode): number => {
  const durationMs = Math.round(Number(attr(node, 'time') ?? '0') * 1000)
  return durationMs > 0 && durationMs <= MAX_DURATION_MS ? durationMs : 0
}

const timeSpentIn = (node: XmlNode): number =>
  durationOf(node) ||
  [...asArray(node.testsuite), ...asArray(node.testcase)]
    .map(objectOf)
    .reduce((total, child) => total + timeSpentIn(child), 0)

const runDurationOf = (doc: XmlNode, startedAt: string | null): number => {
  const suites = asArray(doc.testsuite).map(objectOf)
  const roots = asArray(doc.testsuites).map(objectOf)
  const total = [...roots, ...suites].reduce((sum, node) => sum + timeSpentIn(node), 0)
  if (startedAt === null || roots.some((root) => durationOf(root) > 0)) return total

  const outermost = [...suites, ...roots.flatMap((root) => asArray(root.testsuite).map(objectOf))]
  const lastEnd = outermost.reduce((latest, suite) => {
    const timestamp = attr(suite, 'timestamp')
    const end = isReadableTime(timestamp) ? Date.parse(timestamp) + timeSpentIn(suite) : Number.NaN
    return Math.max(latest, end)
  }, -Infinity)
  const elapsed = lastEnd - Date.parse(startedAt)
  return elapsed >= 0 ? elapsed : total
}

const firstFilled = (...texts: (string | undefined)[]): string | undefined =>
  texts.find((text) => text?.trim())

const errorFrom = (
  node: unknown,
  fallbackMessage: string,
): { type: string | null; message: string; stack: string | null } => {
  const object = objectOf(node)
  const text = textOf(object.stackTrace) || textOf(node)
  return {
    type: attr(object, 'type') ?? null,
    message: firstFilled(attr(object, 'message'), text.split('\n')[0]) ?? fallbackMessage,
    stack: text || null,
  }
}

type CaseIdentity = Pick<JunitExecution, 'filePath' | 'suite' | 'title'>

const failedAttempts = (
  identity: CaseIdentity,
  nodes: unknown,
  fallbackMessage: string,
): JunitExecution[] =>
  asArray(nodes).map((node) => ({
    ...identity,
    durationMs: durationOf(objectOf(node)),
    status: 'fail' as const,
    error: errorFrom(node, fallbackMessage),
  }))

const pathOf = (classname: string): string =>
  classname.includes('/') ? classname : classname.replace(/\./g, '/')

const identityOf = (testcase: XmlNode, suiteName: string): CaseIdentity => {
  const title = (attr(testcase, 'name') ?? 'unknown test') || UNTITLED
  const classname = attr(testcase, 'classname') ?? suiteName
  const filePath = attr(testcase, 'file') ?? pathOf(classname)
  if (filePath) return { filePath, suite: classname, title }

  const suite = classname || suiteName
  return { filePath: pathOf(suite) || UNKNOWN_FILE, suite, title }
}

const mapCase = (testcase: XmlNode, suiteName: string): JunitExecution[] => {
  const identity = identityOf(testcase, suiteName)
  const base = { ...identity, durationMs: durationOf(testcase) }
  const reruns = (): JunitExecution[] => [
    ...failedAttempts(identity, testcase.rerunFailure, 'test failed'),
    ...failedAttempts(identity, testcase.rerunError, 'test errored'),
  ]

  if (testcase.failure != null) {
    const error = errorFrom(asArray(testcase.failure)[0], 'test failed')
    return [{ ...base, status: 'fail', error }, ...reruns()]
  }
  if (testcase.error != null) {
    const error = errorFrom(asArray(testcase.error)[0], 'test errored')
    return [{ ...base, status: 'fail', error }, ...reruns()]
  }
  if (testcase.skipped != null || attr(testcase, 'status') === 'notrun') {
    return [{ ...base, status: 'skip', error: null }]
  }
  return [
    ...failedAttempts(identity, testcase.flakyFailure, 'test failed'),
    ...failedAttempts(identity, testcase.flakyError, 'test errored'),
    { ...base, status: 'pass', error: null },
  ]
}

interface RetriedTest {
  firstIndex: number
  attempts: number
}

export const parseJunitXml = (xml: string): JunitRun => {
  const doc = parser.parse(xml.replaceAll(NUL, '')) as XmlNode
  const suites = collectSuites(doc)
  const startedAt = suites.map(({ node }) => attr(node, 'timestamp')).find(isReadableTime) ?? null
  const executions: JunitExecution[] = []

  for (const { name: suiteName, node: suite } of suites) {
    const stillFailing = new Map<string, RetriedTest>()
    for (const testcase of asArray(suite.testcase).map(objectOf)) {
      let key = ''
      let test: RetriedTest | undefined
      let failed = false
      for (const execution of mapCase(testcase, suiteName)) {
        if (test === undefined) {
          key = [execution.filePath, execution.suite, execution.title].join('\u0000')
          test = stillFailing.get(key)
        }
        failed = execution.status === 'fail'
        if (test === undefined) {
          test = { firstIndex: executions.length, attempts: 1 }
          executions.push(execution)
          continue
        }
        test.attempts += 1
        executions.push({
          ...execution,
          status: execution.status === 'pass' ? 'flaky' : execution.status,
          attempt: test.attempts,
          retryOfIndex: test.firstIndex,
        })
      }
      if (test !== undefined && failed) stillFailing.set(key, test)
      else stillFailing.delete(key)
    }
  }

  return { startedAt, durationMs: runDurationOf(doc, startedAt), executions }
}

export const runEndOf = ({ durationMs, executions }: JunitRun, startedAt: Date): Date => {
  const isKnown = durationMs != null && durationMs <= MAX_DURATION_MS
  return new Date(startedAt.getTime() + (isKnown ? durationMs : totalDurationMs(executions)))
}

export const runHasFailure = (executions: readonly JunitExecution[]): boolean => {
  const lastStatusByTest = new Map<number, TestStatus>()
  executions.forEach((execution, index) => {
    lastStatusByTest.set(execution.retryOfIndex ?? index, execution.status)
  })
  return [...lastStatusByTest.values()].includes('fail')
}

export interface JunitBatchParams {
  idempotencyKey: string
  resource: IngestResource
  startedAt?: Date
  finishedAt?: Date
  variant?: string | null
}

export const junitToIngestBatch = (run: JunitRun, params: JunitBatchParams): IngestRunBatch => {
  const startedAt = params.startedAt ?? (run.startedAt ? new Date(run.startedAt) : new Date())
  const failed = runHasFailure(run.executions)

  return {
    contractVersion: CONVENTIONS_VERSION,
    idempotencyKey: params.idempotencyKey,
    resource: params.resource,
    run: {
      status: failed ? 'failed' : 'passed',
      startedAt,
      finishedAt: params.finishedAt ?? runEndOf(run, startedAt),
    },
    executions: run.executions.map((execution) => ({
      filePath: execution.filePath,
      suite: execution.suite,
      title: execution.title,
      ...(execution.params || params.variant
        ? {
            params: {
              ...execution.params,
              ...(params.variant ? { variant: params.variant } : {}),
            },
          }
        : {}),
      status: execution.status,
      attempt: execution.attempt ?? 1,
      retryOfIndex: execution.retryOfIndex ?? undefined,
      startedAt: execution.startedAt ? new Date(execution.startedAt) : startedAt,
      durationMs: execution.durationMs,
      error: execution.error ?? null,
    })),
  }
}
