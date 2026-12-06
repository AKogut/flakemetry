import { sep } from 'node:path'

import { type JsonRecord, MAX_SPANS_PER_EXECUTION, type TestStatus } from '@flakemetry/contracts'
import type { RecordedStep, RecordedTest } from '@flakemetry/sdk'

import {
  commandStatus,
  errorOf,
  neverRan,
  relativize,
  summarizeError,
  toFilePath,
  type WdioError,
} from './mapping'

export interface WdioSuite {
  uid: string
  title: string
  file?: string
  parentUid?: string | null
}

export interface WdioTest {
  uid: string
  title: string
  start?: Date | number
  duration?: number
  error?: WdioError
  errors?: WdioError[]
  file?: string
  parentUid?: string | null
  contextId?: string
}

export interface WdioHook {
  uid: string
  title: string
  start?: Date | number
  duration?: number
  state?: string
  error?: WdioError
  errors?: WdioError[]
  file?: string
  parentUid?: string | null
  hookSuiteUid?: string
  contextId?: string
  retried?: boolean
  failedTestUid?: string
}

export interface WdioCommand {
  command?: string
  method?: string
  endpoint?: string
  result?: unknown
  contextId?: string
}

export interface WdioAssertion {
  matcherName?: string
  result?: unknown
  contextId?: string
}

export interface FinishOptions {
  rootDir: string
  variant?: string
}

interface OpenCommand {
  key: string
  step: RecordedStep
  started: number
}

interface Owner {
  uid: string
  contextId?: string
  title: string
  suite: string[]
  suiteUids: string[]
  file: string | undefined
  startedAt: Date
  steps: RecordedStep[]
  spans: number
  commands: OpenCommand[]
  assertions: { step: RecordedStep; started: number }[]
}

interface Attempt extends Owner {
  type: 'test'
  key: string
  attempt: number
  retryOf: number | null
  outcome?: 'pass' | 'fail' | 'skip'
  error?: WdioError
  stats: WdioTest
}

interface Hook extends Owner {
  type: 'hook'
  stats: WdioHook
}

interface Collected {
  file: string | undefined
  test: Omit<RecordedTest, 'filePath'>
}

const SUITE_SEPARATOR = ' > '
const NODE_MODULES = `${sep}node_modules${sep}`

const usableFile = (raw: string | undefined): string | undefined => {
  const file = toFilePath(raw)
  return file && !file.includes(NODE_MODULES) && !file.includes('/node_modules/') ? file : undefined
}

export class WdioCollector {
  private readonly suites = new Map<string, WdioSuite>()
  private readonly stack: string[] = []
  private readonly owners: (Attempt | Hook)[] = []
  private readonly retrying = new Map<string, { attempt: number; firstIndex: number }>()
  private readonly collected: Collected[] = []
  private fallbackFile: string | undefined

  constructor(private readonly now: () => number = Date.now) {}

  get size(): number {
    return this.collected.length
  }

  setSpecs(specs: readonly string[] | undefined): void {
    this.fallbackFile = usableFile(specs?.[0])
  }

  suiteStart(suite: WdioSuite): void {
    this.suites.set(suite.uid, suite)
    this.stack.push(suite.uid)
  }

  suiteEnd(suite: WdioSuite): void {
    for (const owner of [...this.owners]) {
      if (owner.type === 'test' && owner.suiteUids.includes(suite.uid)) this.finalize(owner)
    }
    const index = this.stack.lastIndexOf(suite.uid)
    if (index !== -1) this.stack.splice(index, 1)
  }

  hookStart(hook: WdioHook): void {
    this.owners.push({ type: 'hook', stats: hook, ...this.ownerBase(hook, hook.start) })
  }

  hookEnd(hook: WdioHook): void {
    const owner = this.findOwner('hook', hook.uid)
    if (!owner) return
    this.remove(owner)
    this.closeOpen(owner)
    const durationMs = this.durationOf(hook.duration, owner.startedAt)
    const error = errorOf(hook.errors, hook.error)
    const failed = Boolean(error) || hook.state === 'failed'

    if (failed) {
      if (hook.retried || hook.failedTestUid) return
      this.collected.push({
        file: owner.file,
        test: {
          suite: owner.suite.join(SUITE_SEPARATOR),
          title: owner.title || 'hook',
          status: 'fail',
          attempt: 1,
          retryOfIndex: null,
          startedAt: owner.startedAt,
          durationMs,
          error: summarizeError(error, 'hook failed'),
          steps: owner.steps.length > 0 ? owner.steps : null,
        },
      })
      return
    }

    const attempt = this.latestOwner(hook.contextId, 'test')
    if (!attempt) return
    this.addStep(attempt, attempt.steps, {
      name: owner.title || 'hook',
      kind: 'step',
      startedAt: owner.startedAt,
      durationMs,
      status: 'ok',
      ...(owner.steps.length > 0 ? { children: owner.steps } : {}),
    })
    attempt.spans += owner.spans
  }

  testStart(test: WdioTest): void {
    if (this.findOwner('test', test.uid)) return
    this.open(test)
  }

  testPass(test: WdioTest): void {
    this.attemptFor(test).outcome = 'pass'
  }

  testFail(test: WdioTest): void {
    const attempt = this.attemptFor(test)
    const error = errorOf(test.errors, test.error)
    attempt.outcome = neverRan(error) ? 'skip' : 'fail'
    attempt.error = attempt.outcome === 'fail' ? error : undefined
  }

  testRetry(test: WdioTest): void {
    const attempt = this.attemptFor(test)
    attempt.outcome = 'fail'
    attempt.error = errorOf(test.errors, test.error)
    const index = this.finalize(attempt)
    this.retrying.set(attempt.key, {
      attempt: attempt.attempt,
      firstIndex: attempt.retryOf ?? index,
    })
  }

  testSkip(test: WdioTest): void {
    this.attemptFor(test).outcome = 'skip'
  }

  testEnd(test: WdioTest): void {
    const attempt = this.findOwner('test', test.uid)
    if (attempt) this.finalize(attempt)
  }

  beforeCommand(command: WdioCommand): void {
    const owner = this.latestOwner(command.contextId)
    if (!owner) return
    const parent = owner.assertions.at(-1)?.step
    const started = this.now()
    const attributes: JsonRecord = {}
    if (command.command) attributes['wdio.command'] = command.command
    if (command.method) attributes['http.request.method'] = command.method
    if (command.endpoint) attributes['url.path'] = command.endpoint
    const step: RecordedStep = {
      name: command.command || 'command',
      kind: 'browser',
      startedAt: new Date(started),
      durationMs: 0,
      status: 'unset',
      attributes,
    }
    if (!this.addStep(owner, parent ? (parent.children ??= []) : owner.steps, step)) return
    owner.commands.push({ key: this.commandKey(command), step, started })
  }

  afterCommand(command: WdioCommand): void {
    const owner = this.latestOwner(command.contextId)
    if (!owner) return
    const key = this.commandKey(command)
    const index = owner.commands.findIndex((open) => open.key === key)
    if (index === -1) return
    const [open] = owner.commands.splice(index, 1)
    if (!open) return
    const outcome = commandStatus(command.result)
    open.step.durationMs = Math.max(0, this.now() - open.started)
    open.step.status = outcome.status
    open.step.error = outcome.error
  }

  beforeAssertion(assertion: WdioAssertion): void {
    const owner = this.latestOwner(assertion.contextId)
    if (!owner) return
    const parent = owner.assertions.at(-1)?.step
    const started = this.now()
    const step: RecordedStep = {
      name: `expect.${assertion.matcherName || 'assertion'}`,
      kind: 'step',
      startedAt: new Date(started),
      durationMs: 0,
      status: 'unset',
    }
    if (!this.addStep(owner, parent ? (parent.children ??= []) : owner.steps, step)) return
    owner.assertions.push({ step, started })
  }

  afterAssertion(assertion: WdioAssertion): void {
    const owner = this.latestOwner(assertion.contextId)
    const open = owner?.assertions.pop()
    if (!open) return
    open.step.durationMs = Math.max(0, this.now() - open.started)
    const pass = (assertion.result as { pass?: unknown } | undefined)?.pass
    if (typeof pass === 'boolean') open.step.attributes = { 'wdio.assertion.pass': pass }
  }

  finish({ rootDir, variant }: FinishOptions): RecordedTest[] {
    for (const owner of [...this.owners]) {
      if (owner.type === 'test') this.finalize(owner)
      else this.remove(owner)
    }
    return this.collected.map(({ file, test }) => ({
      ...test,
      filePath: file ? relativize(rootDir, file) : 'unknown',
      variant,
    }))
  }

  private ownerBase(stats: WdioTest | WdioHook, start: Date | number | undefined): Owner {
    const { titles, uids } = this.locate(stats)
    return {
      uid: stats.uid,
      contextId: stats.contextId,
      title: stats.title,
      suite: titles,
      suiteUids: uids,
      file: this.fileOf(stats.file, uids),
      startedAt: this.dateOf(start),
      steps: [],
      spans: 0,
      commands: [],
      assertions: [],
    }
  }

  private open(test: WdioTest): Attempt {
    const base = this.ownerBase(test, test.start)
    const key = [base.file ?? '', base.suite.join(SUITE_SEPARATOR), test.title].join('\u0000')
    const stale = this.owners.find(
      (owner): owner is Attempt => owner.type === 'test' && owner.key === key,
    )
    if (stale) {
      this.remove(stale)
      this.closeOpen(stale)
    }
    const previous = stale ? undefined : this.retrying.get(key)
    if (previous) this.retrying.delete(key)
    const attempt: Attempt = {
      ...base,
      ...(stale ? { startedAt: stale.startedAt, steps: stale.steps, spans: stale.spans } : {}),
      type: 'test',
      stats: test,
      key,
      attempt: stale ? stale.attempt : previous ? previous.attempt + 1 : 1,
      retryOf: stale ? stale.retryOf : previous ? previous.firstIndex : null,
    }
    this.owners.push(attempt)
    return attempt
  }

  private attemptFor(test: WdioTest): Attempt {
    return this.findOwner('test', test.uid) ?? this.open(test)
  }

  private finalize(attempt: Attempt): number {
    this.remove(attempt)
    this.closeOpen(attempt)
    const status: TestStatus =
      attempt.outcome === 'pass'
        ? attempt.attempt > 1
          ? 'flaky'
          : 'pass'
        : attempt.outcome === 'fail'
          ? 'fail'
          : 'skip'
    this.collected.push({
      file: attempt.file,
      test: {
        suite: attempt.suite.join(SUITE_SEPARATOR),
        title: attempt.title || 'untitled',
        status,
        attempt: attempt.attempt,
        retryOfIndex: attempt.retryOf,
        startedAt: attempt.startedAt,
        durationMs: this.durationOf(attempt.stats.duration, attempt.startedAt),
        error: status === 'fail' ? summarizeError(attempt.error, 'test failed') : null,
        steps: attempt.steps.length > 0 ? attempt.steps : null,
      },
    })
    return this.collected.length - 1
  }

  private addStep(owner: Owner, siblings: RecordedStep[], step: RecordedStep): boolean {
    if (owner.spans >= MAX_SPANS_PER_EXECUTION) return false
    siblings.push(step)
    owner.spans += 1
    return true
  }

  private closeOpen(owner: Owner): void {
    const now = this.now()
    for (const open of owner.commands) open.step.durationMs = Math.max(0, now - open.started)
    for (const open of owner.assertions) open.step.durationMs = Math.max(0, now - open.started)
    owner.commands = []
    owner.assertions = []
  }

  private commandKey(command: WdioCommand): string {
    return `${command.command ?? ''} ${command.method ?? ''} ${command.endpoint ?? ''}`
  }

  private findOwner<T extends 'test' | 'hook'>(
    type: T,
    uid: string,
  ): (T extends 'test' ? Attempt : Hook) | undefined {
    for (let index = this.owners.length - 1; index >= 0; index -= 1) {
      const owner = this.owners[index]
      if (owner && owner.type === type && owner.uid === uid) {
        return owner as T extends 'test' ? Attempt : Hook
      }
    }
    return undefined
  }

  private latestOwner(contextId: string | undefined, type: 'test'): Attempt | undefined
  private latestOwner(contextId: string | undefined): Attempt | Hook | undefined
  private latestOwner(
    contextId: string | undefined,
    type?: 'test' | 'hook',
  ): Attempt | Hook | undefined {
    for (let index = this.owners.length - 1; index >= 0; index -= 1) {
      const owner = this.owners[index]
      if (!owner || (type && owner.type !== type)) continue
      if (contextId === undefined || owner.contextId === contextId) return owner
    }
    return undefined
  }

  private remove(owner: Attempt | Hook): void {
    const index = this.owners.indexOf(owner)
    if (index !== -1) this.owners.splice(index, 1)
  }

  private locate(stats: { parentUid?: string | null; hookSuiteUid?: string }): {
    titles: string[]
    uids: string[]
  } {
    const anchor = stats.hookSuiteUid ?? stats.parentUid
    const uids = anchor === null ? [] : ((anchor ? this.chain(anchor) : null) ?? [...this.stack])
    const titles = uids
      .map((uid) => this.suites.get(uid)?.title ?? '')
      .filter((title) => title.length > 0)
    return { titles, uids }
  }

  private chain(uid: string): string[] | null {
    const uids: string[] = []
    let current: string | null | undefined = uid
    while (current) {
      const suite = this.suites.get(current)
      if (!suite || suite.parentUid === undefined) return null
      uids.unshift(current)
      current = suite.parentUid
    }
    return uids
  }

  private fileOf(own: string | undefined, uids: readonly string[]): string | undefined {
    const direct = usableFile(own)
    if (direct) return direct
    for (let index = uids.length - 1; index >= 0; index -= 1) {
      const file = usableFile(this.suites.get(uids[index] ?? '')?.file)
      if (file) return file
    }
    return this.fallbackFile
  }

  private dateOf(start: Date | number | undefined): Date {
    if (start instanceof Date && !Number.isNaN(start.getTime())) return start
    if (typeof start === 'number' && Number.isFinite(start)) return new Date(start)
    return new Date(this.now())
  }

  private durationOf(duration: number | undefined, startedAt: Date): number {
    if (typeof duration === 'number' && Number.isFinite(duration)) {
      return Math.max(0, Math.round(duration))
    }
    return Math.max(0, Math.round(this.now() - startedAt.getTime()))
  }
}
