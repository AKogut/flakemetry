import type { JsonRecord } from '@flakemetry/contracts'
import { getPrismaClient } from '@flakemetry/db'
import { describeParams } from '@flakemetry/queries'

const prisma = getPrismaClient()

export const paramLabels = async (
  projectId: string,
  testIds: string[],
): Promise<Map<string, string>> => {
  const tests = await prisma.testIdentity.findMany({
    where: { projectId, id: { in: [...new Set(testIds)] }, paramsHash: { not: null } },
    select: { id: true, params: true, paramsHash: true },
  })
  return new Map(
    tests.map((test) => [
      test.id,
      describeParams(test.params as JsonRecord | null, test.paramsHash ?? ''),
    ]),
  )
}
