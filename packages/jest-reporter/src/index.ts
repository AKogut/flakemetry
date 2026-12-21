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

import { type JestAggregatedResult, jestRunFailed, mapJestResults } from './mapping'

export type FlakemetryJestReporterOptions = FlakemetryDeliveryOptions

export default class FlakemetryJestReporter {
  private readonly options: FlakemetryJestReporterOptions
  private readonly env: Record<string, string | undefined>
  private readonly rootDir: string
  private readonly shard: ShardInfo | null

  constructor(
    globalConfig?: { rootDir?: string; shard?: { shardIndex: number; shardCount: number } },
    options: FlakemetryJestReporterOptions = {},
  ) {
    this.options = options
    this.env = process.env
    this.rootDir = globalConfig?.rootDir ?? process.cwd()
    this.shard = globalConfig?.shard
      ? { current: globalConfig.shard.shardIndex, total: globalConfig.shard.shardCount }
      : null
  }

  async onRunComplete(
    contexts: { size?: number } | undefined,
    results: JestAggregatedResult,
  ): Promise<void> {
    await deliverSafely(() => this.report(contexts, results))
  }

  private async report(
    contexts: { size?: number } | undefined,
    results: JestAggregatedResult,
  ): Promise<void> {
    const startedAt = results.startTime != null ? new Date(results.startTime) : new Date()
    const context = resolveRunContext(this.env, this.shard)
    const recorder = new TestRunRecorder(context)
    recorder.startRun(startedAt)

    const cases = mapJestResults(results, this.rootDir, startedAt, (contexts?.size ?? 0) > 1)
    for (const test of cases) recorder.record(test)

    const failed = jestRunFailed(results) || lastingFailures(cases).length > 0
    recorder.finishRun(failed ? 'failed' : 'passed', new Date())

    const idempotencyKey = buildIdempotencyKey(context, this.env)
    await deliverRun(recorder, idempotencyKey, this.options, this.env, this.rootDir)
  }
}

export type { JestAggregatedResult, JestAssertionResult, JestFileResult } from './mapping'
export { mapJestResults } from './mapping'
