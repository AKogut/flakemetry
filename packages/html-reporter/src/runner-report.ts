import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { type IngestRunBatch, recordedRunSchema } from '@flakemetry/contracts'
import { type FlakemetryDeliveryOptions, reasonOf, resultsRootDir } from '@flakemetry/sdk'

import { keepRun, readHistory } from './history'
import { linksFromEnv } from './links'
import { summaryText } from './render'
import { sourceTryOf } from './run-source'
import { DEFAULT_REPORT_FOLDER, pathFrom, writeReport } from './write-report'

export interface HtmlReporterOptions {
  outputDir?: string
  title?: string
  history?: string
  artifacts?: boolean
}

const say = (message: string): void => {
  process.stderr.write(`flakemetry: ${message}\n`)
}

export class RunnerReport {
  private folder: string | null = null
  private baseDir = process.cwd()
  private isWatching = false
  private attachments = 0

  constructor(private readonly options: HtmlReporterOptions) {}

  readonly delivery = (): FlakemetryDeliveryOptions => {
    try {
      this.folder = mkdtempSync(join(tmpdir(), 'flakemetry-html-'))
    } catch (error) {
      say(`the HTML report will not be written (${reasonOf(error)})`)
    }
    return {
      endpoint: '',
      token: '',
      ...(this.folder ? { outputFile: join(this.folder, 'results.json') } : {}),
    }
  }

  startIn(folder: string | null | undefined): void {
    if (folder) this.baseDir = folder
  }

  watch(isWatching: boolean): void {
    this.isWatching = isWatching
  }

  attach(contents: Uint8Array): string | undefined {
    if (!this.folder) return undefined
    this.attachments += 1
    const file = join(this.folder, `attachment-${this.attachments}`)
    try {
      if (this.options.artifacts !== false) writeFileSync(file, contents)
    } catch (error) {
      say(`an attachment was not kept (${reasonOf(error)})`)
    }
    return file
  }

  write(): void {
    if (!this.folder) return
    const results = join(this.folder, 'results.json')
    if (!existsSync(results)) return this.clean()
    try {
      const contents: unknown = JSON.parse(readFileSync(results, 'utf8'))
      const batch = recordedRunSchema.parse(contents)
      const history = this.options.history ? resolve(this.baseDir, this.options.history) : null
      const { file, data } = writeReport(
        [{ tries: [sourceTryOf(batch, resultsRootDir(results, contents))] }],
        {
          outputDir: resolve(this.baseDir, this.options.outputDir ?? DEFAULT_REPORT_FOLDER),
          title: this.options.title,
          artifacts: this.options.artifacts,
          history: history ? readHistory(history) : [],
          links: linksFromEnv(process.env),
        },
      )
      say(`${summaryText(data)}. Report: ${pathFrom(process.cwd(), file)}`)
      if (history && !this.isWatching) this.keep(history, batch)
    } catch (error) {
      say(`the HTML report was not written (${reasonOf(error)})`)
    } finally {
      this.clean()
    }
  }

  private keep(folder: string, batch: IngestRunBatch): void {
    try {
      keepRun(folder, batch)
    } catch (error) {
      say(`the history was not kept (${reasonOf(error)})`)
    }
  }

  private clean(): void {
    if (this.folder) rmSync(this.folder, { recursive: true, force: true })
  }
}
