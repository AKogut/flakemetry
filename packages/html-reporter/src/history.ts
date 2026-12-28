import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { type IngestRunBatch, recordedRunSchema } from '@flakemetry/contracts'
import { plainErrorText } from '@flakemetry/core'

import { MAX_PAST_RUNS } from './build-report'
import { type RunSource, sourceTryOf } from './run-source'

const MAX_KEPT_MESSAGE = 2_000
const KEPT_RUN = /^run-\d{13,}-\w+\.json$/

const keptRuns = (folder: string): string[] =>
  readdirSync(folder)
    .filter((name) => KEPT_RUN.test(name))
    .sort()

const keptMessage = (message: string): string =>
  plainErrorText(message).trim().slice(0, MAX_KEPT_MESSAGE) || 'No error message'

const onlyResults = (batch: IngestRunBatch): IngestRunBatch => ({
  ...batch,
  executions: batch.executions.map(
    ({ spans: _spans, artifacts: _artifacts, attributes: _attributes, error, ...execution }) => ({
      ...execution,
      error: error ? { message: keptMessage(error.message) } : null,
    }),
  ),
})

export const readHistory = (folder: string): RunSource[][] => {
  let names: string[]
  try {
    names = keptRuns(folder)
  } catch {
    return []
  }
  return names.slice(-MAX_PAST_RUNS).flatMap((name) => {
    try {
      const contents: unknown = JSON.parse(readFileSync(join(folder, name), 'utf8'))
      const batch = recordedRunSchema.safeParse(contents)
      return batch.success ? [[{ tries: [sourceTryOf(batch.data)] }]] : []
    } catch {
      return []
    }
  })
}

export const keepRun = (folder: string, batch: IngestRunBatch): void => {
  if (batch.executions.length === 0) return
  mkdirSync(folder, { recursive: true })
  const suffix = batch.idempotencyKey.replace(/\W/g, '').slice(-8) || 'run'
  const startedAt = String(batch.run.startedAt.getTime()).padStart(13, '0')
  writeFileSync(join(folder, `run-${startedAt}-${suffix}.json`), JSON.stringify(onlyResults(batch)))
  for (const name of keptRuns(folder).slice(0, -MAX_PAST_RUNS)) {
    rmSync(join(folder, name), { force: true })
  }
}
