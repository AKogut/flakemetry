import type { PrismaClient } from '@flakemetry/db'
import {
  type ClaimedErasure,
  claimErasures,
  completeRequest,
  eraseArtifacts,
  erasedSince,
  eraseTarget,
  failRequest,
  keepErasure,
} from '@flakemetry/queries'
import { DEFAULT_UPLOAD_TTL_SECONDS, type ObjectStore } from '@flakemetry/storage'

const SIGN_OF_LIFE_MS = 60 * 1000

export interface ErasureSweepResult {
  completed: number
  failed: number
}

/**
 * Erasure runs here rather than in the request that asked for it: deleting a large project
 * outlives an HTTP timeout, and a request that gives up halfway would leave a tenant half
 * erased with nothing recording how far it got.
 */
export const runErasureSweep = async (
  prisma: PrismaClient,
  store: ObjectStore | null,
  onNotice: (message: string) => void = () => undefined,
  signOfLifeMs = SIGN_OF_LIFE_MS,
): Promise<ErasureSweepResult> => {
  let completed = 0
  let failed = 0

  const next = async (): Promise<ClaimedErasure | undefined> => (await claimErasures(prisma, 1))[0]

  for (let request = await next(); request; request = await next()) {
    const { id } = request
    const signs = setInterval(() => {
      keepErasure(prisma, id).catch(() => undefined)
    }, signOfLifeMs)
    try {
      const outcome = await eraseTarget(prisma, store, request.target)
      await completeRequest(prisma, request.id, {
        rowCount: outcome.rowsDeleted,
        artifactCount: outcome.artifactsDeleted,
        residue: outcome.residue,
        verified: outcome.verified,
      })

      if (outcome.verified) {
        completed += 1
        onNotice(
          `erased ${request.subject}: ${outcome.rowsDeleted} row(s), ${outcome.artifactsDeleted} artifact(s)`,
        )
      } else {
        // Data survived a deletion the tenant was told had happened. Nothing about that is
        // routine, and the sweep will not retry it — it needs someone to look.
        failed += 1
        onNotice(
          `erasure of ${request.subject} left data behind: ${JSON.stringify(outcome.residue)}`,
        )
      }
    } catch (error) {
      failed += 1
      await failRequest(prisma, request.id, error instanceof Error ? error.message : String(error))
      onNotice(`erasure of ${request.subject} failed ${String(error)}`)
    } finally {
      clearInterval(signs)
    }
  }

  return { completed, failed }
}

const HOUR_MS = 60 * 60 * 1000

export const LATE_UPLOAD_WINDOW_MS = DEFAULT_UPLOAD_TTL_SECONDS * 1000 + HOUR_MS

export const removeLateUploads = async (
  prisma: PrismaClient,
  store: ObjectStore | null,
  onNotice: (message: string) => void = () => undefined,
  now: Date = new Date(),
): Promise<number> => {
  if (!store) return 0
  let removed = 0
  const erased = await erasedSince(prisma, new Date(now.getTime() - LATE_UPLOAD_WINDOW_MS))
  for (const { subject, artifactPrefix } of erased) {
    try {
      const late = await eraseArtifacts(store, artifactPrefix)
      removed += late
      if (late > 0) onNotice(`removed ${late} artifact(s) uploaded after the erasure of ${subject}`)
    } catch (error) {
      onNotice(`looking for late uploads of ${subject} failed ${String(error)}`)
    }
  }
  return removed
}

const ERASURE_INTERVAL_MS = 60 * 1000

export const startErasureSweeps = (prisma: PrismaClient, store: ObjectStore | null): void => {
  let sweeping = false
  const sweep = async (): Promise<void> => {
    if (sweeping) return
    sweeping = true
    const notice = (message: string): void => void process.stdout.write(`worker: ${message}\n`)
    try {
      await runErasureSweep(prisma, store, notice)
      await removeLateUploads(prisma, store, notice)
    } catch (error) {
      process.stderr.write(`worker: erasure sweep failed ${String(error)}\n`)
    } finally {
      sweeping = false
    }
  }

  void sweep()
  setInterval(() => void sweep(), ERASURE_INTERVAL_MS).unref()
}
