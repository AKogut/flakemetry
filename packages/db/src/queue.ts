import { createHash } from 'node:crypto'

import { Prisma, type PrismaClient } from '@prisma/client'

import { batchOrigin } from './batch-origin'
import { scrubBatch, storable } from './scrub'

export interface EnqueueInput {
  orgId: string
  projectId: string
  idempotencyKey: string
  payload: Prisma.InputJsonValue
}

export interface EnqueueResult {
  jobId: string
  deduplicated: boolean
}

export interface QueuedJob {
  id: string
  orgId: string
  projectId: string
  idempotencyKey: string
  payload: unknown
  attempts: number
  createdAt: Date
}

export interface DeadLetteredJob {
  id: string
  attempts: number
  error: string
}

interface TakenJob extends QueuedJob {
  gaveUp: string | null
}

export interface IngestionQueueOptions {
  visibilityTimeoutMs?: number
  maxAttempts?: number
  baseBackoffMs?: number
}

const DEFAULTS = {
  visibilityTimeoutMs: 300_000,
  maxAttempts: 5,
  baseBackoffMs: 2_000,
}

const GAVE_UP =
  'the worker stopped before it finished this run, and the run has no attempts left. It may have run out of memory'

const MAX_IDEMPOTENCY_KEY_LENGTH = 128
const SIBLING_SUFFIX_LENGTH = 12

export const batchContentDigest = (payload: unknown): string | null => {
  const executions = (payload as { executions?: unknown } | null)?.executions
  if (!Array.isArray(executions)) return null
  const lines = (executions as Record<string, unknown>[])
    .map((execution) =>
      JSON.stringify([
        execution.filePath,
        execution.suite,
        execution.title,
        execution.params ?? null,
        execution.status,
        execution.attempt,
        execution.durationMs,
      ]),
    )
    .sort()
  return createHash('sha256').update(lines.join('\n')).digest('hex')
}

const siblingKey = (idempotencyKey: string, digest: string): string =>
  `${idempotencyKey.slice(0, MAX_IDEMPOTENCY_KEY_LENGTH - SIBLING_SUFFIX_LENGTH - 1)}~${digest.slice(0, SIBLING_SUFFIX_LENGTH)}`

const PAYLOADS_AT_ONCE = 200
const BEFORE_EVERY_ID = '00000000-0000-0000-0000-000000000000'

const clearPayloads = async (prisma: PrismaClient, jobs: Prisma.Sql): Promise<number> => {
  let cleared = 0
  let last: string | undefined = BEFORE_EVERY_ID
  while (last) {
    const rows: { id: string }[] = await prisma.$queryRaw`
      WITH settled AS MATERIALIZED (
        SELECT id FROM ingestion_job
        WHERE id > ${last}::uuid AND payload IS NOT NULL AND ${jobs}
        ORDER BY id
        LIMIT ${PAYLOADS_AT_ONCE}
        FOR UPDATE SKIP LOCKED
      ),
      cleared AS (
        UPDATE ingestion_job AS job SET payload = NULL
        FROM settled
        WHERE job.id = settled.id
        RETURNING job.id
      )
      SELECT cleared.id::text AS id FROM cleared ORDER BY cleared.id DESC
    `
    cleared += rows.length
    last = rows[0]?.id
  }
  return cleared
}

export const clearFinishedPayloads = (prisma: PrismaClient): Promise<number> =>
  clearPayloads(prisma, Prisma.sql`status = 'done'`)

export const clearDeadPayloads = (
  prisma: PrismaClient,
  projectId: string,
  diedBefore: Date,
): Promise<number> =>
  clearPayloads(
    prisma,
    Prisma.sql`status = 'dead' AND project_id = ${projectId}::uuid
      AND updated_at < ${diedBefore}::timestamp`,
  )

export class IngestionQueue {
  private readonly options: Required<IngestionQueueOptions>

  constructor(
    private readonly prisma: PrismaClient | Prisma.TransactionClient,
    options: IngestionQueueOptions = {},
  ) {
    this.options = { ...DEFAULTS, ...options }
  }

  get visibilityTimeoutMs(): number {
    return this.options.visibilityTimeoutMs
  }

  private async createJob(
    input: EnqueueInput,
    idempotencyKey: string,
    payload: Prisma.InputJsonValue,
    contentDigest: string | null,
  ): Promise<string | null> {
    const [job] = await this.prisma.ingestionJob.createManyAndReturn({
      data: [
        {
          orgId: input.orgId,
          projectId: input.projectId,
          idempotencyKey,
          payload,
          contentDigest,
          ...batchOrigin(payload),
        },
      ],
      skipDuplicates: true,
      select: { id: true },
    })
    return job?.id ?? null
  }

  private findJob(projectId: string, idempotencyKey: string) {
    return this.prisma.ingestionJob.findUniqueOrThrow({
      where: { projectId_idempotencyKey: { projectId, idempotencyKey } },
      select: { id: true, contentDigest: true },
    })
  }

  async enqueue(received: EnqueueInput): Promise<EnqueueResult> {
    const input = storable(received)
    const payload = scrubBatch(input.payload)
    const contentDigest = batchContentDigest(payload)
    const created = await this.createJob(input, input.idempotencyKey, payload, contentDigest)
    if (created) return { jobId: created, deduplicated: false }

    const existing = await this.findJob(input.projectId, input.idempotencyKey)
    if (!contentDigest || !existing.contentDigest || existing.contentDigest === contentDigest) {
      return { jobId: existing.id, deduplicated: true }
    }

    const key = siblingKey(input.idempotencyKey, contentDigest)
    const sibling = await this.createJob(
      input,
      key,
      { ...(payload as Prisma.InputJsonObject), idempotencyKey: key },
      contentDigest,
    )
    if (sibling) return { jobId: sibling, deduplicated: false }

    const redelivered = await this.findJob(input.projectId, key)
    return { jobId: redelivered.id, deduplicated: true }
  }

  private async take(limit: number): Promise<TakenJob[]> {
    const timeout = `${this.options.visibilityTimeoutMs} milliseconds`
    const { maxAttempts } = this.options
    return this.prisma.$queryRaw<TakenJob[]>`
      WITH next_jobs AS MATERIALIZED (
        SELECT id, attempts >= ${maxAttempts} AS exhausted FROM ingestion_job
        WHERE status IN ('pending', 'processing')
          AND visible_at <= now() + '1 millisecond'::interval
        ORDER BY visible_at ASC
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      ),
      buried AS (
        UPDATE ingestion_job
        SET status = 'dead', last_error = ${GAVE_UP}, updated_at = now()
        FROM next_jobs
        WHERE ingestion_job.id = next_jobs.id AND next_jobs.exhausted
        RETURNING ingestion_job.*
      ),
      claimed AS (
        UPDATE ingestion_job
        SET status = 'processing',
            attempts = attempts + 1,
            visible_at = now() + ${timeout}::interval,
            updated_at = now()
        FROM next_jobs
        WHERE ingestion_job.id = next_jobs.id AND NOT next_jobs.exhausted
        RETURNING ingestion_job.*
      )
      SELECT id, org_id AS "orgId", project_id AS "projectId",
             idempotency_key AS "idempotencyKey", payload, attempts, created_at AS "createdAt",
             NULL AS "gaveUp"
      FROM claimed
      UNION ALL
      SELECT id, org_id, project_id, idempotency_key, NULL, attempts, created_at, last_error
      FROM buried
      ORDER BY "createdAt" ASC
    `
  }

  async dequeue(
    limit = 1,
    onDeadLetter: (job: DeadLetteredJob) => void = () => {},
  ): Promise<QueuedJob[]> {
    const jobs: QueuedJob[] = []
    let mayHaveMore = true
    while (mayHaveMore && jobs.length < limit) {
      mayHaveMore = false
      for (const { gaveUp, ...job } of await this.take(limit - jobs.length)) {
        if (gaveUp === null) {
          jobs.push(job)
          continue
        }
        onDeadLetter({ id: job.id, attempts: job.attempts, error: gaveUp })
        mayHaveMore = true
      }
    }
    return jobs
  }

  async complete(jobId: string): Promise<void> {
    await this.prisma.ingestionJob.update({
      where: { id: jobId },
      data: { status: 'done', payload: Prisma.DbNull },
      select: { id: true },
    })
  }

  async fail(jobId: string, error: string): Promise<'retry' | 'dead' | 'done'> {
    const job = await this.prisma.ingestionJob.findUniqueOrThrow({
      where: { id: jobId },
      select: { attempts: true },
    })
    if (job.attempts >= this.options.maxAttempts) {
      const { count } = await this.prisma.ingestionJob.updateMany({
        where: { id: jobId, status: { not: 'done' } },
        data: { status: 'dead', lastError: error },
      })
      return count === 1 ? 'dead' : 'done'
    }
    const backoffMs = this.options.baseBackoffMs * 2 ** (job.attempts - 1)
    const backoff = `${backoffMs} milliseconds`
    const retried = await this.prisma.$executeRaw`
      UPDATE ingestion_job
      SET status = 'pending',
          last_error = ${error},
          visible_at = now() + ${backoff}::interval,
          updated_at = now()
      WHERE id = ${jobId}::uuid AND status <> 'done'
    `
    return retried === 1 ? 'retry' : 'done'
  }

  async depth(): Promise<number> {
    return this.prisma.ingestionJob.count({
      where: { status: { in: ['pending', 'processing'] } },
    })
  }
}
