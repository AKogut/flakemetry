import { deleteExecutions, executionsOlderThan, type PrismaClient } from '@flakemetry/db'

export interface RollupContext {
  orgId: string
  projectId: string
}

export const pruneRawExecutions = async (
  prisma: PrismaClient,
  options: { olderThanDays: number; projectId?: string; now?: Date },
): Promise<number> => {
  const now = options.now ?? new Date()
  const cutoff = new Date(now.getTime() - options.olderThanDays * 24 * 60 * 60 * 1000)
  return deleteExecutions(prisma, executionsOlderThan(cutoff, options.projectId))
}

const dayStart = (date: Date): Date => {
  const day = new Date(date)
  day.setUTCHours(0, 0, 0, 0)
  return day
}

const writeFlakyTrend = async (
  prisma: PrismaClient,
  ctx: RollupContext,
  day: Date,
): Promise<void> => {
  const [aggregate, flakyCount, quarantinedCount] = await Promise.all([
    prisma.flakyScore.aggregate({ where: { projectId: ctx.projectId }, _avg: { score: true } }),
    prisma.flakyScore.count({ where: { projectId: ctx.projectId, quarantineCandidate: true } }),
    prisma.testIdentity.count({ where: { projectId: ctx.projectId, quarantined: true } }),
  ])

  const trend = {
    orgId: ctx.orgId,
    flakyCount,
    quarantinedCount,
    avgScore: aggregate._avg.score ?? 0,
  }
  await prisma.flakyTrends.upsert({
    where: { projectId_day: { projectId: ctx.projectId, day } },
    create: { projectId: ctx.projectId, day, ...trend },
    update: trend,
  })
}

const newestRunDay = async (prisma: PrismaClient, ctx: RollupContext, now: Date): Promise<Date> => {
  const { _max: newest } = await prisma.run.aggregate({
    where: { projectId: ctx.projectId },
    _max: { startedAt: true },
  })
  return dayStart(newest.startedAt && newest.startedAt < now ? newest.startedAt : now)
}

export const updateFlakyTrend = async (
  prisma: PrismaClient,
  ctx: RollupContext,
  now: Date = new Date(),
): Promise<void> => writeFlakyTrend(prisma, ctx, await newestRunDay(prisma, ctx, now))
