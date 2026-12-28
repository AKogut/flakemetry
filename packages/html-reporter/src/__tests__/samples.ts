import type { IngestExecution, IngestRunBatch } from '@flakemetry/contracts'

import { sourceTryOf } from '../run-source'

export const STARTED = new Date('2026-12-01T10:00:00Z')

export const execution = (
  title: string,
  status: IngestExecution['status'],
  extra: Partial<IngestExecution> = {},
): IngestExecution => ({
  filePath: 'tests/basket.spec.ts',
  suite: 'basket',
  title,
  status,
  attempt: 1,
  startedAt: STARTED,
  durationMs: 100,
  ...(status === 'fail' ? { error: { message: 'Error: boom' } } : {}),
  ...extra,
})

export const batchOf = (
  executions: IngestExecution[],
  { startedAt = STARTED, commitSha = 'abc1234def', status = 'passed' as const } = {},
): IngestRunBatch => ({
  contractVersion: '0.1.0',
  idempotencyKey: 'sample-run-1',
  resource: { ciProvider: 'local', commitSha, branch: 'main', trigger: 'push' },
  run: { status, startedAt, finishedAt: new Date(startedAt.getTime() + 5_000) },
  executions,
})

export const runOf = (...parameters: Parameters<typeof batchOf>) => [
  { tries: [sourceTryOf(batchOf(...parameters))] },
]
