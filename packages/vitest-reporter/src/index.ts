import {
  buildIdempotencyKey,
  deliverRun,
  deliverSafely,
  type FlakemetryDeliveryOptions,
  lastingFailures,
  resolveRunContext,
  type ShardInfo,
  TestRunRecorder,
} from '@flakemetry/sdk'

import {
  mapUnhandledErrors,
  mapVitestFiles,
  type VitestFile,
  type VitestUnhandledError,
} from './mapping'

export type FlakemetryVitestReporterOptions = FlakemetryDeliveryOptions

export default class FlakemetryVitestReporter {
  private readonly options: FlakemetryVitestReporterOptions
  private readonly env: Record<string, string | undefined>
  private rootDir = process.cwd()
  private reported = false
  private shard: ShardInfo | null = null
  private startedAt: Date | null = null
  private severalProjects = false
  private ignoresUnhandledErrors = false

  constructor(options: FlakemetryVitestReporterOptions = {}) {
    this.options = options
    this.env = process.env
  }

  onInit(context?: {
    config?: {
      root?: string
      shard?: { index: number; count: number }
      dangerouslyIgnoreUnhandledErrors?: boolean
    }
    projects?: readonly unknown[]
  }): void {
    this.severalProjects = (context?.projects?.length ?? 0) > 1
    this.ignoresUnhandledErrors = context?.config?.dangerouslyIgnoreUnhandledErrors ?? false
    if (context?.config?.root) this.rootDir = context.config.root
    const shard = context?.config?.shard
    this.shard = shard ? { current: shard.index, total: shard.count } : null
    this.reported = false
    this.startedAt = new Date()
  }

  onTestRunStart(): void {
    this.reported = false
    this.startedAt = new Date()
  }

  onWatcherRerun(): void {
    this.reported = false
    this.startedAt = new Date()
  }

  /**
   * Vitest 4 dropped `onFinished` and reports through `onTestRunEnd` with its own
   * TestModule wrapper. The wrapper still carries the legacy task, which is what the
   * mapping understands. Both hooks are implemented so one build serves either major —
   * and because a reporter that silently delivers nothing is the worst failure this
   * package can have: the suite passes, and no data ever arrives.
   */
  async onTestRunEnd(
    testModules: readonly unknown[] = [],
    unhandledErrors: readonly unknown[] = [],
    reason?: string,
  ): Promise<void> {
    await deliverSafely(async () => {
      const files = testModules
        .map((module) => (module as { task?: VitestFile }).task)
        .filter((file): file is VitestFile => Boolean(file))
      await this.report(files, unhandledErrors as VitestUnhandledError[], reason)
    })
  }

  async onFinished(files: VitestFile[] = [], unhandledErrors: unknown[] = []): Promise<void> {
    await deliverSafely(() => this.report(files, unhandledErrors as VitestUnhandledError[]))
  }

  private async report(
    files: VitestFile[],
    unhandledErrors: readonly VitestUnhandledError[],
    reason = 'passed',
  ): Promise<void> {
    if (this.reported) return
    this.reported = true
    const startedAt = this.startedAt ?? new Date()
    const context = resolveRunContext(this.env, this.shard)
    const recorder = new TestRunRecorder(context)
    recorder.startRun(startedAt)

    const unhandled = this.ignoresUnhandledErrors ? [] : unhandledErrors
    const cases = [
      ...mapVitestFiles(files, this.rootDir, startedAt, this.severalProjects),
      ...mapUnhandledErrors(unhandled, this.rootDir, startedAt),
    ]
    for (const test of cases) recorder.record(test)

    const failed = reason !== 'passed' || lastingFailures(cases).length > 0
    recorder.finishRun(failed ? 'failed' : 'passed', new Date())

    const idempotencyKey = buildIdempotencyKey(context, this.env)
    await deliverRun(recorder, idempotencyKey, this.options, this.env, this.rootDir)
  }
}

export type { VitestFile, VitestTask, VitestTaskResult } from './mapping'
export { mapVitestFiles } from './mapping'
