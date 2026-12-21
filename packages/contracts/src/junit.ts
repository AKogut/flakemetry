import { XMLParser } from 'fast-xml-parser'

import type { JsonRecord, TestStatus } from './common'
import {
  type IngestResource,
  type IngestRunBatch,
  isRealDate,
  MAX_DURATION_MS,
  totalDurationMs,
} from './ingestion'
import { CONVENTIONS_VERSION } from './otel'
import { pathInside } from './paths'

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
  names: readonly string[]
  node: XmlNode
  isRoot: boolean
}

const UNTITLED = '(no title)'
const UNKNOWN_FILE = 'unknown'
const NODE_TEST = 'test'
const PHPUNIT_ASSERTION = 'Failed asserting that '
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

const childrenOf = (node: XmlNode, ...tags: string[]): XmlNode[] =>
  tags.flatMap((tag) => asArray(node[tag])).map(objectOf)

const makePathsLocal = (node: XmlNode, folders: readonly string[]): void => {
  for (const name of ['@_file', '@_classname', '@_name']) {
    const text = node[name]
    if (typeof text !== 'string') continue
    for (const folder of folders) {
      const inside = pathInside(folder, text)
      if (inside !== null) node[name] = inside
    }
  }
  for (const child of childrenOf(node, 'testsuites', 'testsuite', 'testcase')) {
    makePathsLocal(child, folders)
  }
}

const suitesIn = (parent: XmlNode, outerNames: readonly string[] = []): Suite[] =>
  childrenOf(parent, 'testsuite').flatMap((node) => {
    const names = [...outerNames, attr(node, 'name') ?? ''].filter(Boolean)
    return [{ names, node, isRoot: false }, ...suitesIn(node, names)]
  })

const collectSuites = (doc: XmlNode): Suite[] => {
  if (doc.testsuites == null) return suitesIn(doc)
  return childrenOf(doc, 'testsuites').flatMap((node) => [
    { names: [], node, isRoot: true },
    ...suitesIn(node),
  ])
}

const isRealTime = (timestamp: string | undefined): timestamp is string =>
  timestamp !== undefined && isRealDate(new Date(timestamp))

const durationOf = (node: XmlNode): number => {
  const durationMs = Math.round(Number(attr(node, 'time') ?? '0') * 1000)
  return durationMs > 0 && durationMs <= MAX_DURATION_MS ? durationMs : 0
}

const timeSpentIn = (node: XmlNode): number =>
  durationOf(node) ||
  childrenOf(node, 'testsuite', 'testcase').reduce((total, child) => total + timeSpentIn(child), 0)

const runDurationOf = (doc: XmlNode, startedAt: string | null): number => {
  const suites = childrenOf(doc, 'testsuite')
  const roots = childrenOf(doc, 'testsuites')
  const total = [...roots, ...suites].reduce((sum, node) => sum + timeSpentIn(node), 0)
  if (startedAt === null || roots.some((root) => durationOf(root) > 0)) return total

  const outermost = [...suites, ...roots.flatMap((root) => childrenOf(root, 'testsuite'))]
  const lastEnd = outermost.reduce((latest, suite) => {
    const timestamp = attr(suite, 'timestamp')
    const end = isRealTime(timestamp) ? Date.parse(timestamp) + timeSpentIn(suite) : Number.NaN
    return Math.max(latest, end)
  }, -Infinity)
  const elapsed = lastEnd - Date.parse(startedAt)
  return elapsed >= 0 ? elapsed : total
}

const firstFilled = (...texts: (string | undefined)[]): string | undefined =>
  texts.find((text) => text?.trim())

const textUnderPhpunitName = (text: string, testcase: XmlNode): string | null => {
  const nameLine = `${attr(testcase, 'class')}::${attr(testcase, 'name')}\n`
  const unixText = text.replaceAll('\r\n', '\n')
  return unixText.startsWith(nameLine) ? unixText.slice(nameLine.length) : null
}

const phpunitMessageIn = (text: string): string => {
  const lines = text.split('\n')
  const assertion = lines.findIndex((line) => line.startsWith(PHPUNIT_ASSERTION))
  return lines
    .slice(0, Math.max(assertion, 0) + 1)
    .join('\n')
    .trimEnd()
}

const errorFrom = (
  node: unknown,
  testcase: XmlNode,
  fallbackMessage: string,
): { type: string | null; message: string; stack: string | null } => {
  const object = objectOf(node)
  const text = textOf(object.stackTrace) || textOf(node)
  const phpunitText = textUnderPhpunitName(text, testcase)
  const message = phpunitText === null ? text.split('\n')[0] : phpunitMessageIn(phpunitText)
  return {
    type: attr(object, 'type') ?? null,
    message: firstFilled(attr(object, 'message'), message) ?? fallbackMessage,
    stack: (phpunitText ?? text) || null,
  }
}

type CaseIdentity = Pick<JunitExecution, 'filePath' | 'suite' | 'title'>

const failedAttempts = (
  identity: CaseIdentity,
  testcase: XmlNode,
  tag: string,
  fallbackMessage: string,
): JunitExecution[] =>
  asArray(testcase[tag]).map((node) => ({
    ...identity,
    durationMs: durationOf(objectOf(node)),
    status: 'fail' as const,
    error: errorFrom(node, testcase, fallbackMessage),
  }))

const pathOf = (classname: string): string =>
  classname.includes('/') ? classname : classname.replace(/\./g, '/')

const isFromOldNode = (testcase: XmlNode, { node }: Suite): boolean =>
  attr(testcase, 'classname') === NODE_TEST &&
  attr(testcase, 'file') === undefined &&
  attr(node, 'disabled') !== undefined

const withQuotes = (text: string): string => text.replaceAll('&quot;', '"')

const identityOf = (testcase: XmlNode, from: Suite): CaseIdentity => {
  const title = (attr(testcase, 'name') ?? 'unknown test') || UNTITLED
  if (isFromOldNode(testcase, from)) {
    const suite = withQuotes(from.names.join('.')) || NODE_TEST
    return { filePath: NODE_TEST, suite, title: withQuotes(title) }
  }

  const suiteName = from.names.join(' > ')
  const classname = attr(testcase, 'classname') ?? suiteName
  const filePath = attr(testcase, 'file') ?? pathOf(classname)
  if (filePath) return { filePath, suite: classname, title }

  const suite = classname || suiteName
  return { filePath: pathOf(suite) || UNKNOWN_FILE, suite, title }
}

const mapCase = (testcase: XmlNode, from: Suite): JunitExecution[] => {
  const identity = identityOf(testcase, from)
  const base = { ...identity, durationMs: durationOf(testcase) }
  const reruns = (): JunitExecution[] => [
    ...failedAttempts(identity, testcase, 'rerunFailure', 'test failed'),
    ...failedAttempts(identity, testcase, 'rerunError', 'test errored'),
  ]

  if (testcase.failure != null) {
    const error = errorFrom(asArray(testcase.failure)[0], testcase, 'test failed')
    return [{ ...base, status: 'fail', error }, ...reruns()]
  }
  if (testcase.error != null) {
    const error = errorFrom(asArray(testcase.error)[0], testcase, 'test errored')
    return [{ ...base, status: 'fail', error }, ...reruns()]
  }
  if (testcase.skipped != null || attr(testcase, 'status') === 'notrun') {
    return [{ ...base, status: 'skip', error: null }]
  }
  return [
    ...failedAttempts(identity, testcase, 'flakyFailure', 'test failed'),
    ...failedAttempts(identity, testcase, 'flakyError', 'test errored'),
    { ...base, status: 'pass', error: null },
  ]
}

interface RetriedTest {
  firstIndex: number
  attempts: number
}

export interface JunitOptions {
  folders?: readonly string[]
}

export const parseJunitXml = (xml: string, { folders = [] }: JunitOptions = {}): JunitRun => {
  const doc = parser.parse(xml.replaceAll(NUL, '')) as XmlNode
  if (folders.length > 0) makePathsLocal(doc, folders)
  const suites = collectSuites(doc)
  const startedAt = suites.map(({ node }) => attr(node, 'timestamp')).find(isRealTime) ?? null
  const executions: JunitExecution[] = []

  for (const suite of suites) {
    const stillFailing = new Map<string, RetriedTest>()
    for (const testcase of childrenOf(suite.node, 'testcase')) {
      let key = ''
      let test: RetriedTest | undefined
      let failed = false
      for (const execution of mapCase(testcase, suite)) {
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
      if (test !== undefined && failed && !suite.isRoot) stillFailing.set(key, test)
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

const timeOr = (time: string | null | undefined, fallback: Date): Date => {
  if (!time) return fallback
  const date = new Date(time)
  return isRealDate(date) || Number.isNaN(date.getTime()) ? date : fallback
}

export const junitToIngestBatch = (run: JunitRun, params: JunitBatchParams): IngestRunBatch => {
  const startedAt = params.startedAt ?? timeOr(run.startedAt, new Date())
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
      startedAt: timeOr(execution.startedAt, startedAt),
      durationMs: execution.durationMs,
      error: execution.error ?? null,
    })),
  }
}
