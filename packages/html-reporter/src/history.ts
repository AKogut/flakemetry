import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { type IngestRunBatch, recordedRunSchema } from '@flakemetry/contracts'
import { plainErrorText } from '@flakemetry/core'

import { causeText, MAX_PAST_RUNS } from './build-report'
import { plainNames } from './plain-names'
import { type RunSource, sourceTryOf } from './run-source'

const KEPT_RUN = /^run-\d{13,}-\w+\.json$/

const keptRuns = (folder: string): string[] =>
  readdirSync(folder)
    .filter((name) => KEPT_RUN.test(name))
    .sort()

const onlyResults = ({
  contractVersion,
  idempotencyKey,
  resource,
  run,
  executions,
}: IngestRunBatch): IngestRunBatch => {
  const plain = plainNames()
  return {
    contractVersion,
    idempotencyKey: plainErrorText(idempotencyKey),
    resource: {
      ciProvider: resource.ciProvider,
      ciRunId: resource.ciRunId,
      commitSha: resource.commitSha,
      branch: plainErrorText(resource.branch),
      prNumber: resource.prNumber,
      trigger: resource.trigger,
    },
    run: { status: run.status, startedAt: run.startedAt, finishedAt: run.finishedAt },
    executions: executions.map((execution) => {
      const { filePath, suite, title, params, status, attempt, retryOfIndex } = execution
      return {
        ...plain({ filePath, suite, title, params }),
        status,
        attempt,
        retryOfIndex,
        startedAt: execution.startedAt,
        durationMs: execution.durationMs,
        error: execution.error ? { message: causeText(execution.error.message) } : null,
      }
    }),
  }
}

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
  const file = join(folder, `run-${startedAt}-${suffix}.json`)
  rmSync(file, { force: true })
  writeFileSync(file, JSON.stringify(onlyResults(batch)), { flag: 'wx' })
  for (const name of keptRuns(folder).slice(0, -MAX_PAST_RUNS)) {
    rmSync(join(folder, name), { force: true })
  }
}
