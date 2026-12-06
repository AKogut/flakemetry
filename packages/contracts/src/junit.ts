import { XMLParser } from 'fast-xml-parser'

import type { JsonRecord, TestStatus } from './common'
import type { IngestResource, IngestRunBatch } from './ingestion'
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
  executions: JunitExecution[]
}

interface XmlNode {
  [key: string]: unknown
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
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

const collectSuites = (doc: XmlNode): XmlNode[] => {
  const root = doc.testsuites as XmlNode | undefined
  if (root) return asArray(root.testsuite as XmlNode | XmlNode[] | undefined)
  return asArray(doc.testsuite as XmlNode | XmlNode[] | undefined)
}

const objectOf = (node: unknown): XmlNode =>
  (typeof node === 'object' && node !== null ? node : {}) as XmlNode

const durationOf = (node: XmlNode): number => {
  const time = Number(attr(node, 'time') ?? '0')
  return Number.isFinite(time) ? Math.max(0, Math.round(time * 1000)) : 0
}

const errorFrom = (
  node: unknown,
  fallbackMessage: string,
): { type: string | null; message: string; stack: string | null } => {
  const object = objectOf(node)
  const text = textOf(object.stackTrace) || textOf(node)
  return {
    type: attr(object, 'type') ?? null,
    message: attr(object, 'message') ?? (text.split('\n')[0] || fallbackMessage),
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

const mapCase = (testcase: XmlNode, suiteName: string): JunitExecution[] => {
  const name = attr(testcase, 'name') ?? 'unknown test'
  const classname = attr(testcase, 'classname') ?? suiteName
  const file =
    attr(testcase, 'file') ?? (classname.includes('/') ? classname : classname.replace(/\./g, '/'))

  const identity = { filePath: file, suite: classname, title: name }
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
  const doc = parser.parse(xml) as XmlNode
  const suites = collectSuites(doc)
  const executions: JunitExecution[] = []
  let startedAt: string | null = null

  for (const suite of suites) {
    const stillFailing = new Map<string, RetriedTest>()
    if (startedAt == null) {
      const timestamp = attr(suite, 'timestamp')
      if (timestamp) startedAt = timestamp
    }
    const suiteName = attr(suite, 'name') ?? ''
    for (const testcase of asArray(suite.testcase as XmlNode | XmlNode[] | undefined)) {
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

  return { startedAt, executions }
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
      finishedAt: params.finishedAt ?? startedAt,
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
