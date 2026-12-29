import { type JsonRecord, paramsText } from '@flakemetry/contracts'
import type { PrismaClient } from '@flakemetry/db'

export interface ParamBucket {
  id: string
  paramsHash: string
  params: JsonRecord | null
  label: string
  score: number | null
  quarantined: boolean
  total: number
  skipped: number
  failed: number
  flaky: number
  lastSeenAt: Date
}

export interface ParamBucketGroup {
  suite: string
  title: string
  filePath: string
  buckets: ParamBucket[]
  totals: {
    total: number
    ran: number
    skipped: number
    failed: number
    flaky: number
    passRate: number | null
  }
}

export const variantOf = (params: unknown): string | null => {
  const variant = (params as { variant?: unknown } | null)?.variant
  return typeof variant === 'string' && variant.length > 0 ? variant : null
}

export const describeParams = (params: JsonRecord | null, paramsHash: string): string =>
  paramsText(params) ?? paramsHash.slice(0, 8)

export const getParamBuckets = async (
  prisma: PrismaClient,
  projectId: string,
  testIdentityId: string,
): Promise<ParamBucketGroup | null> => {
  const identity = await prisma.testIdentity.findFirst({
    where: { id: testIdentityId, projectId },
    select: { suite: true, title: true, filePath: true, paramsHash: true },
  })
  if (!identity?.paramsHash) return null

  const variants = await prisma.testIdentity.findMany({
    where: {
      projectId,
      suite: identity.suite,
      title: identity.title,
      paramsHash: { not: null },
    },
    select: {
      id: true,
      filePath: true,
      paramsHash: true,
      params: true,
      quarantined: true,
      lastSeenAt: true,
      flakyScore: { select: { score: true } },
    },
  })
  if (variants.length < 2) return null

  const stats = await prisma.$queryRaw<
    { id: string; total: number; skipped: number; failed: number; flaky: number }[]
  >`
    SELECT test_identity_id::text AS id, sum(total)::float8 AS total,
           sum(skipped)::float8 AS skipped, sum(failed)::float8 AS failed,
           sum(flaky)::float8 AS flaky
    FROM daily_test_stats
    WHERE project_id = ${projectId}::uuid
      AND test_identity_id = ANY(${variants.map((variant) => variant.id)}::uuid[])
    GROUP BY test_identity_id
  `
  const byIdentity = new Map(stats.map(({ id, ...sums }) => [id, sums]))

  const buckets: ParamBucket[] = variants
    .map((variant) => {
      const sums = byIdentity.get(variant.id)
      const params = (variant.params ?? null) as JsonRecord | null
      const paramsHash = variant.paramsHash ?? ''
      return {
        id: variant.id,
        paramsHash,
        params,
        label: describeParams(params, paramsHash),
        score: variant.flakyScore?.score ?? null,
        quarantined: variant.quarantined,
        total: sums?.total ?? 0,
        skipped: sums?.skipped ?? 0,
        failed: sums?.failed ?? 0,
        flaky: sums?.flaky ?? 0,
        lastSeenAt: variant.lastSeenAt,
      }
    })
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.label.localeCompare(b.label))

  const total = buckets.reduce((sum, bucket) => sum + bucket.total, 0)
  const skipped = buckets.reduce((sum, bucket) => sum + bucket.skipped, 0)
  const ran = total - skipped
  const failed = buckets.reduce((sum, bucket) => sum + bucket.failed, 0)
  const flaky = buckets.reduce((sum, bucket) => sum + bucket.flaky, 0)

  return {
    suite: identity.suite,
    title: identity.title,
    filePath: identity.filePath,
    buckets,
    totals: {
      total,
      ran,
      skipped,
      failed,
      flaky,
      passRate: ran > 0 ? (ran - failed - flaky) / ran : null,
    },
  }
}
