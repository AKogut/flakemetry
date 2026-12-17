import { createHash } from 'node:crypto'

import {
  type IngestRunBatch,
  MAX_EXECUTIONS_PER_BATCH,
  MAX_IDEMPOTENCY_KEY_LENGTH,
  MIN_IDEMPOTENCY_KEY_LENGTH,
  type RunStatus,
  type TestStatus,
} from '@flakemetry/contracts'

const KEY_DIGEST_LENGTH = 12

export interface PartLimits {
  maxExecutions: number
}

export const PART_LIMITS: PartLimits = { maxExecutions: MAX_EXECUTIONS_PER_BATCH }

interface Attempt {
  status: TestStatus
  retryOfIndex?: number | null
}

export interface SplittableRun {
  idempotencyKey: string
  ciRunId?: string | null
  status: RunStatus
  executions: readonly Attempt[]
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

const planIndices = (executions: readonly Attempt[], limits: PartLimits): number[][] => {
  const parts: number[][] = [[]]
  for (const attempts of groupAttemptsOfOneTest(executions)) {
    const part = parts.at(-1)!
    const fits = part.length + attempts.length <= limits.maxExecutions
    if (fits || part.length === 0) part.push(...attempts)
    else parts.push([...attempts])
  }
  return parts.map((part) => part.sort((a, b) => a - b))
}

export const planParts = (run: SplittableRun, limits: PartLimits = PART_LIMITS): RunPart[] => {
  const { idempotencyKey, executions, status } = run
  const ciRunId = run.ciRunId ?? null
  const plan = planIndices(executions, limits)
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

export const splitBatch = (batch: IngestRunBatch, limits?: PartLimits): IngestRunBatch[] => {
  const parts = planParts(
    {
      idempotencyKey: batch.idempotencyKey,
      ciRunId: batch.resource.ciRunId,
      status: batch.run.status,
      executions: batch.executions,
    },
    limits,
  )
  if (parts.length === 1) return [batch]
  return parts.map((part) => ({
    ...batch,
    idempotencyKey: part.idempotencyKey,
    resource: { ...batch.resource, ciRunId: part.ciRunId },
    run: { ...batch.run, status: part.status },
    executions: takeExecutions(batch.executions, part.indices),
  }))
}
