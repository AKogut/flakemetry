import { createHash } from 'node:crypto'

import {
  type IngestRunBatch,
  MAX_EXECUTIONS_PER_BATCH,
  MAX_IDEMPOTENCY_KEY_LENGTH,
  MAX_REQUEST_BYTES,
  MAX_SPANS_PER_TRACE,
  MIN_IDEMPOTENCY_KEY_LENGTH,
  type RunStatus,
  type TestStatus,
} from '@flakemetry/contracts'

import { type Cut, fitExecutions } from './fit'

const KEY_DIGEST_LENGTH = 12

export interface PartLimits {
  maxExecutions: number
  maxSpans: number
  maxBytes: number
  maxExecutionBytes: number
}

export const PART_LIMITS: PartLimits = {
  maxExecutions: MAX_EXECUTIONS_PER_BATCH,
  maxSpans: MAX_SPANS_PER_TRACE - 1,
  maxBytes: 3 * MAX_REQUEST_BYTES,
  maxExecutionBytes: MAX_REQUEST_BYTES - 64 * 1024,
}

interface Attempt {
  status: TestStatus
  retryOfIndex?: number | null
}

export interface Weight {
  spans: number
  bytes: number
}

export interface SplittableRun {
  idempotencyKey: string
  ciRunId?: string | null
  status: RunStatus
  executions: readonly Attempt[]
  weights?: readonly Weight[]
}

export interface RunPart {
  idempotencyKey: string
  ciRunId: string | null
  status: RunStatus
  indices: number[]
}

export const fitIdempotencyKey = (key: string, suffix = ''): string => {
  const length = key.length + suffix.length
  if (length >= MIN_IDEMPOTENCY_KEY_LENGTH && length <= MAX_IDEMPOTENCY_KEY_LENGTH) {
    return `${key}${suffix}`
  }
  const digest = createHash('sha256').update(key).digest('hex').slice(0, KEY_DIGEST_LENGTH)
  const room = MAX_IDEMPOTENCY_KEY_LENGTH - suffix.length - digest.length - 1
  return `${key.slice(0, room)}-${digest}${suffix}`
}

const groupAttemptsOfOneTest = (executions: readonly Attempt[]): number[][] => {
  const groups: number[][] = []
  const groupOf: number[][] = []
  for (const [index, { retryOfIndex }] of executions.entries()) {
    const known = retryOfIndex == null ? undefined : groupOf[retryOfIndex]
    const group = known ?? []
    if (!known) groups.push(group)
    group.push(index)
    groupOf.push(group)
  }
  return groups
}

const planIndices = (
  { executions, weights }: SplittableRun,
  { maxExecutions, maxSpans, maxBytes }: PartLimits,
): number[][] => {
  const parts: number[][] = [[]]
  let spans = 0
  let bytes = 0
  for (const attempts of groupAttemptsOfOneTest(executions)) {
    const weighed = attempts.map((index) => weights?.[index] ?? { spans: 1, bytes: 0 })
    const addedSpans = weighed.reduce((total, weight) => total + weight.spans, 0)
    const addedBytes = weighed.reduce((total, weight) => total + weight.bytes, 0)
    const part = parts.at(-1)!
    const fits =
      part.length + attempts.length <= maxExecutions &&
      spans + addedSpans <= maxSpans &&
      bytes + addedBytes <= maxBytes
    if (fits || part.length === 0) {
      part.push(...attempts)
    } else {
      parts.push([...attempts])
      spans = 0
      bytes = 0
    }
    spans += addedSpans
    bytes += addedBytes
  }
  return parts.map((part) => part.sort((a, b) => a - b))
}

export const planParts = (run: SplittableRun, limits: Partial<PartLimits> = {}): RunPart[] => {
  const { idempotencyKey, executions, status } = run
  const ciRunId = run.ciRunId ?? null
  const plan = planIndices(run, { ...PART_LIMITS, ...limits })
  if (plan.length === 1) return [{ idempotencyKey, ciRunId, status, indices: plan[0]! }]

  const failedHere = (indices: readonly number[]): boolean =>
    indices.some((index) => executions[index]!.status === 'fail')
  const failuresAreKnown = status === 'failed' && executions.some((test) => test.status === 'fail')

  return plan.map((indices, position) => ({
    idempotencyKey: fitIdempotencyKey(idempotencyKey, `-part${position + 1}`),
    ciRunId: ciRunId ?? idempotencyKey,
    status: failuresAreKnown && !failedHere(indices) ? 'passed' : status,
    indices,
  }))
}

export const takeExecutions = <T extends Attempt>(
  executions: readonly T[],
  indices: readonly number[],
): T[] => {
  const positions = new Map(indices.map((index, position) => [index, position]))
  return indices.map((index) => {
    const execution = executions[index]!
    if (execution.retryOfIndex == null) return execution
    return { ...execution, retryOfIndex: positions.get(execution.retryOfIndex) ?? null }
  })
}

export interface SplitRun {
  parts: IngestRunBatch[]
  cut: Cut
}

export const splitBatch = (batch: IngestRunBatch, limits?: Partial<PartLimits>): SplitRun => {
  const { maxExecutionBytes } = { ...PART_LIMITS, ...limits }
  const { fitted, cut } = fitExecutions(batch.executions, maxExecutionBytes)
  const executions = fitted.map(({ execution }) => execution)
  const parts = planParts(
    {
      idempotencyKey: batch.idempotencyKey,
      ciRunId: batch.resource.ciRunId,
      status: batch.run.status,
      executions,
      weights: fitted.map(({ execution, bytesWithoutArtifacts }) => ({
        spans: 1 + (execution.spans?.length ?? 0),
        bytes: bytesWithoutArtifacts,
      })),
    },
    limits,
  )
  if (parts.length === 1) return { parts: [{ ...batch, executions }], cut }
  return {
    parts: parts.map((part) => ({
      ...batch,
      idempotencyKey: part.idempotencyKey,
      resource: { ...batch.resource, ciRunId: part.ciRunId },
      run: { ...batch.run, status: part.status },
      executions: takeExecutions(executions, part.indices),
    })),
    cut,
  }
}
