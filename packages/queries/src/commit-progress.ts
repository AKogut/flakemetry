import { RESOURCE_ATTR } from '@flakemetry/contracts'
import { storedName } from '@flakemetry/core'
import { Prisma, type PrismaClient } from '@flakemetry/db'

const LISTED_SHARDS = 20
const QUIET_TRACE = '5 minutes'

export interface ShardGap {
  variant: string | null
  total: number
  missing: number[]
  missingCount: number
}

export interface CommitProgress {
  complete: boolean
  waiting: boolean
  queuedBatches: number
  failedBatches: number
  missingShards: ShardGap[]
  reason: string | null
}

export interface ShardPosition {
  shardIndex: number | null
  shardTotal: number | null
  variant: string | null
}

export interface BatchSource extends ShardPosition {
  ciRunId: string | null
  idempotencyKey: string
}

export interface UnreportedBatch extends BatchSource {
  state: 'queued' | 'failed'
  arrivedAt: Date
}

export interface ReportedRuns {
  latest: BatchSource & { startedAt: Date }
  runs: readonly ShardPosition[]
}

export const isOutsideCi = (source: Pick<BatchSource, 'ciRunId' | 'idempotencyKey'>): boolean =>
  source.ciRunId === null || source.idempotencyKey.startsWith(`${source.ciRunId}-part`)

const stagedAttribute = (key: string): Prisma.Sql =>
  Prisma.sql`jsonb_path_query_first(t.resources, '$.*[*] ? (@.key == $key).value', jsonb_build_object('key', ${key}::text))`

const stagedText = (key: string): Prisma.Sql =>
  Prisma.sql`${stagedAttribute(key)} ->> 'stringValue'`

const stagedPosition = (key: string): Prisma.Sql => {
  const value = Prisma.sql`coalesce(${stagedAttribute(key)} ->> 'intValue', ${stagedText(key)})`
  return Prisma.sql`CASE WHEN ${value} ~ '^[1-9][0-9]{0,8}$' THEN ${value}::int END`
}

const findStagedRuns = async (
  prisma: PrismaClient,
  projectId: string,
  commitSha: string,
): Promise<UnreportedBatch[]> =>
  prisma.$queryRaw<UnreportedBatch[]>`
    SELECT 'queued' AS state,
           t.first_span_at AS "arrivedAt",
           coalesce(t.idempotency_key, t.trace_id) AS "idempotencyKey",
           ${stagedText(RESOURCE_ATTR.ciRunId)} AS "ciRunId",
           ${stagedText(RESOURCE_ATTR.variant)} AS variant,
           ${stagedPosition(RESOURCE_ATTR.shardIndex)} AS "shardIndex",
           ${stagedPosition(RESOURCE_ATTR.shardTotal)} AS "shardTotal"
    FROM otlp_trace t
    WHERE t.project_id = ${projectId}::uuid
      AND t.state = 'staging'
      AND (t.run_span_at IS NOT NULL OR t.last_span_at > now() - ${QUIET_TRACE}::interval)
      AND ${stagedText(RESOURCE_ATTR.commitSha)} = ${commitSha}
  `

const findUnprocessedJobs = async (
  prisma: PrismaClient,
  projectId: string,
  commitSha: string,
): Promise<UnreportedBatch[]> =>
  prisma.$queryRaw<UnreportedBatch[]>`
    SELECT CASE WHEN j.status = 'dead' THEN 'failed' ELSE 'queued' END AS state,
           j.created_at AS "arrivedAt",
           j.idempotency_key AS "idempotencyKey",
           j.ci_run_id AS "ciRunId",
           j.variant,
           j.shard_index AS "shardIndex",
           j.shard_total AS "shardTotal"
    FROM ingestion_job j
    WHERE j.project_id = ${projectId}::uuid
      AND j.commit_sha = ${commitSha}
      AND j.status IN ('pending', 'processing', 'dead')
      AND NOT EXISTS (
        SELECT 1 FROM run r
        WHERE r.project_id = j.project_id AND r.idempotency_key = j.idempotency_key
      )
  `

export const findUnreportedBatches = async (
  prisma: PrismaClient,
  projectId: string,
  commitSha: string,
): Promise<UnreportedBatch[]> => {
  const staged = await findStagedRuns(prisma, projectId, commitSha)
  const jobs = await findUnprocessedJobs(prisma, projectId, commitSha)
  return [...staged, ...jobs].map((batch) => ({
    ...batch,
    ciRunId: batch.ciRunId === null ? null : storedName(batch.ciRunId),
  }))
}

const shardGroupOf = (position: ShardPosition): string =>
  JSON.stringify([position.variant, position.shardTotal])

export const shardKeyOf = (position: ShardPosition): string =>
  JSON.stringify([position.variant, position.shardTotal, position.shardIndex])

const findShardGaps = (positions: readonly ShardPosition[]): ShardGap[] => {
  const groups = new Map<string, { variant: string | null; total: number; seen: Set<number> }>()
  for (const position of positions) {
    const { shardIndex, shardTotal, variant } = position
    if (shardIndex === null || shardTotal === null || shardTotal < 2) continue
    const key = shardGroupOf(position)
    const group = groups.get(key) ?? { variant, total: shardTotal, seen: new Set<number>() }
    if (shardIndex <= shardTotal) group.seen.add(shardIndex)
    groups.set(key, group)
  }

  return [...groups.values()].flatMap(({ variant, total, seen }) => {
    const missingCount = total - seen.size
    if (missingCount === 0) return []
    const missing: number[] = []
    for (let shard = 1; shard <= total && missing.length < LISTED_SHARDS; shard += 1) {
      if (!seen.has(shard)) missing.push(shard)
    }
    return [{ variant, total, missing, missingCount }]
  })
}

const belongsTo = (batch: UnreportedBatch, reported: ReportedRuns | null): boolean => {
  if (!reported) return true
  if (isOutsideCi(reported.latest)) {
    return isOutsideCi(batch) && batch.arrivedAt > reported.latest.startedAt
  }
  return batch.ciRunId === reported.latest.ciRunId
}

const describeGap = ({ variant, total, missing, missingCount }: ShardGap): string => {
  const more = missingCount > missing.length ? ' and others' : ''
  const noun = missingCount === 1 ? 'shard' : 'shards'
  const verb = missingCount === 1 ? 'has' : 'have'
  const name = variant ? ` (${variant})` : ''
  return `${noun} ${missing.join(', ')}${more} of ${total}${name} ${verb} not arrived`
}

const batches = (count: number, one: string, many: string): string[] =>
  count === 0 ? [] : [count === 1 ? `1 batch ${one}` : `${count} batches ${many}`]

export const progressOf = (
  unreported: readonly UnreportedBatch[],
  reported: ReportedRuns | null,
): CommitProgress => {
  const queued = unreported.filter((batch) => batch.state === 'queued')
  const ofThisRun = unreported.filter((batch) => belongsTo(batch, reported))
  const reportedShards = new Set(
    [...(reported?.runs ?? []), ...ofThisRun.filter((batch) => batch.state === 'queued')]
      .filter((position) => position.shardIndex !== null && position.shardTotal !== null)
      .map(shardKeyOf),
  )
  const failed = ofThisRun.filter(
    (batch) => batch.state === 'failed' && !reportedShards.has(shardKeyOf(batch)),
  )
  const missingShards = findShardGaps([...(reported?.runs ?? []), ...ofThisRun])

  const reasons = [
    ...batches(queued.length, 'is still in the queue', 'are still in the queue'),
    ...missingShards.map(describeGap),
    ...batches(failed.length, 'could not be processed', 'could not be processed'),
  ]
  return {
    complete: reasons.length === 0,
    waiting: queued.length > 0 || missingShards.length > 0,
    queuedBatches: queued.length,
    failedBatches: failed.length,
    missingShards,
    reason: reasons.length === 0 ? null : reasons.join(', '),
  }
}

export const getProgressWithoutRun = async (
  prisma: PrismaClient,
  projectId: string,
  commitSha: string,
): Promise<CommitProgress> =>
  progressOf(await findUnreportedBatches(prisma, projectId, commitSha), null)
