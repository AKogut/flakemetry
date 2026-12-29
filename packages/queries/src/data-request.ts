import { setTimeout } from 'node:timers/promises'

import type { Prisma, PrismaClient } from '@flakemetry/db'

import { type ErasureScope, type ErasureTarget, haltIngestion } from './erasure'

export type DataRequestKind = 'export' | 'erasure'
export type DataRequestStatus = 'pending' | 'running' | 'completed' | 'failed'

export interface DataRequestActor {
  actor: string
  actorUserId?: string | null
}

export interface DataRequestRow {
  id: string
  kind: DataRequestKind
  status: DataRequestStatus
  subject: string
  actor: string
  rowCount: number | null
  artifactCount: number | null
  residue: unknown
  error: string | null
  createdAt: Date
  completedAt: Date | null
}

const SELECT = {
  id: true,
  kind: true,
  status: true,
  subject: true,
  actor: true,
  rowCount: true,
  artifactCount: true,
  residue: true,
  error: true,
  createdAt: true,
  completedAt: true,
} as const

export interface ErasureRequestInput extends DataRequestActor {
  target: ErasureTarget
  subject: string
}

export interface ErasureRequestOutcome {
  id: string
  tokensRevoked: number
  isAlreadyQueued: boolean
}

export interface QueuedErasure {
  id: string
  kind: ErasureScope
}

export const findQueuedErasure = async (
  prisma: Prisma.TransactionClient,
  target: Pick<ErasureTarget, 'kind' | 'id' | 'orgId'>,
): Promise<QueuedErasure | null> => {
  const queued = await prisma.dataRequest.findMany({
    where: {
      kind: 'erasure',
      status: { in: ['pending', 'running'] },
      orgId: target.orgId,
      OR: [{ projectId: null }, ...(target.kind === 'project' ? [{ projectId: target.id }] : [])],
    },
    orderBy: { createdAt: 'asc' },
    select: { id: true, projectId: true },
  })
  const widest = queued.find(({ projectId }) => projectId === null) ?? queued[0]
  return widest ? { id: widest.id, kind: widest.projectId ? 'project' : 'org' } : null
}

/**
 * Revoking the tokens is part of making the request, not part of running it. The sweep may
 * be a minute away and CI does not pause for a deletion request; a project that keeps
 * ingesting while it is being erased would be erased and then partly rebuilt.
 */
export const requestErasure = async (
  prisma: PrismaClient,
  input: ErasureRequestInput,
): Promise<ErasureRequestOutcome> =>
  prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${`erasure-requests:${input.target.orgId}`}, 0))
    `
    const tokensRevoked = await haltIngestion(tx, input.target)

    const queued = await findQueuedErasure(tx, input.target)
    if (queued) return { id: queued.id, tokensRevoked, isAlreadyQueued: true }

    const created = await tx.dataRequest.create({
      data: {
        orgId: input.target.orgId,
        projectId: input.target.kind === 'project' ? input.target.id : null,
        kind: 'erasure',
        status: 'pending',
        subject: input.subject,
        actor: input.actor,
        actorUserId: input.actorUserId ?? null,
        artifactPrefix: input.target.artifactPrefix,
      },
      select: { id: true },
    })

    return { id: created.id, tokensRevoked, isAlreadyQueued: false }
  })

export interface ExportRequestInput extends DataRequestActor {
  orgId: string
  projectId: string
  subject: string
  artifactPrefix: string
}

export const startExportRecord = async (
  prisma: PrismaClient,
  input: ExportRequestInput,
): Promise<string> => {
  const created = await prisma.dataRequest.create({
    data: {
      orgId: input.orgId,
      projectId: input.projectId,
      kind: 'export',
      status: 'running',
      subject: input.subject,
      actor: input.actor,
      actorUserId: input.actorUserId ?? null,
      artifactPrefix: input.artifactPrefix,
      startedAt: new Date(),
    },
    select: { id: true },
  })
  return created.id
}

export const completeRequest = async (
  prisma: PrismaClient,
  id: string,
  result: {
    rowCount?: number
    artifactCount?: number
    residue?: Record<string, number>
    verified?: boolean
  },
): Promise<void> => {
  const failed = result.verified === false
  await prisma.dataRequest.update({
    where: { id },
    data: {
      status: failed ? 'failed' : 'completed',
      rowCount: result.rowCount ?? null,
      artifactCount: result.artifactCount ?? null,
      residue:
        result.residue && Object.keys(result.residue).length > 0 ? result.residue : undefined,
      error: failed ? 'data remained after the erasure ran' : null,
      completedAt: new Date(),
    },
  })
}

export const failRequest = async (
  prisma: PrismaClient,
  id: string,
  error: string,
): Promise<void> => {
  await prisma.dataRequest.update({
    where: { id },
    data: { status: 'failed', error: error.slice(0, 500), completedAt: new Date() },
  })
}

const FAILURE_RECORD_DELAYS_MS = [1_000, 5_000, 15_000, 30_000, 60_000, 120_000]

export const recordExportFailure = async (
  prisma: PrismaClient,
  id: string,
  reason: string,
  delaysMs: readonly number[] = FAILURE_RECORD_DELAYS_MS,
): Promise<void> => {
  for (const delayMs of [...delaysMs, null]) {
    try {
      await failRequest(prisma, id, reason)
      return
    } catch {
      if (delayMs === null) return
      await setTimeout(delayMs, undefined, { ref: false })
    }
  }
}

export const STALE_RUNNING_MS = 15 * 60 * 1000

export interface ClaimedErasure {
  id: string
  target: ErasureTarget
  subject: string
}

/**
 * A request left `running` by a worker that died is picked up again once it goes stale.
 * Erasure is idempotent — artifacts first, `deleteMany` throughout — so retrying is safe,
 * and a deletion request that quietly stops halfway is not.
 */
export const claimErasures = async (
  prisma: PrismaClient,
  limit = 5,
  now: Date = new Date(),
): Promise<ClaimedErasure[]> => {
  const candidates = await prisma.dataRequest.findMany({
    where: {
      kind: 'erasure',
      OR: [
        { status: 'pending' },
        { status: 'running', startedAt: { lt: new Date(now.getTime() - STALE_RUNNING_MS) } },
      ],
    },
    orderBy: { createdAt: 'asc' },
    take: limit,
    select: {
      id: true,
      orgId: true,
      projectId: true,
      subject: true,
      artifactPrefix: true,
      status: true,
      startedAt: true,
    },
  })

  const claimed: ClaimedErasure[] = []
  for (const candidate of candidates) {
    const { count } = await prisma.dataRequest.updateMany({
      where: { id: candidate.id, status: candidate.status, startedAt: candidate.startedAt },
      data: { status: 'running', startedAt: now },
    })
    if (count === 0) continue

    claimed.push({
      id: candidate.id,
      subject: candidate.subject,
      target: {
        kind: candidate.projectId ? 'project' : 'org',
        id: candidate.projectId ?? candidate.orgId,
        orgId: candidate.orgId,
        artifactPrefix: candidate.artifactPrefix,
      },
    })
  }
  return claimed
}

export interface ErasedPrefix {
  subject: string
  artifactPrefix: string
}

export const erasedSince = async (prisma: PrismaClient, since: Date): Promise<ErasedPrefix[]> =>
  prisma.dataRequest.findMany({
    where: { kind: 'erasure', status: 'completed', createdAt: { gte: since } },
    orderBy: { createdAt: 'asc' },
    select: { subject: true, artifactPrefix: true },
  })

export const keepErasure = async (
  prisma: PrismaClient,
  id: string,
  now: Date = new Date(),
): Promise<void> => {
  await prisma.dataRequest.updateMany({
    where: { id, status: 'running' },
    data: { startedAt: now },
  })
}

export const listDataRequests = async (
  prisma: PrismaClient,
  scope: { projectId?: string; orgId?: string },
  limit = 20,
): Promise<DataRequestRow[]> => {
  const rows = await prisma.dataRequest.findMany({
    where: scope.projectId ? { projectId: scope.projectId } : { orgId: scope.orgId },
    orderBy: { createdAt: 'desc' },
    take: limit,
    select: SELECT,
  })
  return rows as DataRequestRow[]
}
