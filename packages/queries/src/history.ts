import type { TestStatus } from '@flakemetry/contracts'
import type { Prisma, PrismaClient } from '@flakemetry/db'

export const TEST_HISTORY_LIMIT = 60

export const TEST_HISTORY_ORDER: Prisma.TestExecutionOrderByWithRelationInput[] = [
  { startedAt: 'desc' },
  { attempt: 'desc' },
  { id: 'desc' },
]

export interface TestExecutionRef {
  id: string
  testIdentityId: string
}

export const inTestHistory = async (
  prisma: PrismaClient,
  projectId: string,
  executions: readonly TestExecutionRef[],
  historyLimit: number,
): Promise<Set<string>> => {
  if (executions.length === 0) return new Set()
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT wanted.id::text AS id
    FROM unnest(
      ${executions.map((execution) => execution.id)}::uuid[],
      ${executions.map((execution) => execution.testIdentityId)}::uuid[]
    ) AS wanted(id, test_identity_id)
    WHERE wanted.id IN (
      SELECT recent.id
      FROM test_execution recent
      WHERE recent.project_id = ${projectId}::uuid
        AND recent.test_identity_id = wanted.test_identity_id
      ORDER BY recent.started_at DESC, recent.attempt DESC, recent.id DESC
      LIMIT ${historyLimit}
    )
  `
  return new Set(rows.map((row) => row.id))
}

export const RECENT_TRIES = 20

export const recentOutcomes = async (
  prisma: PrismaClient,
  projectId: string,
  testIdentityIds: readonly string[],
  limit: number = RECENT_TRIES,
): Promise<Map<string, TestStatus[]>> => {
  if (testIdentityIds.length === 0) return new Map()
  const rows = await prisma.$queryRaw<{ id: string; statuses: TestStatus[] }[]>`
    SELECT wanted.id::text AS id,
           ARRAY(
             SELECT recent.status::text
             FROM test_execution recent
             WHERE recent.project_id = ${projectId}::uuid
               AND recent.test_identity_id = wanted.id
             ORDER BY recent.started_at DESC, recent.attempt DESC, recent.id DESC
             LIMIT ${limit}
           ) AS statuses
    FROM unnest(${[...testIdentityIds]}::uuid[]) AS wanted(id)
  `
  return new Map(rows.map((row) => [row.id, row.statuses.reverse()]))
}

export interface ShownFailure {
  executionId: string
  testIdentityId: string
  errorSignatureId: string | null
  startedAt: Date
}

export const shownFailures = async (
  prisma: PrismaClient,
  projectId: string,
  historyLimit: number = TEST_HISTORY_LIMIT,
): Promise<ShownFailure[]> =>
  prisma.$queryRaw<ShownFailure[]>`
    SELECT DISTINCT ON (recent.test_identity_id)
      recent.id::text AS "executionId",
      recent.test_identity_id::text AS "testIdentityId",
      recent.error_signature_id::text AS "errorSignatureId",
      recent.started_at AS "startedAt"
    FROM (
      SELECT id, test_identity_id, error_signature_id, started_at, status,
        row_number() OVER (
          PARTITION BY test_identity_id
          ORDER BY started_at DESC, attempt DESC, id DESC
        ) AS place
      FROM test_execution
      WHERE project_id = ${projectId}::uuid
    ) recent
    WHERE recent.place <= ${historyLimit} AND recent.status = 'fail'
    ORDER BY recent.test_identity_id, recent.place
  `
