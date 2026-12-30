import {
  buildIdempotencyKey,
  deliverRun,
  deliverSafely,
  failuresOutsideTests,
  type FlakemetryDeliveryOptions,
  OUTSIDE_THE_TESTS,
  recordSafely,
  resolveRunContext,
  TestRunRecorder,
} from '@flakemetry/sdk'
import WDIOReporterExport from '@wdio/reporter'

import { loadConfiguredCapabilities } from './capabilities'
import {
  type WdioAssertion,
  WdioCollector,
  type WdioCommand,
  type WdioHook,
  type WdioSuite,
  type WdioTest,
} from './collector'
import {
  type Capabilities,
  relativize,
  resolveVariant,
  shardOf,
  toFilePath,
  verdictOf,
  workerIdempotencyKey,
  workerOutputFile,
} from './mapping'

export type FlakemetryWdioReporterOptions = FlakemetryDeliveryOptions

export interface WdioRunner {
  cid?: string
  specs?: string[]
  start?: Date
  end?: Date
  config?: unknown
  capabilities?: unknown
  isMultiremote?: boolean
  isMultiRemote?: boolean
  failures?: number
}

interface WdioReporterOptions extends FlakemetryWdioReporterOptions {
  logFile?: string
  outputDir?: string
  stdout?: boolean
  writeStream?: { write: (content: unknown) => boolean }
}

const WDIOReporter = ((WDIOReporterExport as unknown as { default?: typeof WDIOReporterExport })
  .default ?? WDIOReporterExport) as typeof WDIOReporterExport

const NO_REASON =
  'WebdriverIO counted a failure outside the tests and gave the reporter no error. The output of the worker says why.'

const SILENT = { write: (): boolean => true }

const asRecord = (value: unknown): Capabilities | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Capabilities) : undefined

const deliveryOptions = (options: WdioReporterOptions): FlakemetryDeliveryOptions => {
  const { endpoint, token, outputFile, transport, bufferDir } = options
  const { sampleRate, rng, timeoutMs, budgetMs } = options
  return {
    endpoint,
    token,
    outputFile,
    transport,
    bufferDir,
    sampleRate,
    rng,
    timeoutMs,
    budgetMs,
  }
}

export default class FlakemetryWdioReporter extends WDIOReporter {
  private readonly delivery: FlakemetryDeliveryOptions
  private readonly env: Record<string, string | undefined>
  private readonly collector: WdioCollector
  private configured: Promise<Capabilities[] | null> = Promise.resolve(null)
  private startedAt: Date | undefined
  private delivering = false

  constructor(options: WdioReporterOptions = {}) {
    super({
      ...options,
      logFile: undefined,
      outputDir: undefined,
      writeStream: options.writeStream ?? SILENT,
    })
    this.delivery = deliveryOptions(options)
    this.env = process.env
    this.collector = new WdioCollector()
  }

  override get isSynchronised(): boolean {
    return !this.delivering
  }

  override onRunnerStart(runner: WdioRunner): void {
    recordSafely(() => {
      this.startedAt = runner.start instanceof Date ? runner.start : new Date()
      this.collector.setSpecs(runner.specs)
      this.configured = loadConfiguredCapabilities(asRecord(runner.config), process.cwd())
    })
  }

  override onSuiteStart(suite: WdioSuite): void {
    recordSafely(() => this.collector.suiteStart(suite))
  }

  override onSuiteEnd(suite: WdioSuite): void {
    recordSafely(() => this.collector.suiteEnd(suite))
  }

  override onHookStart(hook: WdioHook): void {
    recordSafely(() => this.collector.hookStart(hook))
  }

  override onHookEnd(hook: WdioHook): void {
    recordSafely(() => this.collector.hookEnd(hook))
  }

  override onTestStart(test: WdioTest): void {
    recordSafely(() => this.collector.testStart(test))
  }

  override onTestPass(test: WdioTest): void {
    recordSafely(() => this.collector.testPass(test))
  }

  override onTestFail(test: WdioTest): void {
    recordSafely(() => this.collector.testFail(test))
  }

  override onTestRetry(test: WdioTest): void {
    recordSafely(() => this.collector.testRetry(test))
  }

  override onTestSkip(test: WdioTest): void {
    recordSafely(() => this.collector.testSkip(test))
  }

  override onTestPending(test: WdioTest): void {
    recordSafely(() => this.collector.testSkip(test))
  }

  override onTestEnd(test: WdioTest): void {
    recordSafely(() => this.collector.testEnd(test))
  }

  override onBeforeCommand(command: WdioCommand): void {
    recordSafely(() => this.collector.beforeCommand(command))
  }

  override onAfterCommand(command: WdioCommand): void {
    recordSafely(() => this.collector.afterCommand(command))
  }

  override onBeforeAssertion(assertion: unknown): void {
    recordSafely(() => this.collector.beforeAssertion(assertion as WdioAssertion))
  }

  override onAfterAssertion(assertion: unknown): void {
    recordSafely(() => this.collector.afterAssertion(assertion as WdioAssertion))
  }

  override onRunnerEnd(runner: WdioRunner): void {
    this.delivering = true
    void deliverSafely(() => this.deliver(runner)).finally(() => {
      this.delivering = false
    })
  }

  private async deliver(runner: WdioRunner): Promise<void> {
    const config = asRecord(runner.config) ?? {}
    const rootDir = typeof config.rootDir === 'string' ? config.rootDir : process.cwd()
    const cid = runner.cid ?? this.env.WDIO_WORKER_ID ?? '0-0'
    const variant = resolveVariant({
      cid,
      requested: asRecord(config.capabilities) ?? asRecord(runner.capabilities),
      configured: await this.configured,
      multiremote: Boolean(runner.isMultiremote ?? runner.isMultiRemote),
    })
    const tests = this.collector.finish({ rootDir, variant })
    const { failed, unexplained } = verdictOf(tests, runner.failures)
    const isDryRun = Boolean(asRecord(config.mochaOpts)?.dryRun)
    if ((tests.length === 0 || isDryRun) && !failed) return
    const startedAt = this.startedAt ?? tests[0]?.startedAt ?? new Date()
    if (unexplained) {
      const spec = toFilePath(runner.specs?.[0])
      tests.push(
        ...failuresOutsideTests([
          {
            filePath: spec ? relativize(rootDir, spec) : 'unknown',
            title: OUTSIDE_THE_TESTS,
            variant,
            startedAt,
            error: { message: NO_REASON },
          },
        ]),
      )
    }

    const context = resolveRunContext(this.env, shardOf(config.shard))
    const recorder = new TestRunRecorder(context)
    recorder.startRun(startedAt)
    for (const test of tests) recorder.record(test)
    recorder.finishRun(
      failed ? 'failed' : 'passed',
      runner.end instanceof Date ? runner.end : new Date(),
    )

    const outputFile = this.delivery.outputFile ?? this.env.FLAKEMETRY_OUTPUT_FILE
    const idempotencyKey = workerIdempotencyKey(buildIdempotencyKey(context, this.env), cid)
    await deliverRun(
      recorder,
      idempotencyKey,
      {
        ...this.delivery,
        outputFile: outputFile ? workerOutputFile(outputFile, cid) : undefined,
      },
      this.env,
      rootDir,
    )
  }
}
