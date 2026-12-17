import {
  type IngestRunBatch,
  MAX_EXECUTIONS_PER_BATCH,
  recordedRunSchema,
} from '@flakemetry/contracts'
import { splitBatch } from '@flakemetry/sdk'

export interface PayloadIssue {
  path: string
  message: string
}

export type StorableRun =
  { ok: true; batches: IngestRunBatch[] } | { ok: false; issues: PayloadIssue[] }

export const storableRun = (candidate: IngestRunBatch): StorableRun => {
  const run = recordedRunSchema.safeParse(candidate)
  if (!run.success) {
    return {
      ok: false,
      issues: run.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    }
  }

  const fits = (batch: IngestRunBatch): boolean =>
    batch.executions.length <= MAX_EXECUTIONS_PER_BATCH
  const batches = fits(run.data)
    ? [run.data]
    : splitBatch(run.data, { maxExecutionBytes: Infinity }).parts
  if (batches.every(fits)) return { ok: true, batches }
  return {
    ok: false,
    issues: [
      {
        path: 'executions',
        message: `one test has more than ${MAX_EXECUTIONS_PER_BATCH} attempts, which is the most that can be stored`,
      },
    ],
  }
}
