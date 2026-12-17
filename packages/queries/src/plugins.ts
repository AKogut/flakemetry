import { Prisma, type PrismaClient } from '@flakemetry/db'

export interface PluginSignalView {
  plugin: string
  code: string
  severity: string
  message: string
  data: unknown
  runId: string
  updatedAt: Date
}

export const listPluginSignals = async (
  prisma: PrismaClient,
  projectId: string,
  testIdentityId: string,
): Promise<PluginSignalView[]> =>
  prisma.pluginSignal.findMany({
    where: { projectId, testIdentityId },
    orderBy: [{ severity: 'desc' }, { updatedAt: 'desc' }],
    select: {
      plugin: true,
      code: true,
      severity: true,
      message: true,
      data: true,
      runId: true,
      updatedAt: true,
    },
  })

export interface SignalBeforeMerge {
  runId: string
  plugin: string
  code: string
  severity: string
  message: string
  data: Prisma.JsonValue
  createdAt: Date
  updatedAt: Date
  moved: boolean
}

export const mergePluginSignals = async (
  tx: Prisma.TransactionClient,
  sourceIdentityId: string,
  targetIdentityId: string,
): Promise<SignalBeforeMerge[]> => {
  const signals = await tx.pluginSignal.findMany({
    where: { testIdentityId: sourceIdentityId },
    omit: { id: true, orgId: true, projectId: true, testIdentityId: true },
  })
  if (signals.length === 0) return []
  const moved = await tx.$queryRaw<{ plugin: string; code: string }[]>`
    UPDATE plugin_signal AS moved SET test_identity_id = ${targetIdentityId}::uuid
    WHERE moved.test_identity_id = ${sourceIdentityId}::uuid AND NOT EXISTS (
      SELECT 1 FROM plugin_signal kept
      WHERE kept.test_identity_id = ${targetIdentityId}::uuid
        AND kept.plugin = moved.plugin AND kept.code = moved.code
    )
    RETURNING plugin, code
  `
  return signals.map((signal) => ({
    ...signal,
    moved: moved.some(({ plugin, code }) => plugin === signal.plugin && code === signal.code),
  }))
}

export const giveBackPluginSignals = async (
  tx: Prisma.TransactionClient,
  tenant: { orgId: string; projectId: string },
  signals: readonly SignalBeforeMerge[],
  targetIdentityId: string,
  restoredIdentityId: string,
): Promise<void> => {
  if (signals.length === 0) return
  await tx.pluginSignal.deleteMany({
    where: {
      testIdentityId: targetIdentityId,
      OR: signals
        .filter(({ moved }) => moved)
        .map(({ plugin, code, runId, updatedAt }) => ({ plugin, code, runId, updatedAt })),
    },
  })
  await tx.pluginSignal.createMany({
    data: signals.map(({ moved: _, data, ...signal }) => ({
      ...tenant,
      ...signal,
      testIdentityId: restoredIdentityId,
      data: data ?? Prisma.DbNull,
    })),
  })
}
