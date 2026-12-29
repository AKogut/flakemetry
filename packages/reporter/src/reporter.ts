import { relative } from 'node:path'

import type { ArtifactRef, TestStatus } from '@flakemetry/contracts'
import {
  buildIdempotencyKey,
  deliverRun,
  deliverSafely,
  type FailureOutsideTests,
  failuresOutsideTests,
  type FlakemetryDeliveryOptions,
  lastingFailures,
  OUTSIDE_THE_TESTS,
  type RecordedError,
  type RecordedTest,
  recordSafely,
  resolveRunContext,
  type RunContext,
  TestRunRecorder,
} from '@flakemetry/sdk'
import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestCase,
  TestError,
  TestResult,
} from '@playwright/test/reporter'

import {
  deriveSuite,
  mapSteps,
  type PlaywrightStatus,
  statusFromResult,
  type SuiteNode,
} from './mapping'

export type FlakemetryReporterOptions = FlakemetryDeliveryOptions

const collectAncestors = (test: TestCase): SuiteNode[] => {
  const ancestors: SuiteNode[] = []
  let current: Suite | undefined = test.parent
  while (current) {
    ancestors.unshift({ type: current.type, title: current.title })
    current = current.parent
  }
  return ancestors
}

const UNEXPECTED_PASS = 'Expected to fail, but passed.'

const recordedError = ({ value, message, stack }: TestError): RecordedError => ({
  type: value ?? undefined,
  message: message ?? 'unknown error',
  stack: stack ?? undefined,
})

const errorOf = (result: TestResult, status: TestStatus): RecordedTest['error'] => {
  if (status !== 'fail') return null
  if (result.error) return recordedError(result.error)
  return result.status === 'passed' ? { message: UNEXPECTED_PASS } : null
}

export default class FlakemetryReporter implements Reporter {
  private readonly options: FlakemetryReporterOptions
  private readonly env: Record<string, string | undefined>
  private recorder: TestRunRecorder | null = null
  private context: RunContext | null = null
  private rootDir = process.cwd()
  private hasSeveralProjects = false
  private configFile: string | undefined
  private suite: Suite | null = null
  private hasTestEnded = false
  private readonly firstAttemptIndex = new Map<string, number>()
  private readonly errors: { error: TestError; at: Date }[] = []

  constructor(options: FlakemetryReporterOptions = {}) {
    this.options = options
    this.env = process.env
  }

  printsToStdio(): boolean {
    return false
  }

  onBegin(config: FullConfig, suite: Suite): void {
    recordSafely(() => {
      this.suite = suite
      this.rootDir = config.rootDir
      this.configFile = config.configFile
      this.hasSeveralProjects = (config.projects ?? []).length > 1
      this.context = resolveRunContext(this.env, config.shard)
      this.recorder = new TestRunRecorder(this.context)
      this.recorder.startRun(new Date())
    })
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    this.hasTestEnded = true
    recordSafely(() => this.recordTest(test, result))
  }

  private recordTest(test: TestCase, result: TestResult): void {
    if (!this.recorder) return
    const index = this.recorder.recorded.length
    const attempt = result.retry + 1
    const retryOfIndex = attempt > 1 ? (this.firstAttemptIndex.get(test.id) ?? null) : null
    const status = statusFromResult(
      result.status as PlaywrightStatus,
      result.retry,
      test.expectedStatus as PlaywrightStatus,
    )

    this.recorder.record({
      filePath: relative(this.rootDir, test.location.file),
      suite: deriveSuite(collectAncestors(test)),
      title: test.title,
      variant: this.hasSeveralProjects ? test.parent.project()?.name : undefined,
      status,
      attempt,
      retryOfIndex,
      startedAt: result.startTime,
      durationMs: Math.round(result.duration),
      error: errorOf(result, status),
      artifacts: this.collectArtifacts(result),
      steps: mapSteps(result.steps ?? []),
    })

    if (attempt === 1) this.firstAttemptIndex.set(test.id, index)
  }

  private collectArtifacts(result: TestResult): ArtifactRef[] {
    return (result.attachments ?? [])
      .filter((attachment): attachment is TestResult['attachments'][number] & { path: string } =>
        Boolean(attachment.path),
      )
      .map((attachment) => ({
        name: attachment.name,
        contentType: attachment.contentType,
        path: relative(this.rootDir, attachment.path),
      }))
  }

  onError(error: TestError): void {
    this.errors.push({ error, at: new Date() })
  }

  async onEnd(result: FullResult): Promise<void> {
    await deliverSafely(() => this.report(result))
  }

  private failuresOutsideTests(): RecordedTest[] {
    const located = this.errors.filter(({ error }) => error.location)
    const explained =
      located.length > 0 || lastingFailures(this.recorder?.recorded ?? []).length > 0
    return failuresOutsideTests(
      (explained ? located : this.errors).map(({ error, at }): FailureOutsideTests => {
        const file = error.location?.file ?? this.configFile
        return {
          filePath: file ? relative(this.rootDir, file) : 'unknown',
          title: OUTSIDE_THE_TESTS,
          startedAt: at,
          error: recordedError(error),
        }
      }),
    )
  }

  private onlyListed({ status }: FullResult): boolean {
    if (status !== 'passed' || this.hasTestEnded || this.errors.length > 0) return false
    return Boolean(this.suite?.allTests().length)
  }

  private async report(result: FullResult): Promise<void> {
    if (!this.recorder || !this.context || this.onlyListed(result)) return
    for (const failure of this.failuresOutsideTests()) this.recorder.record(failure)
    this.recorder.finishRun(result.status === 'passed' ? 'passed' : 'failed', new Date())
    const idempotencyKey = buildIdempotencyKey(this.context, this.env)
    await deliverRun(this.recorder, idempotencyKey, this.options, this.env, this.rootDir)
  }
}
