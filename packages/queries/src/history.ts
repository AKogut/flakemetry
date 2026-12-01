import type { Prisma, PrismaClient } from '@flakemetry/db'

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
