import VitestReporter from '@flakemetry/vitest-reporter'

import { type HtmlReporterOptions, RunnerReport } from './runner-report'

export type { HtmlReporterOptions }

export default class FlakemetryHtmlReporter {
  private readonly report: RunnerReport
  private readonly recorder: VitestReporter

  constructor(options: HtmlReporterOptions = {}) {
    this.report = new RunnerReport(options)
    this.recorder = new VitestReporter(this.report.delivery())
  }

  onInit(context?: unknown): void {
    const config = (context as { config?: { root?: string; watch?: boolean } } | undefined)?.config
    this.report.startIn(config?.root)
    this.report.watch(Boolean(config?.watch))
    this.recorder.onInit(context as never)
  }

  onTestRunStart(): void {
    this.recorder.onTestRunStart()
  }

  onWatcherRerun(): void {
    this.recorder.onWatcherRerun()
  }

  async onTestRunEnd(modules?: unknown, errors?: unknown, reason?: string): Promise<void> {
    await this.recorder.onTestRunEnd(modules as never, errors as never, reason)
    this.report.write()
  }

  async onFinished(files?: unknown, errors?: unknown): Promise<void> {
    await this.recorder.onFinished(files as never, errors as never)
    this.report.write()
  }
}
