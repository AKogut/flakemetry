import { relative } from 'node:path'

import type { ArtifactRef, TestStatus } from '@flakemetry/contracts'
import {
  buildIdempotencyKey,
  deliverRun,
  deliverSafely,
  type FlakemetryDeliveryOptions,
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

const errorOf = (result: TestResult, status: TestStatus): RecordedTest['error'] => {
  if (status === 'pass' || status === 'flaky') return null
  if (result.error) {
    return {
      type: result.error.value ?? undefined,
      message: result.error.message ?? 'unknown error',
      stack: result.error.stack ?? undefined,
    }
  }
  return result.status === 'passed' ? { message: UNEXPECTED_PASS } : null
}

export default class FlakemetryReporter implements Reporter {
  private readonly options: FlakemetryReporterOptions
  private readonly env: Record<string, string | undefined>
  private recorder: TestRunRecorder | null = null
  private context: RunContext | null = null
  private rootDir = process.cwd()
  private hasSeveralProjects = false
  private readonly firstAttemptIndex = new Map<string, number>()

  constructor(options: FlakemetryReporterOptions = {}) {
    this.options = options
    this.env = process.env
  }

  onBegin(config: FullConfig, _suite: Suite): void {
    recordSafely(() => {
      this.rootDir = config.rootDir
      this.hasSeveralProjects = (config.projects ?? []).length > 1
      this.context = resolveRunContext(this.env, config.shard)
      this.recorder = new TestRunRecorder(this.context)
      this.recorder.startRun(new Date())
    })
  }

  onTestEnd(test: TestCase, result: TestResult): void {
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

  async onEnd(result: FullResult): Promise<void> {
    await deliverSafely(() => this.report(result))
  }

  private async report(result: FullResult): Promise<void> {
    if (!this.recorder || !this.context) return
    this.recorder.finishRun(result.status === 'passed' ? 'passed' : 'failed', new Date())
    const idempotencyKey = buildIdempotencyKey(this.context, this.env)
    await deliverRun(this.recorder, idempotencyKey, this.options, this.env, this.rootDir)
  }
}
