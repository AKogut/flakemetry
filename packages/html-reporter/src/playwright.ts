import { dirname } from 'node:path'

import PlaywrightReporter from '@flakemetry/playwright-reporter'

import { type HtmlReporterOptions, RunnerReport } from './runner-report'

export type { HtmlReporterOptions }

export default class FlakemetryHtmlReporter {
  private readonly report: RunnerReport
  private readonly recorder: PlaywrightReporter

  constructor(options: HtmlReporterOptions = {}) {
    this.report = new RunnerReport(options)
    this.recorder = new PlaywrightReporter(this.report.delivery())
  }

  printsToStdio(): boolean {
    return false
  }

  onBegin(config: unknown, suite: unknown): void {
    const { configFile } = config as { configFile?: string }
    this.report.startIn(configFile ? dirname(configFile) : null)
    this.recorder.onBegin(config as never, suite as never)
  }

  onTestEnd(test: unknown, result: unknown): void {
    this.recorder.onTestEnd(test as never, result as never)
  }

  onError(error: unknown): void {
    this.recorder.onError(error as never)
  }

  async onEnd(result: unknown): Promise<void> {
    await this.recorder.onEnd(result as never)
    this.report.write()
  }
}
