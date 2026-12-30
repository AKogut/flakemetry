import {
  RENAME_AMBIGUITY_MARGIN,
  RENAME_CONFIDENCE_THRESHOLD,
  titleWords,
  wordOverlap,
} from '@flakemetry/core'
import type { PrismaClient } from '@flakemetry/db'

import { mergeIdentities } from './identity'

export interface RestitchIdentity {
  id: string
  filePath: string
  suite: string
  title: string
  paramsHash: string | null
  firstSeenAt: Date
  lastSeenAt: Date
}

export interface RestitchCandidate {
  targetIdentityId: string
  sourceIdentityId: string
  filePath: string
  suite: string
  fromTitle: string
  toTitle: string
  confidence: number
}

export interface RestitchOptions {
  minConfidence?: number
  limit?: number
}

const bucketKey = (identity: RestitchIdentity): string =>
  [identity.filePath, identity.suite, identity.paramsHash ?? ''].join('\0')

export const pairRestitchCandidates = (
  identities: readonly RestitchIdentity[],
  minConfidence: number = RENAME_CONFIDENCE_THRESHOLD,
): RestitchCandidate[] => {
  const buckets = new Map<string, RestitchIdentity[]>()
  for (const identity of identities) {
    const key = bucketKey(identity)
    const bucket = buckets.get(key) ?? []
    bucket.push(identity)
    buckets.set(key, bucket)
  }

  const paired: RestitchCandidate[] = []

  for (const bucket of buckets.values()) {
    if (bucket.length < 2) continue
    const words = new Map(bucket.map(({ id, title }) => [id, titleWords(title)]))

    for (const target of bucket) {
      const predecessors = bucket
        .filter(
          (entry) =>
            entry.id !== target.id && entry.lastSeenAt.getTime() <= target.firstSeenAt.getTime(),
        )
        .map((entry) => ({
          entry,
          confidence: wordOverlap(words.get(entry.id)!, words.get(target.id)!),
        }))
        .filter((match) => match.confidence >= minConfidence)
        .sort((a, b) => b.confidence - a.confidence)

      const best = predecessors[0]
      const runnerUp = predecessors[1]
      if (!best) continue
      if (runnerUp && best.confidence - runnerUp.confidence < RENAME_AMBIGUITY_MARGIN) continue

      paired.push({
        targetIdentityId: target.id,
        sourceIdentityId: best.entry.id,
        filePath: target.filePath,
        suite: target.suite,
        fromTitle: best.entry.title,
        toTitle: target.title,
        confidence: best.confidence,
      })
    }
  }

  const seen = new Map<string, number>()
  for (const candidate of paired) {
    seen.set(candidate.targetIdentityId, (seen.get(candidate.targetIdentityId) ?? 0) + 1)
    seen.set(candidate.sourceIdentityId, (seen.get(candidate.sourceIdentityId) ?? 0) + 1)
  }

  return paired.filter(
    (candidate) =>
      seen.get(candidate.targetIdentityId) === 1 && seen.get(candidate.sourceIdentityId) === 1,
  )
}

export const planHistoricalRestitch = async (
  prisma: PrismaClient,
  projectId: string,
  options: RestitchOptions = {},
): Promise<RestitchCandidate[]> => {
  const identities = await prisma.testIdentity.findMany({
    where: { projectId },
    select: {
      id: true,
      filePath: true,
      suite: true,
      title: true,
      paramsHash: true,
      firstSeenAt: true,
      lastSeenAt: true,
    },
  })

  const candidates = pairRestitchCandidates(identities, options.minConfidence)
  return options.limit ? candidates.slice(0, options.limit) : candidates
}

export interface RestitchReport {
  planned: number
  restitched: number
  skipped: { candidate: RestitchCandidate; reason: string }[]
}

export const applyHistoricalRestitch = async (
  prisma: PrismaClient,
  orgId: string,
  projectId: string,
  candidates: readonly RestitchCandidate[],
  userId?: string | null,
): Promise<RestitchReport> => {
  const skipped: RestitchReport['skipped'] = []
  let restitched = 0

  for (const candidate of candidates) {
    const outcome = await mergeIdentities(prisma, {
      orgId,
      projectId,
      targetIdentityId: candidate.targetIdentityId,
      sourceIdentityId: candidate.sourceIdentityId,
      userId,
      auditAction: 'restitch',
    })
    if (outcome.status === 'merged') restitched += 1
    else skipped.push({ candidate, reason: outcome.reason })
  }

  return { planned: candidates.length, restitched, skipped }
}
