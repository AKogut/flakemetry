import type { Prisma, PrismaClient } from '@flakemetry/db'

export interface FailedIngestion {
  id: string
  idempotencyKey: string
  attempts: number
  lastError: string | null
  createdAt: Date
  updatedAt: Date
}

export interface IncompleteTrace {
  id: string
  traceId: string
  idempotencyKey: string | null
  state: 'assembled' | 'expired' | 'failed'
  spans: number
  declaredSpans: number | null
  lateSpans: number
  excessSpans: number
  lastError: string | null
  settledAt: Date | null
}

export interface IngestionHealth {
  failed: number
  recent: FailedIngestion[]
  traces: number
  recentTraces: IncompleteTrace[]
}

const RECENT_LIMIT = 5

/**
 * A batch that exhausts its retries is dropped, and until this was read anywhere the only
 * trace was a line on the worker's stderr — the API had already answered 202, so whoever
 * pushed the run saw success and then an empty dashboard. Surfacing it matters most while
 * a project is being wired up, which is exactly when ingestion is most likely to fail.
 */
export const getIngestionHealth = async (
  prisma: PrismaClient,
  projectId: string,
  limit = RECENT_LIMIT,
): Promise<IngestionHealth> => {
  const incomplete: Prisma.OtlpTraceWhereInput = {
    projectId,
    OR: [
      { state: { in: ['expired', 'failed'] } },
      { state: 'assembled', lateSpans: { gt: 0 } },
      { state: 'assembled', excessSpans: { gt: 0 } },
      { state: 'assembled', spanCount: { lt: prisma.otlpTrace.fields.declaredSpans } },
    ],
  }

  const [failed, recent, traces, recentTraces] = await Promise.all([
    prisma.ingestionJob.count({ where: { projectId, status: 'dead' } }),
    prisma.ingestionJob.findMany({
      where: { projectId, status: 'dead' },
      orderBy: { updatedAt: 'desc' },
      take: limit,
      select: {
        id: true,
        idempotencyKey: true,
        attempts: true,
        lastError: true,
        createdAt: true,
        updatedAt: true,
      },
    }),
    prisma.otlpTrace.count({ where: incomplete }),
    prisma.otlpTrace.findMany({
      where: incomplete,
      orderBy: { settledAt: 'desc' },
      take: limit,
      select: {
        id: true,
        traceId: true,
        idempotencyKey: true,
        state: true,
        spanCount: true,
        declaredSpans: true,
        lateSpans: true,
        excessSpans: true,
        lastError: true,
        settledAt: true,
      },
    }),
  ])

  return {
    failed,
    recent,
    traces,
    recentTraces: recentTraces.map(({ spanCount, state, ...row }) => ({
      ...row,
      state: state as IncompleteTrace['state'],
      spans: spanCount,
    })),
  }
}
