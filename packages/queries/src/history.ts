import type { Prisma } from '@flakemetry/db'

export const TEST_HISTORY_ORDER: Prisma.TestExecutionOrderByWithRelationInput[] = [
  { startedAt: 'desc' },
  { attempt: 'desc' },
]
