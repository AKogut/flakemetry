import { randomUUID } from 'node:crypto'

import type { IngestRunBatch } from '@flakemetry/contracts'
import { computeFingerprint } from '@flakemetry/core'
import type { PrismaClient } from '@flakemetry/db'

const NEWEST_RUN_AT = new Date('2026-08-18T10:00:00Z')

const TESTS_PER_FILE = 25
const BROKEN_TESTS = 100
const BROKEN = 'TimeoutError: locator.click: Timeout 30000ms exceeded for the order summary'
const RUNS_PER_OUTAGE = 50
const TESTS_IN_AN_OUTAGE = 0.3
const OUTAGE = 'Error: connect ECONNREFUSED 10.0.0.1:5432'

export interface LongHistory {
  orgId: string
  projectId: string
  batch: IngestRunBatch
}

const testAt = (index: number) => ({
  filePath: `src/feature-${Math.floor(index / TESTS_PER_FILE)}.spec.ts`,
  suite: `feature ${Math.floor(index / TESTS_PER_FILE)}`,
  title: `case ${index}`,
})

const newestRun = (tests: number): IngestRunBatch => ({
  contractVersion: '0.1.0',
  idempotencyKey: randomUUID(),
  resource: {
    ciProvider: 'github_actions',
    commitSha: 'abc1234',
    branch: 'main',
    trigger: 'push',
  },
  run: { status: 'failed', startedAt: NEWEST_RUN_AT },
  executions: Array.from({ length: tests }, (_, index) => ({
    ...testAt(index),
    attempt: 1,
    startedAt: NEWEST_RUN_AT,
    durationMs: 12,
    ...(index < BROKEN_TESTS
      ? { status: 'fail' as const, error: { message: BROKEN } }
      : { status: 'pass' as const }),
  })),
})

const insertExecutions = async (
  prisma: PrismaClient,
  projectId: string,
  runs: number,
): Promise<void> => {
  await prisma.$transaction(
    async (tx) => {
      const indexes = await tx.$queryRaw<{ name: string; definition: string }[]>`
        SELECT indexname AS name, indexdef AS definition FROM pg_indexes
        WHERE schemaname = current_schema() AND tablename = 'test_execution'
          AND indexname <> 'test_execution_pkey'
      `
      for (const { name } of indexes) await tx.$executeRawUnsafe(`DROP INDEX "${name}"`)
      await tx.$executeRaw`SET LOCAL session_replication_role = replica`
      await tx.$executeRaw`
        WITH test AS (
          SELECT id, org_id, project_id, (row_number() OVER (ORDER BY id))::int - 1 AS position,
                 count(*) OVER () AS tests
          FROM test_identity WHERE project_id = ${projectId}::uuid
        ),
        past AS (
          INSERT INTO run (
            id, org_id, project_id, idempotency_key, commit_sha, branch, ci_provider, ci_run_id,
            trigger, status, started_at, failed_count, passed_count
          )
          SELECT gen_random_uuid(), org_id, project_id, 'past-' || age, md5((age / 2)::text),
                 'main', 'github_actions', 'ci-' || age, 'push', 'failed',
                 ${NEWEST_RUN_AT}::timestamp - age * interval '4 hours', failed, tests - failed
          FROM generate_series(1, ${runs}::int) AS age
          CROSS JOIN (SELECT org_id, project_id, tests FROM test LIMIT 1) suite
          CROSS JOIN LATERAL (
            SELECT CASE WHEN age % ${RUNS_PER_OUTAGE}::int = 0
                        THEN (tests * ${TESTS_IN_AN_OUTAGE}::float8)::int
                        ELSE ${BROKEN_TESTS}::int END AS failed
          ) outcome
          RETURNING id, started_at, failed_count
        )
        INSERT INTO test_execution (
          id, org_id, project_id, run_id, test_identity_id, matched_alias, ordinal, attempt,
          status, duration_ms, error_message, started_at
        )
        SELECT gen_random_uuid(), test.org_id, test.project_id, past.id, test.id, '',
               test.position, 1,
               (CASE WHEN test.position < past.failed_count THEN 'fail' ELSE 'pass' END)
                 ::"TestStatus",
               12,
               CASE WHEN test.position >= past.failed_count THEN NULL
                    WHEN past.failed_count = ${BROKEN_TESTS}::int THEN ${BROKEN}
                    ELSE ${OUTAGE} END,
               past.started_at
        FROM past CROSS JOIN test
      `
      for (const { definition } of indexes) await tx.$executeRawUnsafe(definition)
    },
    { timeout: 600_000 },
  )
  await prisma.$executeRaw`ANALYZE run`
  await prisma.$executeRaw`ANALYZE test_execution`
}

export const seedLongHistory = async (
  prisma: PrismaClient,
  { tests, runs }: { tests: number; runs: number },
): Promise<LongHistory> => {
  const slug = `long-${randomUUID().slice(0, 8)}`
  const org = await prisma.org.create({ data: { name: slug, slug } })
  const project = await prisma.project.create({ data: { orgId: org.id, name: slug, slug } })
  const tenant = { orgId: org.id, projectId: project.id }
  await prisma.testIdentity.createMany({
    data: Array.from({ length: tests }, (_, index) => ({
      ...tenant,
      ...testAt(index),
      fingerprint: computeFingerprint(testAt(index)),
      firstSeenAt: NEWEST_RUN_AT,
      lastSeenAt: NEWEST_RUN_AT,
    })),
  })
  await insertExecutions(prisma, project.id, runs)
  return { ...tenant, batch: newestRun(tests) }
}
