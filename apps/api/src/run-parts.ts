import {
  type IngestRunBatch,
  MAX_EXECUTIONS_PER_BATCH,
  recordedRunSchema,
} from '@flakemetry/contracts'
import { TestRunRecorder } from '@flakemetry/sdk'

export interface PayloadIssue {
  path: string
  message: string
}

export type StorableRun =
  { ok: true; batches: IngestRunBatch[] } | { ok: false; issues: PayloadIssue[] }

const cutAsTheSdkDoes = (batch: IngestRunBatch): IngestRunBatch[] => {
  const { variant, ...resource } = batch.resource
  const recorder = new TestRunRecorder({ ...resource, project: '' })
  recorder.startRun(batch.run.startedAt)
  for (const execution of batch.executions) recorder.record(execution)
  recorder.finishRun(batch.run.status, batch.run.finishedAt ?? batch.run.startedAt)

  return recorder.split(batch.idempotencyKey).map(({ idempotencyKey, recorder: part }) => {
    const cut = part.toIngestBatch(idempotencyKey)
    return { ...cut, resource: { ...cut.resource, variant } }
  })
}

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
  const batches = fits(run.data) ? [run.data] : cutAsTheSdkDoes(run.data)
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
