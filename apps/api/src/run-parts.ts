import { type IngestRunBatch, recordedRunSchema } from '@flakemetry/contracts'
import { splitForStorage } from '@flakemetry/sdk'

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
  try {
    return { ok: true, batches: splitForStorage(run.data) }
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
    return { ok: false, issues: [{ path: 'executions', message: error.message }] }
  }
}
