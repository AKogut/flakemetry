import JestReporter from '@flakemetry/jest-reporter'

import { type HtmlReporterOptions, RunnerReport } from './runner-report'

export type { HtmlReporterOptions }

export default class FlakemetryHtmlReporter {
  private readonly report: RunnerReport
  private readonly recorder: JestReporter

  constructor(globalConfig?: unknown, options: HtmlReporterOptions = {}) {
    this.report = new RunnerReport(options)
    const config = globalConfig as
      { rootDir?: string; watch?: boolean; watchAll?: boolean } | undefined
    this.report.startIn(config?.rootDir)
    this.report.watch(Boolean(config?.watch || config?.watchAll))
    this.recorder = new JestReporter(globalConfig as never, this.report.delivery())
  }

  async onRunComplete(contexts?: unknown, results?: unknown): Promise<void> {
    await this.recorder.onRunComplete(contexts as never, results as never)
    this.report.write()
  }
}
