import { dirname } from 'node:path'

import PlaywrightReporter from '@flakemetry/playwright-reporter'

import { type HtmlReporterOptions, RunnerReport } from './runner-report'

export type { HtmlReporterOptions }

interface Result {
  attachments?: { path?: string; body?: Uint8Array }[]
}

export default class FlakemetryHtmlReporter {
  private readonly report: RunnerReport
  private readonly recorder: PlaywrightReporter

  constructor(options: HtmlReporterOptions = {}) {
    this.report = new RunnerReport(options)
    this.recorder = new PlaywrightReporter(this.report.delivery())
  }

  private withFiles(result: Result): Result {
    if (!result.attachments?.some(({ path, body }) => !path && body)) return result
    const attachments = result.attachments.map((attachment) => {
      const { path, body } = attachment
      return path || !body ? attachment : { ...attachment, path: this.report.attach(body) }
    })
    return Object.create(result, { attachments: { value: attachments } }) as Result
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
    this.recorder.onTestEnd(test as never, this.withFiles(result as Result) as never)
  }

  onError(error: unknown): void {
    this.recorder.onError(error as never)
  }

  async onEnd(result: unknown): Promise<void> {
    await this.recorder.onEnd(result as never)
    this.report.write()
  }
}
